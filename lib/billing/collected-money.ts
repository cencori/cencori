import type { BachsCharge } from '@/lib/bachsClient';

export type CollectedMoney = { amount: string; currency: 'USD' | 'NGN' };

/**
 * What a charge brought in, in a currency Cencori sells in. Bachs lets people pay in their own
 * money (cedis by mobile money, pounds by card), charges them its converted amount plus its fee,
 * and settles the price itself: a $2 plan paid as GHS 25.71 settles as USD 2.00. Null when it is
 * neither in dollars or naira nor settled in one of them.
 */
export function collectedMoney(
  charge: Pick<BachsCharge, 'amount' | 'currency' | 'settlement_amount' | 'settlement_currency'> | null | undefined,
): CollectedMoney | null {
  const sold = (currency: unknown) => {
    const code = String(currency ?? '').toUpperCase();
    return code === 'USD' || code === 'NGN' ? code : null;
  };
  const paid = sold(charge?.currency);
  if (charge && paid) return { amount: String(charge.amount ?? ''), currency: paid };
  const settled = sold(charge?.settlement_currency);
  if (charge && settled && charge.settlement_amount) return { amount: String(charge.settlement_amount), currency: settled };
  return null;
}
