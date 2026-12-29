import type { Currency, MoneyValue } from './money-value';

/**
 * Normalized Wealthfolio-aligned activity types produced by Revolut mapping.
 * These are the subset of the Wealthfolio `ActivityType` union that Revolut
 * can emit; `UNKNOWN` is reserved for blocked, unmapped source types.
 */
export type ActivityType =
  'BUY' | 'SELL' | 'DIVIDEND' | 'DEPOSIT' | 'WITHDRAWAL' | 'CREDIT' | 'FEE' | 'UNKNOWN';

/** Wealthfolio activity subtypes Revolut mapping can emit. */
export type ActivitySubtype = 'FEE_REFUND' | 'BONUS';

/**
 * Activity types whose Wealthfolio representation carries a security asset.
 * Every other type (cash movements, credits and charges) is stored by Wealthfolio as a
 * cash activity with no security, even when the source row carries a ticker
 * (for example a `COMMISSION REFUND` on a position).
 */
export const ASSET_BACKED_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  'BUY',
  'SELL',
  'DIVIDEND',
]);

/** True when this activity type is backed by a security/instrument asset. */
export function isAssetBackedActivityType(type: string): boolean {
  return ASSET_BACKED_ACTIVITY_TYPES.has(type.trim().toUpperCase());
}

/**
 * A normalized, decimal-safe draft derived from exactly one Revolut source
 * row. This is the pure-core representation; the Wealthfolio adapter
 * converts drafts into the published `ActivityImport` / `ActivityCreate`
 * contracts.
 *
 * Invariants:
 * - `date` preserves the full ISO timestamp from the source.
 * - `totalAmount` is authoritative for cash reconciliation and for the
 *   eventual Wealthfolio `amount`.
 * - `unitPrice` / `quantity` are present for trades (`BUY`/`SELL`) only and
 *   are always strictly positive canonical decimal strings.
 * - All monetary fields are absolute-positive; the source sign is retained on
 *   `rawSignedAmount` for review.
 * - `FEE` is a charge derived from a negative dividend, refund or reward; no
 *   source type maps to it directly.
 * - `fxRate` is the raw numeric string from the source (no normalization).
 */
export interface ActivityDraft {
  readonly schemaVersion: string;
  readonly date: string;
  readonly sourceType: string;
  readonly activityType: ActivityType;
  readonly subtype?: ActivitySubtype;
  readonly ticker: string;
  readonly quantity?: string;
  readonly unitPrice?: MoneyValue;
  readonly totalAmount: MoneyValue;
  readonly currency: Currency;
  readonly fxRate: string;
  readonly rawSignedAmount: string;
}
