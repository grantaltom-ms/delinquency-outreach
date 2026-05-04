// =============================================================================
// ZAPIER ZAP: Delinquency Outreach — Daily Trigger
// =============================================================================
//
// ZAP STRUCTURE:
//   Step 1  — Trigger: Schedule by Zapier (daily, 8:00 AM Pacific)
//   Step 2  — Code by Zapier: Fetch open delinquency cases from Supabase
//   Step 3  — Filter by Zapier: Only continue if count > 0
//   Step 4  — Code by Zapier: Determine message tier and filter eligible cases
//   [Insert] Looping by Zapier: Loop over qualifying_cases_json line items
//   Step 5  — Code by Zapier: Build Claude prompt and call Claude API
//   Step 6  — Twilio: Send SMS (map phone_number + message_body from Step 5)
//   Step 7  — Code by Zapier: Update case in Supabase + write outreach log
//
// ZAPIER INPUT CONFIGURATION (set these as stored secrets or step inputs):
//   supabase_url       = https://augbrysfqwgekfhfokco.supabase.co
//   supabase_anon_key  = (from Zapier stored secret)
//   anthropic_api_key  = (from Zapier stored secret)
//
// IMPORTANT: All code uses ES5-style syntax (var, function declarations,
// string concatenation). No const/let, no arrow functions, no template literals.
// =============================================================================


// =============================================================================
// STEP 2 — Code by Zapier: Fetch Open Delinquency Cases from Supabase
// =============================================================================
// Zapier Input Fields to configure:
//   supabase_url      → stored secret or hardcoded
//   supabase_anon_key → stored secret
//
// Zapier Output Fields produced:
//   cases_json  (string — JSON array of open case objects)
//   count       (number — total open cases found)
//   error       (string — empty if success, error message if failure)
// =============================================================================

var STEP2_CODE = (function () {
    var SUPABASE_URL = inputData.supabase_url;
    var SUPABASE_ANON_KEY = inputData.supabase_anon_key;

    var runStep2 = async function () {
        try {
            var url = SUPABASE_URL + '/rest/v1/delinquency_cases'
                + '?status=eq.open'
                + '&select=id,tenant_name,unit_id,property_name,phone_number,email,'
                + 'balance_due,days_past_due,last_contact_date,contact_attempt_count,'
                + 'appfolio_tenant_id,notes';

            var response = await fetch(url, {
                method: 'GET',
                headers: {
                    'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
                    'apikey': SUPABASE_ANON_KEY,
                    'Content-Type': 'application/json'
                }
            });

            if (!response.ok) {
                var errText = await response.text();
                output = {
                    cases_json: '[]',
                    count: 0,
                    error: 'Supabase query failed: ' + response.status + ' — ' + errText
                };
                return;
            }

            var cases = await response.json();

            output = {
                cases_json: JSON.stringify(cases),
                count: cases.length,
                error: ''
            };

        } catch (err) {
            output = {
                cases_json: '[]',
                count: 0,
                error: 'Step 2 exception: ' + err.message
            };
        }
    };

    return runStep2();
});

// -----------------------------------------------------------------------------
// PASTE THIS INTO ZAPIER STEP 2 (remove the STEP2_CODE wrapper):
// -----------------------------------------------------------------------------
/*
var SUPABASE_URL = inputData.supabase_url;
var SUPABASE_ANON_KEY = inputData.supabase_anon_key;

var runStep = async function () {
    try {
        var url = SUPABASE_URL + '/rest/v1/delinquency_cases'
            + '?status=eq.open'
            + '&select=id,tenant_name,unit_id,property_name,phone_number,email,'
            + 'balance_due,days_past_due,last_contact_date,contact_attempt_count,'
            + 'appfolio_tenant_id,notes';

        var response = await fetch(url, {
            method: 'GET',
            headers: {
                'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
                'apikey': SUPABASE_ANON_KEY,
                'Content-Type': 'application/json'
            }
        });

        if (!response.ok) {
            var errText = await response.text();
            output = {
                cases_json: '[]',
                count: 0,
                error: 'Supabase query failed: ' + response.status + ' - ' + errText
            };
            return;
        }

        var cases = await response.json();
        output = {
            cases_json: JSON.stringify(cases),
            count: cases.length,
            error: ''
        };

    } catch (err) {
        output = {
            cases_json: '[]',
            count: 0,
            error: 'Step 2 exception: ' + err.message
        };
    }
};

return runStep();
*/


// =============================================================================
// STEP 3 — Filter by Zapier (no code needed — configure in Zapier UI)
// =============================================================================
// Filter rule: Only continue if Step 2 "count" (Number) Greater than 0
// This prevents the loop from running when there are no open cases.


// =============================================================================
// STEP 4 — Code by Zapier: Determine Message Tier and Filter Eligible Cases
// =============================================================================
// Zapier Input Fields to configure:
//   cases_json → map from Step 2 cases_json
//
// Zapier Output Fields produced:
//   qualifying_cases_json  (string — JSON array for Looping by Zapier)
//   qualifying_count       (number)
//   error                  (string)
//
// AFTER THIS STEP: Insert a "Looping by Zapier" step.
//   - Set "Values" to the qualifying_cases_json output from this step
//   - Looping by Zapier will pass one case object per iteration to Steps 5-7
// =============================================================================

/*
-- PASTE INTO ZAPIER STEP 4 --

function getMessageTier(daysPastDue) {
    if (daysPastDue >= 20) return 4;
    if (daysPastDue >= 10) return 3;
    if (daysPastDue >= 5)  return 2;
    return 1;
}

function getTierDescription(tier) {
    if (tier === 1) return 'Friendly reminder (1-4 days past due)';
    if (tier === 2) return 'Firm reminder with urgency (5-9 days past due)';
    if (tier === 3) return 'Final notice before formal action (10-19 days past due)';
    return 'Escalation notice - flag for legal review (20+ days past due)';
}

function shouldContactToday(lastContactDate) {
    if (!lastContactDate) return true;
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var lastContact = new Date(lastContactDate);
    lastContact.setHours(0, 0, 0, 0);
    var diffMs = today.getTime() - lastContact.getTime();
    var diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    return diffDays > 4;
}

function isSeaTacProperty(propertyName) {
    var name = (propertyName || '').toLowerCase();
    return name.indexOf('seatac') !== -1 || name.indexOf('sea-tac') !== -1;
}

var runStep = async function () {
    try {
        var casesJson = inputData.cases_json || '[]';
        var cases = JSON.parse(casesJson);
        var qualifying = [];

        for (var i = 0; i < cases.length; i++) {
            var c = cases[i];
            var daysPastDue = parseInt(c.days_past_due, 10) || 0;

            if (!shouldContactToday(c.last_contact_date)) {
                continue;
            }

            var tier = getMessageTier(daysPastDue);

            qualifying.push({
                case_id:               c.id,
                tenant_name:           c.tenant_name,
                property_name:         c.property_name,
                balance_due:           c.balance_due,
                days_past_due:         daysPastDue,
                phone_number:          c.phone_number || '',
                email:                 c.email || '',
                message_tier:          tier,
                tier_description:      getTierDescription(tier),
                contact_attempt_count: parseInt(c.contact_attempt_count, 10) || 0,
                is_seatac:             isSeaTacProperty(c.property_name) ? 'yes' : 'no',
                notes:                 c.notes || ''
            });
        }

        output = {
            qualifying_cases_json: JSON.stringify(qualifying),
            qualifying_count: qualifying.length,
            error: ''
        };

    } catch (err) {
        output = {
            qualifying_cases_json: '[]',
            qualifying_count: 0,
            error: 'Step 4 exception: ' + err.message
        };
    }
};

return runStep();
*/


// =============================================================================
// STEP 5 — Code by Zapier: Build Claude Prompt and Call Claude API
// =============================================================================
// ** Insert "Looping by Zapier" BEFORE this step. **
//
// Zapier Input Fields to configure (map from Loop Item):
//   case_id               → Loop Item case_id
//   tenant_name           → Loop Item tenant_name
//   property_name         → Loop Item property_name
//   balance_due           → Loop Item balance_due
//   days_past_due         → Loop Item days_past_due
//   phone_number          → Loop Item phone_number
//   message_tier          → Loop Item message_tier
//   contact_attempt_count → Loop Item contact_attempt_count
//   is_seatac             → Loop Item is_seatac
//   notes                 → Loop Item notes
//   anthropic_api_key     → stored secret
//
// Zapier Output Fields produced:
//   message_body   (string — the Claude-generated SMS text)
//   claude_prompt  (string — full prompt for audit log)
//   case_id        (string — passed through for Step 7)
//   phone_number   (string — normalized E.164 for Twilio)
//   days_past_due  (number — passed through for Step 7)
//   message_tier   (number — passed through for Step 7)
//   error          (string)
// =============================================================================

/*
-- PASTE INTO ZAPIER STEP 5 --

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
        return 'TONE: Warm and friendly reminder. This is the first outreach.\n'
            + 'REQUIREMENTS:\n'
            + '- Maximum 160 characters total\n'
            + '- Acknowledge they may have simply overlooked the payment\n'
            + '- Mention the online payment option (rentmilestone.com)\n'
            + '- Do not use urgency language or any implied threat\n'
            + '- End with a friendly closing' + seaTacNote;
    }

    if (tier === 2 || tier === '2') {
        return 'TONE: Firm but professional reminder. Balance is 5-9 days past due.\n'
            + 'REQUIREMENTS:\n'
            + '- Maximum 160 characters total\n'
            + '- Convey mild urgency without threatening language\n'
            + '- Mention the online payment option (rentmilestone.com)\n'
            + '- Suggest they contact the office if they have questions\n'
            + '- Do not mention eviction or legal consequences' + seaTacNote;
    }

    if (tier === 3 || tier === '3') {
        return 'TONE: Firm and serious. Balance is 10-19 days past due. '
            + 'This is the final notice before formal action is considered.\n'
            + 'REQUIREMENTS:\n'
            + '- Maximum 320 characters total\n'
            + '- State that if not resolved within 5 days, formal action may follow\n'
            + '- Do NOT specify what formal action or mention eviction by name\n'
            + '- Include the online payment option (rentmilestone.com)\n'
            + '- Encourage them to call the office immediately if they need assistance' + seaTacNote;
    }

    // Tier 4
    return 'TONE: Formal and factual. Balance is 20+ days past due. '
        + 'Account has been flagged for review.\n'
        + 'REQUIREMENTS:\n'
        + '- Maximum 320 characters total\n'
        + '- State the account has been flagged for formal review\n'
        + '- Include Grant Carlson\'s direct cell number for the tenant to call: '
        + '(C) 206-553-9098\n'
        + '- Do not specify a legal action or eviction date\n'
        + '- Maintain a factual, non-threatening tone' + seaTacNote;
}

function buildClaudePrompt(firstName, propertyName, balanceFormatted, daysPastDue,
                            tier, contactAttemptCount, isSeaTac, notes) {
    var notesSection = notes
        ? 'ADDITIONAL CONTEXT: ' + notes + '\n'
        : '';

    var prompt = 'You are a professional property manager at Milestone Properties '
        + 'in the Seattle area drafting a compliance-safe tenant outreach SMS.\n\n'
        + MESSAGE_GUARDRAILS + '\n\n'
        + 'TENANT INFORMATION:\n'
        + '- First Name: ' + firstName + '\n'
        + '- Property: ' + propertyName + '\n'
        + '- Balance Due: ' + balanceFormatted + '\n'
        + '- Days Past Due: ' + daysPastDue + '\n'
        + '- Previous Contact Attempts: ' + contactAttemptCount + '\n'
        + '- SeaTac Property (special rules apply): ' + isSeaTac + '\n'
        + notesSection
        + '\nMESSAGE TIER: ' + tier + '\n\n'
        + 'TIER INSTRUCTIONS:\n'
        + buildTierInstructions(tier, isSeaTac) + '\n\n'
        + 'Return ONLY the message text. No preamble, no explanation, '
        + 'no quotation marks around the message.';

    return prompt;
}

var runStep = async function () {
    try {
        var caseId            = inputData.case_id || '';
        var tenantName        = inputData.tenant_name || '';
        var propertyName      = inputData.property_name || '';
        var balanceDue        = inputData.balance_due || '0';
        var daysPastDue       = parseInt(inputData.days_past_due, 10) || 0;
        var rawPhone          = inputData.phone_number || '';
        var messageTier       = inputData.message_tier || 1;
        var contactAttempts   = parseInt(inputData.contact_attempt_count, 10) || 0;
        var isSeaTac          = inputData.is_seatac || 'no';
        var notes             = inputData.notes || '';
        var anthropicApiKey   = inputData.anthropic_api_key;

        var firstName         = getFirstName(tenantName);
        var balanceFormatted  = formatDollar(balanceDue);
        var phoneNormalized   = normalizePhone(rawPhone);
        var claudePrompt      = buildClaudePrompt(
            firstName, propertyName, balanceFormatted,
            daysPastDue, messageTier, contactAttempts, isSeaTac, notes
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
                case_id:       caseId,
                phone_number:  phoneNormalized,
                days_past_due: daysPastDue,
                message_tier:  messageTier,
                error: 'Claude API error: ' + claudeResponse.status + ' - ' + errText
            };
            return;
        }

        var claudeData = await claudeResponse.json();
        var messageBody = claudeData.content[0].text.trim();

        output = {
            message_body:  messageBody,
            claude_prompt: claudePrompt,
            case_id:       caseId,
            phone_number:  phoneNormalized,
            days_past_due: daysPastDue,
            message_tier:  messageTier,
            error: ''
        };

    } catch (err) {
        output = {
            message_body:  '',
            claude_prompt: '',
            case_id:       inputData.case_id || '',
            phone_number:  '',
            days_past_due: 0,
            message_tier:  0,
            error: 'Step 5 exception: ' + err.message
        };
    }
};

return runStep();
*/


// =============================================================================
// STEP 6 — Twilio: Send SMS (configure in Zapier UI — no custom code needed)
// =============================================================================
// Twilio step configuration:
//   Account SID: (stored credential)
//   Auth Token:  (stored credential)
//   From Number: (stored credential — your Twilio number in E.164)
//   To Number:   → map from Step 5 phone_number
//   Message:     → map from Step 5 message_body
//
// Add a Filter BEFORE Step 6: Only continue if Step 5 "error" is empty
// and Step 5 "phone_number" is not empty.


// =============================================================================
// STEP 7 — Code by Zapier: Update Supabase Case + Write Outreach Log
// =============================================================================
// Zapier Input Fields to configure:
//   case_id           → map from Step 5 case_id
//   days_past_due     → map from Step 5 days_past_due
//   message_body      → map from Step 5 message_body
//   claude_prompt     → map from Step 5 claude_prompt
//   message_tier      → map from Step 5 message_tier
//   contact_attempt_count → map from Loop Item contact_attempt_count
//   supabase_url      → stored secret
//   supabase_anon_key → stored secret
//
// Zapier Output Fields produced:
//   case_updated   (boolean string)
//   log_written    (boolean string)
//   error          (string)
// =============================================================================

/*
-- PASTE INTO ZAPIER STEP 7 --

function formatDateYMD(date) {
    var d = new Date(date);
    var year  = d.getFullYear();
    var month = ('0' + (d.getMonth() + 1)).slice(-2);
    var day   = ('0' + d.getDate()).slice(-2);
    return year + '-' + month + '-' + day;
}

var runStep = async function () {
    var caseId            = inputData.case_id;
    var daysPastDue       = parseInt(inputData.days_past_due, 10) || 0;
    var messageBody       = inputData.message_body || '';
    var claudePrompt      = inputData.claude_prompt || '';
    var messageTier       = inputData.message_tier || 1;
    var contactAttempts   = parseInt(inputData.contact_attempt_count, 10) || 0;
    var SUPABASE_URL      = inputData.supabase_url;
    var SUPABASE_ANON_KEY = inputData.supabase_anon_key;
    var todayStr          = formatDateYMD(new Date());

    var errors = [];

    try {
        // --------------------------------------------------------
        // 1. Update delinquency_cases
        // --------------------------------------------------------
        var updatePayload = {
            last_contact_date:     todayStr,
            contact_attempt_count: contactAttempts + 1
        };

        if (daysPastDue >= 20) {
            updatePayload.status = 'escalated';
        }

        var updateUrl = SUPABASE_URL + '/rest/v1/delinquency_cases'
            + '?id=eq.' + caseId;

        var updateResponse = await fetch(updateUrl, {
            method: 'PATCH',
            headers: {
                'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
                'apikey': SUPABASE_ANON_KEY,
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
        // --------------------------------------------------------
        var logPayload = {
            case_id:           caseId,
            message_channel:   'sms',
            message_body:      messageBody,
            sent_at:           new Date().toISOString(),
            trigger_day:       daysPastDue,
            delivery_status:   'sent',
            claude_prompt_used: claudePrompt
        };

        var logUrl = SUPABASE_URL + '/rest/v1/delinquency_outreach_log';

        var logResponse = await fetch(logUrl, {
            method: 'POST',
            headers: {
                'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
                'apikey': SUPABASE_ANON_KEY,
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
            error: 'Step 7 exception: ' + err.message
        };
    }
};

return runStep();
*/
