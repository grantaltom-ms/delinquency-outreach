import crypto from 'crypto';
import { supabase } from '../lib/supabase';
import { notifyInboundReply, MatchedCase } from '../lib/slack';

const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN ?? '';

// ---------------------------------------------------------------------------
// Twilio signature verification
// ---------------------------------------------------------------------------

/**
 * Validate the X-Twilio-Signature header using HMAC-SHA1.
 * https://www.twilio.com/docs/usage/webhooks/webhooks-security
 *
 * Returns true when TWILIO_AUTH_TOKEN is not set (allows local testing).
 */
export function validateTwilioSignature(
  signature: string,
  url: string,
  params: Record<string, string>
): boolean {
  if (!TWILIO_AUTH_TOKEN) {
    console.warn('handleInbound: TWILIO_AUTH_TOKEN not set — skipping signature validation');
    return true;
  }

  // Build the signed string: URL + sorted param key+value pairs concatenated
  const sortedParams = Object.keys(params)
    .sort()
    .reduce((str, key) => str + key + (params[key] ?? ''), url);

  const expected = crypto
    .createHmac('sha1', TWILIO_AUTH_TOKEN)
    .update(sortedParams)
    .digest('base64');

  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Inbound payload
// ---------------------------------------------------------------------------

export interface TwilioInboundPayload {
  From: string;       // tenant's phone in E.164, e.g. "+12065551234"
  Body: string;       // SMS text
  SmsSid?: string;
  To?: string;        // our Twilio number
  [key: string]: string | undefined;
}

// ---------------------------------------------------------------------------
// Core handler
// ---------------------------------------------------------------------------

export async function handleInbound(payload: TwilioInboundPayload): Promise<void> {
  const fromPhone   = (payload.From  ?? '').trim();
  const messageBody = (payload.Body  ?? '').trim();
  const smsSid      = payload.SmsSid ?? null;

  if (!fromPhone || !messageBody) {
    console.warn('handleInbound: missing From or Body — ignoring');
    return;
  }

  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      event:     'inbound_received',
      from:      fromPhone,
      preview:   messageBody.slice(0, 60),
    })
  );

  // -------------------------------------------------------------------------
  // Match to an open case by phone number
  // -------------------------------------------------------------------------
  const { data: cases, error: lookupErr } = await supabase
    .from('delinquency_cases')
    .select('id, tenant_name, property_name, balance_due, days_past_due')
    .eq('phone_number', fromPhone)
    .eq('status', 'open')
    .limit(1);

  if (lookupErr) {
    console.error(`handleInbound: case lookup failed — ${lookupErr.message}`);
  }

  const matchedCase = (cases?.[0] as MatchedCase | undefined) ?? null;

  // -------------------------------------------------------------------------
  // Log to delinquency_inbound_log
  // -------------------------------------------------------------------------
  const { error: insertErr } = await supabase
    .from('delinquency_inbound_log')
    .insert({
      from_phone:     fromPhone,
      message_body:   messageBody,
      twilio_sms_sid: smsSid,
      case_id:        matchedCase ? (cases![0] as any).id : null,
      tenant_name:    matchedCase?.tenant_name    ?? null,
      property_name:  matchedCase?.property_name  ?? null,
      slack_notified: false,
    });

  if (insertErr) {
    console.error(`handleInbound: DB insert failed — ${insertErr.message}`);
  }

  // -------------------------------------------------------------------------
  // Slack notification
  // -------------------------------------------------------------------------
  const notified = await notifyInboundReply(fromPhone, messageBody, matchedCase);

  if (notified && !insertErr) {
    // Update slack_notified flag
    await supabase
      .from('delinquency_inbound_log')
      .update({ slack_notified: true })
      .eq('from_phone', fromPhone)
      .eq('twilio_sms_sid', smsSid ?? '')
      .order('received_at', { ascending: false })
      .limit(1);
  }
}
