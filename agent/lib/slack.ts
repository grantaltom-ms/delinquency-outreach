const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN ?? '';
const SLACK_INBOUND_CHANNEL = process.env.SLACK_INBOUND_CHANNEL ?? '';

export interface MatchedCase {
  tenant_name: string;
  property_name: string;
  balance_due: number;
  days_past_due: number;
}

/**
 * Post an inbound tenant reply notification to the configured Slack channel.
 * Silently skips if SLACK_BOT_TOKEN or SLACK_INBOUND_CHANNEL are not set.
 */
export async function notifyInboundReply(
  fromPhone: string,
  messageBody: string,
  matchedCase: MatchedCase | null
): Promise<boolean> {
  if (!SLACK_BOT_TOKEN || !SLACK_INBOUND_CHANNEL) {
    console.warn(
      'notifyInboundReply: SLACK_BOT_TOKEN or SLACK_INBOUND_CHANNEL not set — skipping Slack notification'
    );
    return false;
  }

  const tenantLine = matchedCase
    ? `*${matchedCase.tenant_name}* @ ${matchedCase.property_name} | $${Number(matchedCase.balance_due).toFixed(2)} due | ${matchedCase.days_past_due} days past due`
    : `Unknown tenant — no open case found for ${fromPhone}`;

  const text = [
    '📩 *Tenant Reply*',
    tenantLine,
    '',
    `_"${messageBody}"_`,
  ].join('\n');

  try {
    const res = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SLACK_BOT_TOKEN}`,
      },
      body: JSON.stringify({ channel: SLACK_INBOUND_CHANNEL, text }),
    });

    const json = (await res.json()) as { ok: boolean; error?: string };

    if (!json.ok) {
      console.error(`notifyInboundReply: Slack API error — ${json.error}`);
      return false;
    }

    return true;
  } catch (err) {
    console.error(`notifyInboundReply: fetch failed — ${(err as Error).message}`);
    return false;
  }
}
