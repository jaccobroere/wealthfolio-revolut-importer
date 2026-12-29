import { Decimal } from 'decimal.js';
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
 * Activity types that add cash to the account. Revolut writes a minus sign on
 * cash leaving the account, so a negative total contradicts these types. For
 * the others (`BUY`, `WITHDRAWAL`) a minus sign agrees with the direction.
 */
export const CASH_INFLOW_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  'SELL',
  'DEPOSIT',
  'DIVIDEND',
  'CREDIT',
]);
