/**
 * Adapter between host activities / prepared drafts and the pure-core
 * content matcher (`src/duplicates/existing-match.ts`).
 */
import type {
  ActivityDetails,
  AssetResolutionInput,
  ImportMappingData,
} from '@wealthfolio/addon-sdk';

import { isAssetBackedActivityType, type ActivityDraft } from '../domain/activity-draft';
import {
  matchableFromDraft,
  normalizeSourceTicker,
  type ExistingActivityLike,
  type MatchableActivity,
} from '../duplicates/existing-match';
import { readOwnedMetadata } from './activity-metadata';
import { inferSourceTickerFromMapping } from './symbol-mappings';

/**
 * Map host activities to the matcher's minimal shape.
 *
 * Source ticker provenance is derived in three layers:
 * 1. owned metadata (`importerId === IMPORTER_ID` only);
 * 2. sibling propagation by shared `assetId` when exactly one source ticker
 *    is known for that asset (imported rows persist no metadata; a seeded row
 *    does);
 * 3. historical mapping aliases for asset symbol + exchange MIC (pre-existing
 *    assets that predate metadata/seed records).
 *
 * Voided activities are kept so they suppress re-import matching instead of
 * being resurrected; the pure matcher excludes them from extra-copy lists.
 */
export function toExistingActivities(
  activities: ActivityDetails[],
  mapping?: ImportMappingData,
): ExistingActivityLike[] {
  const base: ExistingActivityLike[] = activities.map((a) => {
    const meta = readOwnedMetadata(a);
    const metaTicker = meta?.sourceTicker;
    const sourceTicker =
      typeof metaTicker === 'string' && metaTicker.trim() !== '' ? metaTicker.trim() : undefined;
    const rawProvider = meta?.resolvedProviderId;
    const providerId =
      typeof rawProvider === 'string' && rawProvider.trim() !== '' ? rawProvider.trim() : undefined;
    return {
      id: a.id,
      activityType: a.activityType,
      date: a.date,
      quantity: a.quantity,
      unitPrice: a.unitPrice,
      amount: a.amount,
      currency: a.currency,
      assetSymbol: a.assetSymbol,
      assetId: a.assetId,
      assetName: a.assetName ?? null,
      exchangeMic: a.exchangeMic ?? null,
      ...(providerId ? { providerId } : {}),
      ...(sourceTicker ? { sourceTicker, sourceTickerSource: 'owned' as const } : {}),
      status: a.status ?? null,
    };
  });

  // Sibling propagation: asset-id groups with a single unambiguous owned
  // source ticker pass an inferred hint to metadata-less siblings.
  const tickersByAsset = new Map<string, Set<string>>();
  for (const e of base) {
    if (!e.sourceTicker || e.sourceTickerSource !== 'owned') continue;
    const assetId = (e.assetId ?? '').trim();
    if (!assetId) continue;
    const set = tickersByAsset.get(assetId) ?? new Set<string>();
    set.add(normalizeSourceTicker(e.sourceTicker));
    tickersByAsset.set(assetId, set);
  }
  for (const e of base) {
    if (e.sourceTicker) continue;
    const assetId = (e.assetId ?? '').trim();
    if (!assetId) continue;
    const tickers = tickersByAsset.get(assetId);
    if (tickers && tickers.size === 1) {
      const [only] = tickers;
      if (only) {
        e.sourceTicker = only;
        e.sourceTickerSource = 'inferred';
      }
    }
  }

  // Alias inference for pre-existing assets with no metadata/sibling hint.
  for (const e of base) {
    if (e.sourceTicker) continue;
    if (!isAssetBackedActivityType(e.activityType)) continue;
    const symbol = e.assetSymbol?.trim() ?? '';
    if (!symbol) continue;
    const inferred = inferSourceTickerFromMapping(mapping, symbol, e.exchangeMic, e.providerId);
    if (inferred) {
      e.sourceTicker = inferred;
      e.sourceTickerSource = 'inferred';
    }
  }

  return base;
}

/**
 * Map a draft to the matcher's shape. Asset-backed drafts carry their reviewed
 * canonical symbol (or source ticker) and source ticker; cash/credit drafts
 * carry no asset identity even when the source row had a ticker.
 */
export function toMatchable(
  draft: ActivityDraft,
  asset?: Pick<AssetResolutionInput, 'symbol'>,
): MatchableActivity {
  return matchableFromDraft(draft, asset?.symbol);
}
