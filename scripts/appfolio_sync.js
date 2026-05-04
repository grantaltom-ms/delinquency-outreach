/**
 * appfolio_sync.js
 * AppFolio Delinquency CSV → Supabase sync script
 *
 * Usage:
 *   node appfolio_sync.js /path/to/delinquency.csv [/path/to/receivables_activity.csv]
 *
 * The delinquency CSV is required. The receivables_activity CSV is optional —
 * when provided it enriches cases with portal activation status and payment type.
 *
 * AppFolio delinquency report columns (actual format):
 *   Unit | Name | Tenant Status | Tags | Phone Numbers | Move In | Move Out |
 *   Deposit | Amount Receivable | Delinquent Subsidy Amount | 0-30 | 30+ |
 *   Last Payment | Payment Amount | Late Count
 *
 * The report uses a hierarchical format: property header rows start with "->"
 * in the Unit column. Subtotal rows have empty Unit and Name. Data rows have
 * a unit number/code in Unit and a tenant name in Name.
 *
 * AppFolio receivables_activity report columns (actual format):
 *   Property | Payee | Status | Receipt Amount | Remarks | Reference |
 *   Receipt Date | Online Portal Activated? | Last Online Portal Payment |
 *   Property Name | Phone Numbers | Payment Type
 *
 * Environment variables required:
 *   SUPABASE_URL                e.g. https://augbrysfqwgekfhfokco.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY   (preferred) or SUPABASE_ANON_KEY
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { parse }        = require('csv-parse/sync');

// ---------------------------------------------------------------------------
// Supabase client
// ---------------------------------------------------------------------------
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error('ERROR: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY) must be set.');
    process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseDollar(raw) {
    if (!raw) return 0;
    const num = parseFloat(raw.replace(/[$,\s]/g, ''));
    return isNaN(num) ? 0 : num;
}

/**
 * Normalize phone to E.164. Handles label prefixes ("Mobile: ", "Phone: ")
 * and picks the first mobile number when multiple are comma-separated.
 */
function normalizePhone(raw) {
    if (!raw) return null;
    const entries = raw.split(',').map(s => s.trim()).filter(Boolean);
    const mobile  = entries.find(e => /^mobile\s*:/i.test(e));
    const chosen  = mobile || entries[0] || '';
    const cleaned = chosen.replace(/^[^:]+:\s*/i, '');
    const digits  = cleaned.replace(/\D/g, '');
    if (digits.length === 10)                            return '+1' + digits;
    if (digits.length === 11 && digits[0] === '1')       return '+' + digits;
    if (digits.length >= 4)                              return '+' + digits;
    return null;
}

/**
 * Extract property name from a header like:
 *   "-> Ansonia - 1628 Bellevue Ave Seattle, WA 98122"
 * Returns: "Ansonia"
 */
function extractPropertyName(headerUnit) {
    const withoutArrow = headerUnit.replace(/^->\s*/, '').trim();
    const dashIndex    = withoutArrow.indexOf(' - ');
    return dashIndex !== -1 ? withoutArrow.slice(0, dashIndex).trim() : withoutArrow;
}

/**
 * Extract 5-digit zip code from an address string.
 * Used to detect SeaTac (98188) properties automatically.
 */
function extractZip(headerUnit) {
    const match = headerUnit.match(/\b(\d{5})\b/);
    return match ? match[1] : null;
}

/**
 * Derive days_past_due from AppFolio's 0-30 and 30+ aging buckets.
 * These are dollar amounts, not day counts. We map to representative values
 * for the tier logic: 30+ → 35 days, 0-30 only → 5 days.
 *
 * NOTE: This is an approximation. AppFolio's delinquency report does not
 * expose an exact day count. Run the sync daily to keep values current.
 */
function deriveDaysPastDue(bucket0to30, bucket30plus) {
    if (bucket30plus > 0) return 35;
    if (bucket0to30  > 0) return 5;
    return 0;
}

/**
 * Build a stable composite ID used to match cases across sync runs.
 * Format: "PropertyName|UnitId"
 * AppFolio's delinquency export does not include a tenant ID field.
 */
function buildCompositeId(propertyName, unitId) {
    return propertyName + '|' + unitId;
}

/**
 * Extract case notes from Tags and Tenant Status fields.
 * Also returns is_installment_payer = true when "Payment Plan" tag is present.
 */
function parseTagsAndStatus(tags, tenantStatus) {
    const tagStr    = (tags || '').trim();
    const statusStr = (tenantStatus || '').trim();
    const noteParts = [];

    if (statusStr && statusStr !== 'Current') {
        noteParts.push('Status: ' + statusStr);
    }
    if (tagStr) {
        noteParts.push('Tags: ' + tagStr);
    }

    const isPaymentPlan = /payment plan/i.test(tagStr);

    return {
        notes:               noteParts.length > 0 ? noteParts.join(' | ') : null,
        is_installment_payer: isPaymentPlan,
    };
}

// ---------------------------------------------------------------------------
// Parse receivables_activity CSV → lookup map by tenant name
// Returns: Map<normalizedName, { portal_activated: bool, payment_type: string }>
// ---------------------------------------------------------------------------
function buildReceivablesLookup(csvPath) {
    const lookup = new Map();

    if (!csvPath) return lookup;
    if (!fs.existsSync(csvPath)) {
        console.warn('WARN: Receivables CSV not found at ' + csvPath + ' — skipping enrichment.');
        return lookup;
    }

    const raw = fs.readFileSync(csvPath, 'utf8');
    let records;
    try {
        records = parse(raw, { columns: true, skip_empty_lines: true, trim: true });
    } catch (err) {
        console.warn('WARN: Could not parse receivables CSV: ' + err.message);
        return lookup;
    }

    for (const row of records) {
        const payee = (row['Payee'] || '').trim();

        // Skip section type headers like "-> CC" (Payee will be empty)
        if (!payee) continue;

        const key           = payee.toLowerCase();
        const portalValue   = (row['Online Portal Activated?'] || '').trim().toLowerCase();
        const paymentType   = (row['Payment Type'] || '').trim();

        // Only update if we haven't seen this tenant yet (first appearance wins)
        if (!lookup.has(key)) {
            lookup.set(key, {
                portal_activated: portalValue === 'yes',
                payment_type:     paymentType || null,
            });
        }
    }

    console.log('Receivables lookup built: ' + lookup.size + ' unique tenant records.');
    return lookup;
}

// ---------------------------------------------------------------------------
// Core sync logic — one delinquency row at a time
// ---------------------------------------------------------------------------

async function syncRow(tenantData, receivablesLookup, stats) {
    const {
        tenantName, unitId, propertyName, phoneNumber,
        balanceDue, daysPastDue, compositeId,
        notes, is_installment_payer, isSeaTac,
    } = tenantData;

    // Enrich from receivables CSV if available
    const lookupKey     = tenantName.toLowerCase();
    const receivables   = receivablesLookup.get(lookupKey);
    const portalActivated = receivables ? receivables.portal_activated : true;  // default true
    const paymentType     = receivables ? receivables.payment_type     : null;

    // -----------------------------------------------------------------------
    // Balance = $0 → resolve any open case
    // -----------------------------------------------------------------------
    if (balanceDue <= 0) {
        const { data: openCases, error: lookupErr } = await supabase
            .from('delinquency_cases')
            .select('id')
            .eq('appfolio_tenant_id', compositeId)
            .eq('status', 'open')
            .limit(1);

        if (lookupErr) {
            console.error('  ERROR: Lookup failed for ' + tenantName + ': ' + lookupErr.message);
            stats.errors++;
            return;
        }

        if (openCases && openCases.length > 0) {
            const { error: resolveErr } = await supabase
                .from('delinquency_cases')
                .update({ status: 'resolved', balance_due: 0, days_past_due: 0 })
                .eq('id', openCases[0].id);

            if (resolveErr) {
                console.error('  ERROR: Could not resolve case for ' + tenantName + ': ' + resolveErr.message);
                stats.errors++;
            } else {
                console.log('  RESOLVED: ' + tenantName + ' @ ' + propertyName + ' — balance cleared');
                stats.resolved++;
            }
        }
        return;
    }

    // -----------------------------------------------------------------------
    // Check for existing open case
    // -----------------------------------------------------------------------
    const { data: existingCases, error: findErr } = await supabase
        .from('delinquency_cases')
        .select('id, balance_due, days_past_due')
        .eq('appfolio_tenant_id', compositeId)
        .eq('status', 'open')
        .limit(1);

    if (findErr) {
        console.error('  ERROR: Lookup failed for ' + tenantName + ': ' + findErr.message);
        stats.errors++;
        return;
    }

    if (existingCases && existingCases.length > 0) {
        // -------------------------------------------------------------------
        // UPDATE existing open case
        // -------------------------------------------------------------------
        const caseId     = existingCases[0].id;
        const prevBalance = parseFloat(existingCases[0].balance_due) || 0;
        const prevDays    = existingCases[0].days_past_due || 0;

        const updatePayload = {
            balance_due:          balanceDue,
            days_past_due:        daysPastDue,
            phone_number:         phoneNumber,
            seatac_property:      isSeaTac,
            is_installment_payer: is_installment_payer,
        };
        if (notes)        updatePayload.notes        = notes;
        if (paymentType)  updatePayload.payment_type = paymentType;
        // Only update portal flag if we have receivables data (don't overwrite with default)
        if (receivables)  updatePayload.online_portal_activated = portalActivated;

        const { error: updateErr } = await supabase
            .from('delinquency_cases')
            .update(updatePayload)
            .eq('id', caseId);

        if (updateErr) {
            console.error('  ERROR: Update failed for ' + tenantName + ': ' + updateErr.message);
            stats.errors++;
        } else {
            console.log(
                '  UPDATED: ' + tenantName + ' @ ' + propertyName
                + ' | $' + prevBalance.toFixed(2) + ' → $' + balanceDue.toFixed(2)
                + ' | days: ' + prevDays + ' → ' + daysPastDue
                + (isSeaTac ? ' [SeaTac]' : '')
            );
            stats.updated++;
        }

    } else {
        // -------------------------------------------------------------------
        // INSERT new case
        // -------------------------------------------------------------------
        const insertPayload = {
            tenant_name:             tenantName,
            unit_id:                 unitId          || null,
            property_name:           propertyName,
            phone_number:            phoneNumber     || null,
            email:                   null,
            balance_due:             balanceDue,
            days_past_due:           daysPastDue,
            status:                  'open',
            appfolio_tenant_id:      compositeId,
            contact_attempt_count:   0,
            notes:                   notes           || null,
            is_installment_payer:    is_installment_payer,
            seatac_property:         isSeaTac,
            online_portal_activated: portalActivated,
            payment_type:            paymentType     || null,
        };

        const { error: insertErr } = await supabase
            .from('delinquency_cases')
            .insert(insertPayload);

        if (insertErr) {
            console.error('  ERROR: Insert failed for ' + tenantName + ': ' + insertErr.message);
            stats.errors++;
        } else {
            console.log(
                '  NEW: ' + tenantName + ' @ ' + propertyName + ' unit ' + unitId
                + ' | $' + balanceDue.toFixed(2) + ' | ' + daysPastDue + ' days'
                + (isSeaTac ? ' [SeaTac]' : '')
                + (is_installment_payer ? ' [Payment Plan]' : '')
            );
            stats.inserted++;
        }
    }
}

// ---------------------------------------------------------------------------
// Parse delinquency CSV into structured rows, tracking current property
// ---------------------------------------------------------------------------
function parseDelinquencyRows(records) {
    const rows = [];
    let currentPropertyName = null;
    let currentIsSeaTac     = false;

    for (const record of records) {
        const unitField = (record['Unit'] || '').trim();
        const nameField = (record['Name'] || '').trim();

        // Property header row: Unit starts with "->"
        if (unitField.startsWith('->')) {
            currentPropertyName = extractPropertyName(unitField);
            const zip           = extractZip(unitField);
            currentIsSeaTac     = zip === '98188';
            continue;
        }

        // Subtotal / blank row: both Unit and Name are empty
        if (!unitField && !nameField) continue;

        // Skip if no current property context (shouldn't happen in valid CSV)
        if (!currentPropertyName) continue;

        // Skip rows with no tenant name
        if (!nameField) continue;

        const amountReceivable    = parseDollar(record['Amount Receivable']);
        const delinquentSubsidy   = parseDollar(record['Delinquent Subsidy Amount']);
        const tenantBalance       = amountReceivable - delinquentSubsidy;
        const bucket0to30         = parseDollar(record['0-30']);
        const bucket30plus        = parseDollar(record['30+']);
        const daysPastDue         = deriveDaysPastDue(bucket0to30, bucket30plus);

        const { notes, is_installment_payer } = parseTagsAndStatus(
            record['Tags'],
            record['Tenant Status']
        );

        rows.push({
            tenantName:           nameField,
            unitId:               unitField,
            propertyName:         currentPropertyName,
            phoneNumber:          normalizePhone(record['Phone Numbers']),
            balanceDue:           tenantBalance,
            daysPastDue:          daysPastDue,
            compositeId:          buildCompositeId(currentPropertyName, unitField),
            notes:                notes,
            is_installment_payer: is_installment_payer,
            isSeaTac:             currentIsSeaTac,
        });
    }

    return rows;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
    const delinquencyCsvPath  = process.argv[2];
    const receivablesCsvPath  = process.argv[3] || null;

    if (!delinquencyCsvPath) {
        console.error('Usage: node appfolio_sync.js /path/to/delinquency.csv [/path/to/receivables_activity.csv]');
        process.exit(1);
    }

    const resolvedDelinquency = path.resolve(delinquencyCsvPath);
    if (!fs.existsSync(resolvedDelinquency)) {
        console.error('ERROR: File not found: ' + resolvedDelinquency);
        process.exit(1);
    }

    console.log('='.repeat(60));
    console.log('AppFolio → Supabase Delinquency Sync');
    console.log('Delinquency CSV:  ' + resolvedDelinquency);
    if (receivablesCsvPath) {
        console.log('Receivables CSV:  ' + path.resolve(receivablesCsvPath));
    }
    console.log('Time: ' + new Date().toISOString());
    console.log('='.repeat(60));

    // Build receivables lookup (optional enrichment)
    const receivablesLookup = buildReceivablesLookup(
        receivablesCsvPath ? path.resolve(receivablesCsvPath) : null
    );

    // Parse delinquency CSV
    const rawCsv = fs.readFileSync(resolvedDelinquency, 'utf8');
    let records;
    try {
        records = parse(rawCsv, { columns: true, skip_empty_lines: true, trim: true });
    } catch (err) {
        console.error('ERROR: Failed to parse CSV: ' + err.message);
        process.exit(1);
    }

    const rows = parseDelinquencyRows(records);
    console.log('Tenant rows parsed: ' + rows.length);
    console.log('-'.repeat(60));

    const stats = { inserted: 0, updated: 0, resolved: 0, skipped: 0, errors: 0 };

    for (const row of rows) {
        await syncRow(row, receivablesLookup, stats);
    }

    console.log('-'.repeat(60));
    console.log('SYNC COMPLETE');
    console.log('  New cases:   ' + stats.inserted);
    console.log('  Updated:     ' + stats.updated);
    console.log('  Resolved:    ' + stats.resolved);
    console.log('  Skipped:     ' + stats.skipped);
    console.log('  Errors:      ' + stats.errors);
    console.log('='.repeat(60));

    if (stats.errors > 0) process.exit(1);
}

main().catch(err => {
    console.error('FATAL: ' + err.message);
    process.exit(1);
});
