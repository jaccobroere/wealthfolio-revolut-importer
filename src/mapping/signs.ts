import { Decimal } from 'decimal.js';
import type { ActivityType } from '../domain/activity-draft';
import type { MoneyValue, SignedMoney } from '../domain/money-value';

/**
 * Normalize a raw signed numeric string into an absolute-positive canonical
 * {@link MoneyValue} plus a {@link SignedMoney} that retains the source sign.
 * Used when the money value is already split from its currency prefix.
 *
 * Throws on malformed numeric input — callers validate the shape first.
 */
export function normalizeSignedAmount(
  currency: string,
  rawNumeric: string,
): { value: MoneyValue; signed: SignedMoney } {
  const decimal = new Decimal(rawNumeric);
  const isNegative = decimal.isNegative();
  return {
    value: { currency, amount: decimal.abs().toString() },
    signed: { currency, amount: decimal.toString(), isNegative },
  };
}

/**
 * Revolut writes a minus sign on cash leaving the account. What a negative
 * total means depends on the activity type:
 *
 * - `charge`  — income taken back (dividend, refund, reward). Wealthfolio stores
 *               amounts as absolute values, so it is booked as a `FEE`.
 * - `unclear` — a sale or top-up that removes cash; the reviewer decides.
 * - `agrees`  — a purchase or withdrawal, which removes cash anyway.
 */
export type NegativeTotalMeaning = 'charge' | 'unclear' | 'agrees';

export function negativeTotalMeaning(activityType: ActivityType): NegativeTotalMeaning {
  switch (activityType) {
    case 'DIVIDEND':
    case 'CREDIT':
      return 'charge';
    case 'SELL':
    case 'DEPOSIT':
      return 'unclear';
    default:
      return 'agrees';
  }
}
