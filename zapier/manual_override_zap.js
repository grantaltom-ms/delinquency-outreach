// =============================================================================
// ZAPIER ZAP: Delinquency Case — Manual Override Trigger
// =============================================================================
//
// PURPOSE: Allows Grant or building managers to force an outreach message at
// any tier at any time, bypassing the days_past_due count rules.
//
// ZAP STRUCTURE:
//   Step 1  — Trigger: Webhooks by Zapier (Catch Hook)
//             POST body must include: case_id, override_tier (1-4)
//             Optional: custom_note (appended to Claude context)
//
//   Step 2  — Code by Zapier: Fetch case from Supabase by case_id
//
//   Step 3  — Code by Zapier: Build Claude prompt and call Claude API
//             (uses override_tier instead of days_past_due-based tier)
//
//   Step 4  — Twilio: Send SMS (map from Step 3 outputs)
//
//   Step 5  — Code by Zapier: Update Supabase case + write outreach log
//
// WEBHOOK PAYLOAD FORMAT:
//   POST https://hooks.zapier.com/hooks/catch/YOUR_HOOK_ID/
//   Content-Type: application/json
//   {
//     "case_id": "uuid-here",
//     "override_tier": 3,
//     "custom_note": "Tenant called office, confirmed payment by Friday"
//   }
//
// ZAPIER INPUT CONFIGURATION (stored secrets):
//   supabase_url       = https://augbrysfqwgekfhfokco.supabase.co
//   supabase_anon_key  = (stored secret)
//   anthropic_api_key  = (stored secret)
//
// IMPORTANT: All code uses ES5-style syntax (var, function declarations,
// string concatenation). No const/let, no arrow functions, no template literals.
// =============================================================================


// =============================================================================
// STEP 2 — Code by Zapier: Fetch Case from Supabase by case_id
// =============================================================================
// Zapier Input Fields to configure:
//   case_id           → map from Step 1 (webhook) case_id
//   supabase_url      → stored secret
//   supabase_anon_key → stored secret
//
// Zapier Output Fields produced:
//   tenant_name           (string)
//   property_name         (string)
//   balance_due           (string)
//   days_past_due         (number)
//   phone_number          (string)
//   email                 (string)
//   contact_attempt_count (number)
//   is_seatac             (string — 'yes' or 'no')
//   notes                 (string)
//   status                (string)
//   error                 (string)
// =============================================================================

/*
-- PASTE INTO ZAPIER STEP 2 --

function isSeaTacProperty(propertyName) {
    var name = (propertyName || '').toLowerCase();
    return name.indexOf('seatac') !== -1 || name.indexOf('sea-tac') !== -1;
}

var runStep = async function () {
    try {
        var caseId        = inputData.case_id;
        var SUPABASE_URL  = inputData.supabase_url;
        var ANON_KEY      = inputData.supabase_anon_key;

        if (!caseId) {
            output = { error: 'No case_id provided in webhook payload' };
            return;
        }

        var url = SUPABASE_URL + '/rest/v1/delinquency_cases'
            + '?id=eq.' + encodeURIComponent(caseId)
            + '&select=id,tenant_name,property_name,phone_number,email,'
            + 'balance_due,days_past_due,contact_attempt_count,status,notes';

        var response = await fetch(url, {
            method: 'GET',
            headers: {
                'Authorization': 'Bearer ' + ANON_KEY,
                'apikey': ANON_KEY,
                'Content-Type': 'application/json'
            }
        });

        if (!response.ok) {
            var errText = await response.text();
            output = {
                error: 'Supabase lookup failed: ' + response.status + ' - ' + errText
            };
            return;
        }

        var rows = await response.json();

        if (!rows || rows.length === 0) {
            output = { error: 'No case found for case_id: ' + caseId };
            return;
        }

        var c = rows[0];

        output = {
            tenant_name:           c.tenant_name || '',
            property_name:         c.property_name || '',
            balance_due:           c.balance_due || '0',
            days_past_due:         parseInt(c.days_past_due, 10) || 0,
            phone_number:          c.phone_number || '',
            email:                 c.email || '',
            contact_attempt_count: parseInt(c.contact_attempt_count, 10) || 0,
            is_seatac:             isSeaTacProperty(c.property_name) ? 'yes' : 'no',
            notes:                 c.notes || '',
            status:                c.status || 'open',
            error:                 ''
        };

    } catch (err) {
        output = { error: 'Step 2 exception: ' + err.message };
    }
};

return runStep();
*/


// =============================================================================
// STEP 3 — Code by Zapier: Build Claude Prompt and Call Claude API
// =============================================================================
// Zapier Input Fields to configure:
//   case_id               → map from Step 1 (webhook) case_id
//   override_tier         → map from Step 1 (webhook) override_tier
//   custom_note           → map from Step 1 (webhook) custom_note
//   tenant_name           → map from Step 2 tenant_name
//   property_name         → map from Step 2 property_name
//   balance_due           → map from Step 2 balance_due
//   days_past_due         → map from Step 2 days_past_due
//   phone_number          → map from Step 2 phone_number
//   contact_attempt_count → map from Step 2 contact_attempt_count
//   is_seatac             → map from Step 2 is_seatac
//   notes                 → map from Step 2 notes
//   anthropic_api_key     → stored secret
//
// Zapier Output Fields produced:
//   message_body   (string)
//   claude_prompt  (string)
//   phone_number   (string — normalized E.164)
//   case_id        (string — passed through)
//   days_past_due  (number — passed through)
//   override_tier  (number — passed through)
//   error          (string)
// =============================================================================

/*
-- PASTE INTO ZAPIER STEP 3 --

// Washington State RCW 59.18 and Milestone Properties compliance guardrails.
// This constant is injected into EVERY Claude prompt — never omit it.
var MESSAGE_GUARDRAILS = 'LEGAL AND COMPLIANCE GUARDRAILS (MUST FOLLOW):\n'
    + '1. Washington State RCW 59.18 compliance: Never use threatening language '
    + 'or imply illegal actions will occur on a specific date.\n'
    + '2. Never promise or imply a specific eviction date in any automated message.\n'
    + '3. Never explicitly mention "eviction" in Tier 1, 2, or 3 messages.\n'
    + '4. Include the payment portal where appropriate: Pay online at rentmilestone.com\n'
    + '5. SeaTac properties (SeaTac Municipal Code Chapter 4.05) require additional '
    + 'advance notice before any formal action — if is_seatac=yes, do NOT imply '
    + 'imminent action and flag message as needing manager review.\n'
    + '6. Use plain English in Tier 1-3. No legal jargon.\n'
    + '7. Never make false statements about credit reporting or legal consequences.\n'
    + '8. Be professional and empathetic. Assume the tenant intends to pay.\n'
    + '9. Tier 4 may state the account has been flagged for review, '
    + 'but must NOT threaten specific legal action or a date.\n'
    + '10. Do not fabricate payment amounts, dates, or contact information.';

function getFirstName(tenantName) {
    var parts = (tenantName || '').trim().split(' ');
    return parts[0] || tenantName;
}

function formatDollar(amount) {
    var num = parseFloat(amount);
    if (isNaN(num)) return '$0.00';
    var parts = num.toFixed(2).split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return '$' + parts[0] + '.' + parts[1];
}

function normalizePhone(phone) {
    if (!phone) return '';
    var digits = phone.replace(/\D/g, '');
    if (digits.length === 10) return '+1' + digits;
    if (digits.length === 11 && digits.charAt(0) === '1') return '+' + digits;
    if (digits.length > 0) return '+' + digits;
    return '';
}

function buildTierInstructions(tier, isSeaTac) {
    var seaTacNote = isSeaTac === 'yes'
        ? ' NOTE: This is a SeaTac property (SeaTac Municipal Code Chapter 4.05). '
        + 'Do not imply imminent formal action. Keep tone informational only.'
        : '';

    if (tier === 1 || tier === '1') {
        return 'TONE: Warm and friendly reminder.\n'
            + 'REQUIREMENTS:\n'
            + '- Maximum 160 characters total\n'
            + '- Acknowledge they may have simply overlooked the payment\n'
            + '- Mention the online payment option (rentmilestone.com)\n'
            + '- Do not use urgency language or any implied threat\n'
            + '- End with a friendly closing' + seaTacNote;
    }
    if (tier === 2 || tier === '2') {
        return 'TONE: Firm but professional reminder.\n'
            + 'REQUIREMENTS:\n'
            + '- Maximum 160 characters total\n'
            + '- Convey mild urgency without threatening language\n'
            + '- Mention the online payment option (rentmilestone.com)\n'
            + '- Suggest they contact the office if they have questions\n'
            + '- Do not mention eviction or legal consequences' + seaTacNote;
    }
    if (tier === 3 || tier === '3') {
        return 'TONE: Firm and serious. This is a final notice before formal action.\n'
            + 'REQUIREMENTS:\n'
            + '- Maximum 320 characters total\n'
            + '- State that if not resolved within 5 days, formal action may follow\n'
            + '- Do NOT specify what formal action or mention eviction by name\n'
            + '- Include the online payment option (rentmilestone.com)\n'
            + '- Encourage them to call the office immediately' + seaTacNote;
    }
    // Tier 4
    return 'TONE: Formal and factual. Account has been flagged for review.\n'
        + 'REQUIREMENTS:\n'
        + '- Maximum 320 characters total\n'
        + '- State the account has been flagged for formal review\n'
        + '- Include Grant Carlson\'s direct cell number: (C) 206-553-9098\n'
        + '- Do not specify a legal action or eviction date\n'
        + '- Maintain a factual, non-threatening tone' + seaTacNote;
}

function buildClaudePrompt(firstName, propertyName, balanceFormatted, daysPastDue,
                            tier, contactAttempts, isSeaTac, notes, customNote) {
    var notesSection = '';
    if (notes) notesSection = notesSection + 'Case Notes: ' + notes + '\n';
    if (customNote) notesSection = notesSection + 'Manager Override Note: ' + customNote + '\n';

    var manualOverrideSection = 'NOTE: This message was manually triggered by a '
        + 'Milestone Properties manager using override tier ' + tier + '. '
        + 'The tenant\'s balance has been ' + daysPastDue + ' days past due.\n\n';

    return 'You are a professional property manager at Milestone Properties '
        + 'in the Seattle area drafting a compliance-safe tenant outreach SMS.\n\n'
        + MESSAGE_GUARDRAILS + '\n\n'
        + manualOverrideSection
        + 'TENANT INFORMATION:\n'
        + '- First Name: ' + firstName + '\n'
        + '- Property: ' + propertyName + '\n'
        + '- Balance Due: ' + balanceFormatted + '\n'
        + '- Days Past Due: ' + daysPastDue + '\n'
        + '- Previous Contact Attempts: ' + contactAttempts + '\n'
        + '- SeaTac Property (special rules apply): ' + isSeaTac + '\n'
        + (notesSection ? '\nADDITIONAL CONTEXT:\n' + notesSection : '')
        + '\nMESSAGE TIER: ' + tier + ' (manually overridden by manager)\n\n'
        + 'TIER INSTRUCTIONS:\n'
        + buildTierInstructions(tier, isSeaTac) + '\n\n'
        + 'Return ONLY the message text. No preamble, no explanation, '
        + 'no quotation marks around the message.';
}

var runStep = async function () {
    try {
        var caseId          = inputData.case_id || '';
        var overrideTier    = inputData.override_tier || 1;
        var customNote      = inputData.custom_note || '';
        var tenantName      = inputData.tenant_name || '';
        var propertyName    = inputData.property_name || '';
        var balanceDue      = inputData.balance_due || '0';
        var daysPastDue     = parseInt(inputData.days_past_due, 10) || 0;
        var rawPhone        = inputData.phone_number || '';
        var contactAttempts = parseInt(inputData.contact_attempt_count, 10) || 0;
        var isSeaTac        = inputData.is_seatac || 'no';
        var notes           = inputData.notes || '';
        var anthropicApiKey = inputData.anthropic_api_key;

        var firstName        = getFirstName(tenantName);
        var balanceFormatted = formatDollar(balanceDue);
        var phoneNormalized  = normalizePhone(rawPhone);

        var claudePrompt = buildClaudePrompt(
            firstName, propertyName, balanceFormatted, daysPastDue,
            overrideTier, contactAttempts, isSeaTac, notes, customNote
        );

        var claudeResponse = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'x-api-key': anthropicApiKey,
                'anthropic-version': '2023-06-01',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                model: 'claude-sonnet-4-5-20250929',
                max_tokens: 300,
                messages: [
                    {
                        role: 'user',
                        content: claudePrompt
                    }
                ]
            })
        });

        if (!claudeResponse.ok) {
            var errText = await claudeResponse.text();
            output = {
                message_body:  '',
                claude_prompt: claudePrompt,
                phone_number:  phoneNormalized,
                case_id:       caseId,
                days_past_due: daysPastDue,
                override_tier: overrideTier,
                error: 'Claude API error: ' + claudeResponse.status + ' - ' + errText
            };
            return;
        }

        var claudeData  = await claudeResponse.json();
        var messageBody = claudeData.content[0].text.trim();

        output = {
            message_body:  messageBody,
            claude_prompt: claudePrompt,
            phone_number:  phoneNormalized,
            case_id:       caseId,
            days_past_due: daysPastDue,
            override_tier: overrideTier,
            error:         ''
        };

    } catch (err) {
        output = {
            message_body:  '',
            claude_prompt: '',
            phone_number:  '',
            case_id:       inputData.case_id || '',
            days_past_due: 0,
            override_tier: inputData.override_tier || 0,
            error: 'Step 3 exception: ' + err.message
        };
    }
};

return runStep();
*/


// =============================================================================
// STEP 4 — Twilio: Send SMS (configure in Zapier UI — no custom code needed)
// =============================================================================
// Twilio step configuration:
//   Account SID: (stored credential)
//   Auth Token:  (stored credential)
//   From Number: (stored credential)
//   To Number:   → map from Step 3 phone_number
//   Message:     → map from Step 3 message_body
//
// Add a Filter BEFORE Step 4: Only continue if Step 3 "error" is empty
// and Step 3 "phone_number" is not empty and Step 3 "message_body" is not empty.


// =============================================================================
// STEP 5 — Code by Zapier: Update Supabase Case + Write Outreach Log
// =============================================================================
// Zapier Input Fields to configure:
//   case_id               → map from Step 3 case_id
//   days_past_due         → map from Step 3 days_past_due
//   override_tier         → map from Step 3 override_tier
//   message_body          → map from Step 3 message_body
//   claude_prompt         → map from Step 3 claude_prompt
//   contact_attempt_count → map from Step 2 contact_attempt_count
//   supabase_url          → stored secret
//   supabase_anon_key     → stored secret
//
// Zapier Output Fields produced:
//   case_updated   (string)
//   log_written    (string)
//   error          (string)
// =============================================================================

/*
-- PASTE INTO ZAPIER STEP 5 --

function formatDateYMD(date) {
    var d = new Date(date);
    var year  = d.getFullYear();
    var month = ('0' + (d.getMonth() + 1)).slice(-2);
    var day   = ('0' + d.getDate()).slice(-2);
    return year + '-' + month + '-' + day;
}

var runStep = async function () {
    var caseId          = inputData.case_id;
    var daysPastDue     = parseInt(inputData.days_past_due, 10) || 0;
    var overrideTier    = parseInt(inputData.override_tier, 10) || 1;
    var messageBody     = inputData.message_body || '';
    var claudePrompt    = inputData.claude_prompt || '';
    var contactAttempts = parseInt(inputData.contact_attempt_count, 10) || 0;
    var SUPABASE_URL    = inputData.supabase_url;
    var ANON_KEY        = inputData.supabase_anon_key;
    var todayStr        = formatDateYMD(new Date());
    var errors          = [];

    try {
        // --------------------------------------------------------
        // 1. Update delinquency_cases
        // --------------------------------------------------------
        var updatePayload = {
            last_contact_date:     todayStr,
            contact_attempt_count: contactAttempts + 1
        };

        // Escalate if override tier is 4 regardless of days_past_due
        if (overrideTier >= 4 || daysPastDue >= 20) {
            updatePayload.status = 'escalated';
        }

        var updateUrl = SUPABASE_URL + '/rest/v1/delinquency_cases'
            + '?id=eq.' + caseId;

        var updateResponse = await fetch(updateUrl, {
            method: 'PATCH',
            headers: {
                'Authorization': 'Bearer ' + ANON_KEY,
                'apikey': ANON_KEY,
                'Content-Type': 'application/json',
                'Prefer': 'return=minimal'
            },
            body: JSON.stringify(updatePayload)
        });

        if (!updateResponse.ok) {
            var updateErr = await updateResponse.text();
            errors.push('Case update failed: ' + updateResponse.status + ' - ' + updateErr);
        }

        // --------------------------------------------------------
        // 2. Insert into delinquency_outreach_log
        //    Note: trigger_day uses override_tier for manual runs
        // --------------------------------------------------------
        var logPayload = {
            case_id:            caseId,
            message_channel:    'sms',
            message_body:       messageBody,
            sent_at:            new Date().toISOString(),
            trigger_day:        daysPastDue,
            delivery_status:    'sent',
            claude_prompt_used: claudePrompt
        };

        var logUrl = SUPABASE_URL + '/rest/v1/delinquency_outreach_log';

        var logResponse = await fetch(logUrl, {
            method: 'POST',
            headers: {
                'Authorization': 'Bearer ' + ANON_KEY,
                'apikey': ANON_KEY,
                'Content-Type': 'application/json',
                'Prefer': 'return=minimal'
            },
            body: JSON.stringify(logPayload)
        });

        if (!logResponse.ok) {
            var logErr = await logResponse.text();
            errors.push('Log insert failed: ' + logResponse.status + ' - ' + logErr);
        }

        output = {
            case_updated: errors.length === 0 ? 'true' : 'false',
            log_written:  errors.length === 0 ? 'true' : 'false',
            error:        errors.join('; ')
        };

    } catch (err) {
        output = {
            case_updated: 'false',
            log_written:  'false',
            error: 'Step 5 exception: ' + err.message
        };
    }
};

return runStep();
*/
