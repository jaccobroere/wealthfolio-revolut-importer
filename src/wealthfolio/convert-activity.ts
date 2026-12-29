/**
 * Conversion boundary: pure-core `ActivityDraft` → Wealthfolio 3.6.1
 * `ActivityImport` and `ActivityCreate`.
 *
 * This is the ONLY module in the adapter layer that imports the
 * `@wealthfolio/addon-sdk` activity *types* at runtime. Decimal strings are
 * preserved through this boundary (3.6.1 accepts strings for quantity,
 * unitPrice, amount, fee, tax, and fxRate).
 */
import type {
  ActivityCreate,
  ActivityImport,
  ActivitySubtype,
  ActivityType,
  AssetResolutionInput,
} from '@wealthfolio/addon-sdk';

import { isAssetBackedActivityType, type ActivityDraft } from '../domain/activity-draft';
import { occurrenceComment } from '../duplicates/repeat-occurrence';
import { effectiveUnitPrice } from '../mapping/effective-price';
import type { ActivityMetadataV1, PreparedDraft } from './types';
import { IMPORTER_ID, IMPORTER_VERSION, SOURCE_SCHEMA_VERSION, SOURCE_TYPE } from './types';

// Re-export the constants so callers don't need a second import.
export { IMPORTER_ID, IMPORTER_VERSION, SOURCE_SCHEMA_VERSION, SOURCE_TYPE };

/**
 * Map a pure-core `ActivityType` (Revolut subset) to the SDK `ActivityType`.
 *
 * Revolut emits BUY, SELL, DIVIDEND, DEPOSIT, WITHDRAWAL, CREDIT, FEE, UNKNOWN.
 * `UNKNOWN` is blocked before conversion (never sent to the host), so this
 * function only receives the valid SDK-compatible subset.
 */
export function toSdkActivityType(type: ActivityDraft['activityType']): ActivityType {
  return type as ActivityType;
}

/** Map a pure-core `ActivitySubtype` to the SDK `ActivitySubtype`. */
export function toSdkSubtype(subtype: ActivityDraft['subtype']): ActivitySubtype | undefined {
  return subtype as ActivitySubtype | undefined;
}

/**
 * Build the non-sensitive metadata object for one activity.
 *
 * Only provenance fields are included; never raw rows, balances, filenames,
 * or paths.
 */
export function buildMetadata(
  draft: ActivityDraft,
  fingerprint: string,
  sourceRowNumber: number,
  resolved?: AssetResolutionInput,
): ActivityMetadataV1 {
  return {
    metadataVersion: 1,
    importerId: IMPORTER_ID,
    importerVersion: IMPORTER_VERSION,
    sourceSchemaVersion: SOURCE_SCHEMA_VERSION,
    sourceType: SOURCE_TYPE,
    sourceFingerprint: fingerprint,
    sourceRowNumber,
    ...(isAssetBackedActivityType(draft.activityType) && draft.ticker.trim() !== ''
      ? { sourceTicker: draft.ticker.trim() }
      : {}),
    resolvedSymbol: resolved?.symbol,
    resolvedMic: resolved?.exchangeMic,
    resolvedProviderId: resolved?.providerId,
  };
}

/**
 * Whether a draft is a cash movement (no instrument asset). Only asset-backed
 * activity types (BUY/SELL/DIVIDEND) carry an instrument; cash and credit rows
 * are always cash, even when the source row has a ticker (e.g. a commission
 * refund on a position).
 */
function isCashActivity(draft: ActivityDraft): boolean {
  return !isAssetBackedActivityType(draft.activityType);
}

/**
 * Convert a prepared draft to an `ActivityImport` row for the read-only
 * `checkImport` gate.
 *
 * `isValid` and `isDraft` are required on every `ActivityImport`. We set
 * `isDraft: true` so the host keeps the row in review until the user confirms
 * the import. Decimal strings are passed through unchanged. `UNKNOWN`
 * activity types are never converted (blocked upstream).
 */
export function toActivityImport(prepared: PreparedDraft, accountId: string): ActivityImport {
  const { draft, asset } = prepared;
  const isCash = isCashActivity(draft);
  return {
    accountId,
    activityType: toSdkActivityType(draft.activityType),
    subtype: toSdkSubtype(draft.subtype),
    date: draft.date,
    // Wealthfolio 3.6.1's HTTP ActivityImport DTO requires `symbol` even
    // for cash movements; its import checker accepts the empty cash symbol.
    // The selected canonical symbol, not the broker's source label, is what
    // Wealthfolio uses to resolve the reviewed asset during checkImport.
    symbol: isCash ? '' : (asset?.symbol ?? draft.ticker),
    quantity: draft.quantity || undefined,
    // Cash-consistent price (Total Amount ÷ Quantity) for trades; see
    // `effective-price.ts`. The displayed price stays on the draft.
    unitPrice: effectiveUnitPrice(draft),
    amount: draft.totalAmount.amount || undefined,
    currency: draft.currency,
    // Revolut's `FX Rate` is deliberately not forwarded. Verified against a
    // 3.6.1 host: Wealthfolio reads an activity's fxRate in the opposite
    // direction and books the trade's cash in the account currency at that
    // rate, so USD cash and EUR cash both drift. Without it the host keeps
    // cash in the activity currency and converts with its own FX data.
    // The source rate stays on the draft for review and reconciliation.
    // Only repeats of an identical same-day activity carry a comment, so
    // Wealthfolio's day-level duplicate key keeps each of them.
    comment: occurrenceComment(prepared.occurrence ?? 1),
    // Asset resolution hints, when a confirmed mapping exists.
    exchangeMic: asset?.exchangeMic,
    quoteCcy: asset?.quoteCcy,
    instrumentType: asset?.instrumentType,
    quoteMode: asset?.quoteMode,
    providerId: asset?.providerId,
    providerSymbol: asset?.providerSymbol,
    isValid: draft.activityType !== 'UNKNOWN',
    isDraft: true,
  } satisfies ActivityImport;
}

/**
 * Convert an accepted `checkImport` row to an `ActivityCreate` for
 * `saveMany({ creates })`.
 *
 * `checkImport` is not merely a gate in Wealthfolio 3.6.1: it resolves the
 * quote currency, instrument type, quote mode, and (when already known) asset
 * id required by the persistence-only `saveMany` path. Rebuilding the asset
 * from the original CSV draft loses those fields and causes the host to reject
 * new market-priced assets. The checked row is therefore the source of truth
 * for both the activity values and its asset resolution.
 */
export function toActivityCreate(
  prepared: PreparedDraft,
  checked: ActivityImport,
  accountId: string,
  temporaryId: string,
): ActivityCreate {
  const { draft, fingerprint, sourceRowNumber, asset } = prepared;
  const symbol = checked.symbol?.trim() ?? '';
  const isCash = symbol.length === 0;
  const resolvedAsset: AssetResolutionInput | undefined = isCash
    ? undefined
    : {
        id: checked.assetId,
        symbol,
        exchangeMic: checked.exchangeMic,
        name: checked.symbolName,
        quoteMode:
          checked.quoteMode === 'MANUAL' || checked.quoteMode === 'MARKET'
            ? checked.quoteMode
            : undefined,
        quoteCcy: checked.quoteCcy,
        instrumentType: checked.instrumentType,
        providerId: checked.providerId,
        providerSymbol: checked.providerSymbol,
      };
  const meta = buildMetadata(draft, fingerprint, sourceRowNumber, resolvedAsset ?? asset);
  return {
    // saveMany uses this only as a temporary correlation id. Wealthfolio
    // returns it in a row-level error/mapping; it never becomes the activity id.
    id: temporaryId,
    accountId,
    activityType: checked.activityType,
    subtype: checked.subtype,
    activityDate: checked.date ?? draft.date,
    asset: resolvedAsset,
    quantity: checked.quantity ?? undefined,
    unitPrice: checked.unitPrice ?? undefined,
    amount: checked.amount ?? undefined,
    currency: checked.currency ?? draft.currency,
    fee: checked.fee ?? undefined,
    tax: checked.tax ?? undefined,
    comment: checked.comment ?? undefined,
    fxRate: checked.fxRate ?? undefined,
    // The released 3.6.1 server's NewActivity DTO receives metadata as a JSON
    // string, then persists it as structured activity metadata.
    metadata: JSON.stringify(meta),
  } satisfies ActivityCreate;
}
