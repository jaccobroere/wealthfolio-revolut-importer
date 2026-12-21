/**
 * Content-based matching of statement activities against the activities that
 * already exist on the destination account.
 *
 * Pure core: no React, no `Wealthfolio addon SDK`. The adapter maps host
 * activities to `ExistingActivityLike` before calling in.
 *
 * Why this exists: a Revolut export is usually re-imported as a full history
 * on top of an earlier import. Neither earlier safety net survives that:
 *
 * - the source-row fingerprint is only persisted in importer metadata, which
 *   the `activities.import` path used by current releases does not store; and
 * - Wealthfolio 3.6.1's import duplicate key hashes the asset reference,
 *   which is `SYMBOL@MIC` while an asset does not exist yet and its UUID once
 *   it does, so the same activity yields two different keys across imports.
 *
 * Matching therefore uses only what is stable across exports and asset
 * states: activity type, UTC day, currency, and the economic value
 * (quantity for BUY/SELL, amount otherwise). It is a multiset
 * match — two identical top-ups on one day in the file consume at most two
 * identical existing top-ups — so genuinely repeated bookkeeping rows survive.
 *
 * Asset identity is a tie-breaker, not part of the key: an existing activity
 * linked to the same symbol is preferred; one with no asset at all (left by
 * earlier add-on versions that imported before the security existed) is
 * accepted next. A linked activity on a different mapped symbol can still be
 * the same event when both sides prove they came from the same source ticker
 * (for example after the user changes a ticker's mapping from an old listing
 * to a new one). Conflicting source tickers never match, and cash/credit
 * activities never use this ticker-only cross-symbol match.
 *
 * Void policy: a voided activity still suppresses re-import (it is included in
 * matching and in the metadata fingerprint index), so re-importing a statement
 * does not resurrect a deliberately voided activity. Voided activities are
 * never listed as extra copies to delete, because they are already inactive.
 */

import { Decimal } from 'decimal.js';

import {
  isAssetBackedActivityType,
  type ActivityDraft,
  type ActivityType,
} from '../domain/activity-draft';

/** Where an existing activity's source ticker came from. */
export type SourceTickerSource = 'owned' | 'inferred';

/** Minimal view of an activity already stored on the account. */
export interface ExistingActivityLike {
  id: string;
  activityType: string;
  /** ISO timestamp (or anything `new Date()` accepts). */
  date: string | Date;
  quantity?: string | null;
  unitPrice?: string | null;
  amount?: string | null;
  currency: string;
  /** Linked asset symbol; empty or missing when the activity has no asset. */
  assetSymbol?: string | null;
  assetId?: string | null;
  assetName?: string | null;
  exchangeMic?: string | null;
  /** Optional market-data provider id, when known. */
  providerId?: string | null;
  /** Owned metadata source ticker, or a sibling/alias inference. */
  sourceTicker?: string | null;
  /**
   * Provenance of `sourceTicker`. Owned metadata (or legacy callers that omit
   * provenance) is authoritative and can conflict with a different statement
   * ticker; sibling/alias-inferred tickers are hints and must not block a
   * same-symbol or unlinked match.
   */
  sourceTickerSource?: SourceTickerSource | null;
  /** Host status, e.g. POSTED or VOID. */
  status?: string | null;
}

/** Minimal view of a statement activity to be matched. */
export interface MatchableActivity {
  activityType: ActivityType;
  date: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  currency: string;
  /** Reviewed canonical symbol for instrument activities; undefined for cash. */
  assetSymbol?: string;
  /** Source ticker for asset-backed activities only. */
  sourceTicker?: string;
}

/** How one statement activity relates to the account. */
export type ExistingMatch =
  | { kind: 'new' }
  /** Already on the account, linked to the same security (or both cash). */
  | { kind: 'existing'; existingId: string }
  /** Already on the account, but that copy has no security linked. */
  | { kind: 'existing-unlinked'; existingId: string };

export interface ExistingMatchReport {
  /** One entry per input activity, in input order. */
  matches: ExistingMatch[];
  /**
   * Account activities that share type, day, currency and value with an
   * activity in this statement, but are left over after every statement
   * activity has been matched — i.e. extra copies of the same event.
   */
  extraCopies: ExistingActivityLike[];
  counts: {
    new: number;
    existing: number;
    existingUnlinked: number;
    extraCopies: number;
  };
}

function dec(value: string | null | undefined): Decimal | undefined {
  if (value === null || value === undefined || value.trim() === '') return undefined;
  try {
    return new Decimal(value).abs();
  } catch {
    return undefined;
  }
}

function utcDay(date: string | Date): string | undefined {
  const d = date instanceof Date ? date : new Date(date);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

/**
 * The economic value compared for a given activity type.
 *
 * Trades compare quantity only: the stored unit price differs between
 * importer versions (rounded display price vs. cash-consistent price), so a
 * trade value can be a cent apart for the very same trade. Day, type,
 * currency and the security (as tie-breaker) keep trades apart. Every other
 * type compares its amount to the cent.
 */
function valuePart(
  activityType: string,
  quantity: string | null | undefined,
  unitPrice: string | null | undefined,
  amount: string | null | undefined,
): string | undefined {
  const qty = dec(quantity);
  const price = dec(unitPrice);
  const amt = dec(amount);
  if (activityType === 'BUY' || activityType === 'SELL') {
    if (!qty || qty.isZero()) return undefined;
    return `q=${qty.toString()}`;
  }
  const value = amt && !amt.isZero() ? amt : qty && price ? qty.times(price) : amt;
  if (!value) return undefined;
  return `v=${value.toDecimalPlaces(2).toFixed(2)}`;
}

/** Content key shared by a statement activity and its stored copy. */
export function contentKey(a: {
  activityType: string;
  date: string | Date;
  quantity?: string | null;
  unitPrice?: string | null;
  amount?: string | null;
  currency: string;
}): string | undefined {
  const day = utcDay(a.date);
  const value = valuePart(a.activityType, a.quantity, a.unitPrice, a.amount);
  if (!day || !value) return undefined;
  return [a.activityType.toUpperCase(), day, a.currency.trim().toUpperCase(), value].join('|');
}

function normSymbol(symbol: string | null | undefined): string {
  return (symbol ?? '').trim().toUpperCase();
}

/** Normalize a source ticker for comparison (trim + upper-case). */
export function normalizeSourceTicker(ticker: string | null | undefined): string {
  return (ticker ?? '').trim().toUpperCase();
}

function isAuthoritativeExistingSourceTicker(
  e: Pick<ExistingActivityLike, 'sourceTickerSource'>,
): boolean {
  // Legacy callers/tests that supply `sourceTicker` directly without
  // provenance are treated as authoritative owned metadata.
  return e.sourceTickerSource == null || e.sourceTickerSource === 'owned';
}

function hasConflictingSourceTickers(
  a: Pick<ExistingActivityLike | MatchableActivity, 'sourceTicker'>,
  e: Pick<ExistingActivityLike, 'sourceTicker' | 'sourceTickerSource'>,
): boolean {
  // A sibling/alias-inferred hint must never hard-block a same-symbol or
  // unlinked match; it can still enable a positive cross-symbol match when it
  // equals the statement's source ticker.
  if (!isAuthoritativeExistingSourceTicker(e)) return false;
  const left = normalizeSourceTicker(a.sourceTicker);
  const right = normalizeSourceTicker(e.sourceTicker);
  return left !== '' && right !== '' && left !== right;
}

/**
 * True when both sides prove the same source ticker across different mapped
 * symbols. Restricted to asset-backed activity types: cash/credit rows are
 * never ticker-matched.
 */
function sameSourceTickerAcrossSymbols(a: MatchableActivity, e: ExistingActivityLike): boolean {
  if (!isAssetBackedActivityType(a.activityType) || !isAssetBackedActivityType(e.activityType)) {
    return false;
  }
  const left = normalizeSourceTicker(a.sourceTicker);
  const right = normalizeSourceTicker(e.sourceTicker);
  return left !== '' && right !== '' && left === right;
}

function isVoid(e: ExistingActivityLike): boolean {
  return (e.status ?? '').trim().toUpperCase() === 'VOID';
}

/** True when a stored activity has no security linked. */
export function isUnlinked(e: ExistingActivityLike): boolean {
  return normSymbol(e.assetSymbol) === '' && (e.assetId ?? '').trim() === '';
}

/** True for an asset-backed activity stored without its security. */
export function isOrphanedAssetActivity(e: ExistingActivityLike): boolean {
  return isAssetBackedActivityType(e.activityType) && isUnlinked(e);
}

/**
 * Build the matcher shape from a draft. Ticker fields are populated only for
 * asset-backed activity types; a ticker on a cash/credit row (for example a
 * commission refund) is ignored so the row still matches Wealthfolio's cash
 * storage.
 */
export function matchableFromDraft(draft: ActivityDraft, assetSymbol?: string): MatchableActivity {
  const base: MatchableActivity = {
    activityType: draft.activityType as Exclude<ActivityDraft['activityType'], 'UNKNOWN'>,
    date: draft.date,
    quantity: draft.quantity ?? '',
    unitPrice: draft.unitPrice?.amount ?? '',
    amount: draft.totalAmount.amount,
    currency: draft.currency,
  };
  const ticker = normalizeSourceTicker(draft.ticker);
  if (!isAssetBackedActivityType(draft.activityType) || ticker === '') return base;
  const resolved = (assetSymbol ?? '').trim();
  return {
    ...base,
    assetSymbol: resolved !== '' ? resolved : ticker,
    sourceTicker: ticker,
  };
}

/**
 * Match statement activities against the account's existing activities.
 *
 * Deterministic: statement activities are matched in input order, and within
 * a content key existing activities are consumed in their given order.
 */
export function matchExistingActivities(
  activities: readonly MatchableActivity[],
  existing: readonly ExistingActivityLike[],
): ExistingMatchReport {
  const byKey = new Map<string, ExistingActivityLike[]>();
  for (const e of existing) {
    const key = contentKey(e);
    if (!key) continue;
    const list = byKey.get(key) ?? [];
    list.push(e);
    byKey.set(key, list);
  }

  const consumed = new Set<string>();
  const matches: ExistingMatch[] = activities.map(() => ({ kind: 'new' }));
  const keys = activities.map((a) => contentKey(a));

  // Pass 1: same security (or both cash). Pass 2: one side has no security.
  // Pass 3: asset-backed activities on different mapped symbols that prove the
  // same non-empty source ticker on both sides. Conflicting source tickers
  // never match in any pass.
  for (const pass of [1, 2, 3] as const) {
    activities.forEach((a, i) => {
      if (matches[i]!.kind !== 'new') return;
      const key = keys[i];
      if (!key) return;
      const wanted = normSymbol(a.assetSymbol);
      const candidate = byKey.get(key)?.find((e) => {
        if (consumed.has(e.id)) return false;
        if (hasConflictingSourceTickers(a, e)) return false;
        const have = isUnlinked(e) ? '' : normSymbol(e.assetSymbol);
        if (pass === 1) return have === wanted;
        if (pass === 2) return (have === '') !== (wanted === '');
        if (have === '' || wanted === '' || have === wanted) return false;
        return sameSourceTickerAcrossSymbols(a, e);
      });
      if (!candidate) return;
      consumed.add(candidate.id);
      matches[i] =
        wanted !== '' && pass !== 3 && isUnlinked(candidate)
          ? { kind: 'existing-unlinked', existingId: candidate.id }
          : { kind: 'existing', existingId: candidate.id };
    });
  }

  // Extra copies: unconsumed entries sharing a key with a matched activity
  // and compatible with its security. A same-value activity on a different
  // security is a different event, not a copy, unless both sides prove the
  // same source ticker across the mapping change. Voided rows are inactive and
  // never listed as extra copies.
  const matchedByKey = new Map<string, MatchableActivity[]>();
  matches.forEach((m, i) => {
    const key = keys[i];
    if (m.kind === 'new' || !key) return;
    const list = matchedByKey.get(key) ?? [];
    list.push(activities[i]!);
    matchedByKey.set(key, list);
  });
  const extraCopies: ExistingActivityLike[] = [];
  for (const [key, matched] of matchedByKey) {
    for (const e of byKey.get(key) ?? []) {
      if (consumed.has(e.id) || isVoid(e)) continue;
      const compatible = matched.some((a) => {
        if (hasConflictingSourceTickers(a, e)) return false;
        if (isUnlinked(e)) return true;
        if (normSymbol(e.assetSymbol) === normSymbol(a.assetSymbol)) return true;
        return sameSourceTickerAcrossSymbols(a, e);
      });
      if (compatible) extraCopies.push(e);
    }
  }

  return {
    matches,
    extraCopies,
    counts: {
      new: matches.filter((m) => m.kind === 'new').length,
      existing: matches.filter((m) => m.kind === 'existing').length,
      existingUnlinked: matches.filter((m) => m.kind === 'existing-unlinked').length,
      extraCopies: extraCopies.length,
    },
  };
}
