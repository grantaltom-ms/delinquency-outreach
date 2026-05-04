import { supabase } from '../lib/supabase';
import { DelinquencyCase, EnrichedCase, OutreachLogEntry } from '../types';

/**
 * Fetch all open delinquency cases, enriched with outreach history and manager contact.
 *
 * @param caseId  If provided, fetch only this single case (manual override mode).
 */
export async function fetchCases(caseId?: string): Promise<EnrichedCase[]> {
  // -------------------------------------------------------------------------
  // 1. Fetch manager contact info keyed by property name
  // -------------------------------------------------------------------------
  const { data: propRows } = await supabase
    .from('properties')
    .select('name, manager, manager_phone');

  const managerByProperty = new Map<string, { name: string | null; phone: string | null }>();
  for (const row of (propRows ?? [])) {
    managerByProperty.set(row.name, { name: row.manager, phone: row.manager_phone });
  }

  // -------------------------------------------------------------------------
  // 2. Fetch delinquency cases
  // -------------------------------------------------------------------------
  let query = supabase
    .from('delinquency_cases')
    .select('*')
    .eq('status', 'open');

  if (caseId) {
    query = query.eq('id', caseId);
  }

  const { data: cases, error: casesError } = await query;

  if (casesError) {
    throw new Error(`fetchCases: Supabase query failed — ${casesError.message}`);
  }

  if (!cases || cases.length === 0) {
    return [];
  }

  // -------------------------------------------------------------------------
  // 3. Fetch outreach log entries for all retrieved cases in one query
  // -------------------------------------------------------------------------
  const caseIds = (cases as DelinquencyCase[]).map((c) => c.id);

  const { data: logEntries, error: logError } = await supabase
    .from('delinquency_outreach_log')
    .select('id, case_id, sent_at, trigger_day, delivery_status')
    .in('case_id', caseIds)
    .order('sent_at', { ascending: false });

  if (logError) {
    // Non-fatal: log and proceed without history
    console.warn(`fetchCases: could not load outreach log — ${logError.message}`);
  }

  const entries = (logEntries ?? []) as Pick<
    OutreachLogEntry,
    'id' | 'case_id' | 'sent_at' | 'trigger_day' | 'delivery_status'
  >[];

  // -------------------------------------------------------------------------
  // 4. Aggregate log stats per case and build enriched objects
  // -------------------------------------------------------------------------
  const logByCaseId = new Map<
    string,
    { count: number; latestSentAt: string | null; portalNudgeSent: boolean }
  >();

  for (const entry of entries) {
    const existing = logByCaseId.get(entry.case_id) ?? {
      count: 0,
      latestSentAt: null,
      portalNudgeSent: false,
    };

    existing.count += 1;

    // entries are ordered desc by sent_at — first one per case is most recent
    if (existing.latestSentAt === null) {
      existing.latestSentAt = entry.sent_at;
    }

    if (entry.trigger_day === -1) {
      existing.portalNudgeSent = true;
    }

    logByCaseId.set(entry.case_id, existing);
  }

  return (cases as DelinquencyCase[]).map((c) => {
    const history = logByCaseId.get(c.id) ?? {
      count: 0,
      latestSentAt: null,
      portalNudgeSent: false,
    };

    const mgr = managerByProperty.get(c.property_name);
    return {
      ...c,
      prior_contact_count: history.count,
      most_recent_contact_at: history.latestSentAt,
      portal_nudge_already_sent: history.portalNudgeSent,
      manager_name: mgr?.name ?? null,
      manager_phone: mgr?.phone ?? null,
    } satisfies EnrichedCase;
  });
}
