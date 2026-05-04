import { format, getDate, startOfMonth, endOfMonth, subMonths } from 'date-fns';
import { supabase } from '../lib/supabase';
import { EnrichedCase, PaymentProfile, ScoredCase } from '../types';

// ---------------------------------------------------------------------------
// gl_transactions schema (confirmed against live table 2026-03-30)
//   unit_id          TEXT    — links to delinquency_cases.unit_id
//   transaction_date DATE    — date of transaction
//   credit           NUMERIC — money received from tenant (payments)
//   debit            NUMERIC — charges posted to tenant
//   transaction_type TEXT    — indicates payment vs charge
//   description      TEXT    — free-text description
// ---------------------------------------------------------------------------
interface GlTransaction {
  unit_id: string | null;
  transaction_date: string;
  credit: number;
  transaction_type: string | null;
  description: string | null;
}

// ---------------------------------------------------------------------------
// rent_roll schema assumptions
// NOTE: The rent_roll table is expected to have at minimum:
//   unit_id       TEXT
//   monthly_rent  NUMERIC
// ---------------------------------------------------------------------------
interface RentRollRow {
  monthly_rent: number;
}

/** Returns true if a transaction type string looks like a payment/receipt. */
function isPaymentTransaction(type: string | null, description: string | null): boolean {
  const t = (type ?? '').toLowerCase();
  const d = (description ?? '').toLowerCase();
  return (
    t.includes('payment') ||
    t.includes('receipt') ||
    t.includes('cash') ||
    t.includes('check') ||
    t.includes('ach') ||
    d.includes('payment received') ||
    d.includes('rent payment')
  );
}

/**
 * Compute a PaymentProfile for a single case using Supabase transaction history.
 * Falls back to values already stored on the case record when data is unavailable.
 */
export async function scoreCase(enrichedCase: EnrichedCase): Promise<ScoredCase> {
  const now = new Date();

  // Fall-back profile sourced directly from the case record
  const fallbackProfile: PaymentProfile = {
    typical_pay_day: enrichedCase.typical_pay_day,
    pay_consistency: enrichedCase.pay_consistency,
    is_installment_payer: enrichedCase.is_installment_payer,
    cumulative_paid_this_month: enrichedCase.cumulative_paid_this_month,
    monthly_rent_amount: enrichedCase.monthly_rent_amount,
  };

  // Can't compute history without a unit_id
  if (!enrichedCase.unit_id) {
    return { ...enrichedCase, payment_profile: fallbackProfile };
  }

  // -------------------------------------------------------------------------
  // 1. Fetch payment transactions — last 6 months
  // -------------------------------------------------------------------------
  const sixMonthsAgo = subMonths(now, 6);

  const { data: rawTransactions, error: txError } = await supabase
    .from('gl_transactions')
    .select('unit_id, transaction_date, credit, transaction_type, description')
    .eq('unit_id', enrichedCase.unit_id)
    .gte('transaction_date', format(sixMonthsAgo, 'yyyy-MM-dd'))
    .order('transaction_date', { ascending: false });

  if (txError || !rawTransactions) {
    console.warn(
      `scoreCase [${enrichedCase.id}]: gl_transactions query failed — ${txError?.message ?? 'no data'}. Using case fallback.`
    );
    return { ...enrichedCase, payment_profile: fallbackProfile };
  }

  const transactions = rawTransactions as GlTransaction[];
  const payments = transactions.filter((t) =>
    Number(t.credit) > 0 && isPaymentTransaction(t.transaction_type, t.description)
  );

  // -------------------------------------------------------------------------
  // 2. typical_pay_day — median day-of-month across all payment dates
  // -------------------------------------------------------------------------
  let typical_pay_day: number | null = enrichedCase.typical_pay_day;

  if (payments.length > 0) {
    const payDays = payments.map((p) => getDate(new Date(p.transaction_date)));
    payDays.sort((a, b) => a - b);
    const mid = Math.floor(payDays.length / 2);
    typical_pay_day =
      payDays.length % 2 !== 0
        ? payDays[mid]
        : Math.round((payDays[mid - 1] + payDays[mid]) / 2);
  }

  // -------------------------------------------------------------------------
  // 3. pay_consistency
  // -------------------------------------------------------------------------
  let pay_consistency: PaymentProfile['pay_consistency'] = enrichedCase.pay_consistency;

  if (typical_pay_day !== null) {
    if (typical_pay_day <= 5) pay_consistency = 'early';
    else if (typical_pay_day <= 15) pay_consistency = 'mid';
    else pay_consistency = 'late';
  }

  // -------------------------------------------------------------------------
  // 4. is_installment_payer — 2+ payments in any of the last 3 months
  // -------------------------------------------------------------------------
  const threeMonthsAgo = subMonths(now, 3);
  const recentPayments = payments.filter(
    (p) => new Date(p.transaction_date) >= threeMonthsAgo
  );

  const paymentsByMonth: Record<string, number> = {};
  for (const p of recentPayments) {
    const key = format(new Date(p.transaction_date), 'yyyy-MM');
    paymentsByMonth[key] = (paymentsByMonth[key] ?? 0) + 1;
  }

  const is_installment_payer = Object.values(paymentsByMonth).some((count) => count >= 2);

  // -------------------------------------------------------------------------
  // 5. cumulative_paid_this_month
  // -------------------------------------------------------------------------
  const monthStart = startOfMonth(now);
  const monthEnd = endOfMonth(now);

  const thisMonthPayments = payments.filter((p) => {
    const d = new Date(p.transaction_date);
    return d >= monthStart && d <= monthEnd;
  });

  const cumulative_paid_this_month = thisMonthPayments.reduce(
    (sum, p) => sum + Number(p.credit),
    0
  );

  // -------------------------------------------------------------------------
  // 6. monthly_rent_amount — try rent_roll, fall back to case record
  // -------------------------------------------------------------------------
  let monthly_rent_amount: number | null = enrichedCase.monthly_rent_amount;

  if (monthly_rent_amount === null) {
    const { data: rentData } = await supabase
      .from('rent_roll')
      .select('monthly_rent')
      .eq('unit_id', enrichedCase.unit_id)
      .limit(1)
      .maybeSingle();

    if (rentData) {
      monthly_rent_amount = (rentData as RentRollRow).monthly_rent ?? null;
    }
  }

  return {
    ...enrichedCase,
    payment_profile: {
      typical_pay_day,
      pay_consistency,
      is_installment_payer,
      cumulative_paid_this_month,
      monthly_rent_amount,
    },
  };
}
