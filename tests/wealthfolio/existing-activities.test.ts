import { describe, expect, it } from 'vitest';
import type { ActivityDetails, ImportMappingData } from '@wealthfolio/addon-sdk';

import { toExistingActivities } from '../../src/wealthfolio/existing-activities';
import { IMPORTER_ID } from '../../src/wealthfolio/types';
import { foreignSeededActivity, seededActivity } from './fake-host';

function activity(
  id: string,
  overrides: Partial<ActivityDetails> = {},
  metadata?: Record<string, unknown>,
): ActivityDetails {
  const base = seededActivity('acct-1', `fp-${id}`, {
    id,
    metadata,
    ...overrides,
  });
  return base;
}

function ownedMetadata(sourceTicker: string, extra: Record<string, unknown> = {}) {
  return {
    metadataVersion: 1,
    importerId: IMPORTER_ID,
    importerVersion: '0.6.1',
    sourceSchemaVersion: 'revolut-investment-csv:v1',
    sourceType: 'revolut-investment-csv',
    sourceFingerprint: 'fp',
    sourceRowNumber: 2,
    sourceTicker,
    ...extra,
  };
}

function mappingDoc(
  symbolMappings: Record<string, string>,
  fieldMappings: Record<string, string | string[]> = {},
): ImportMappingData {
  return {
    accountId: 'acct-1',
    fieldMappings,
    activityMappings: {},
    accountMappings: {},
    symbolMappings,
  };
}

describe('toExistingActivities sourceTicker provenance', () => {
  it('marks owned metadata as owned and sibling-inferred tickers as inferred', () => {
    const seed = activity(
      'seed',
      { assetId: 'asset-1', assetSymbol: 'SYNNEW' },
      ownedMetadata('SYNA'),
    );
    const sibling = activity('sibling', { assetId: 'asset-1', assetSymbol: 'SYNB' }, undefined);

    const out = toExistingActivities([seed, sibling]);

    expect(out[0]).toMatchObject({
      id: 'seed',
      sourceTicker: 'SYNA',
      sourceTickerSource: 'owned',
    });
    expect(out[1]).toMatchObject({
      id: 'sibling',
      sourceTicker: 'SYNA',
      sourceTickerSource: 'inferred',
    });
  });

  it('infers none for a metadata-less sibling when two owned source tickers share its asset', () => {
    const seedA = activity(
      'seed-a',
      { assetId: 'asset-1', assetSymbol: 'SYNA' },
      ownedMetadata('SYNA'),
    );
    const seedB = activity(
      'seed-b',
      { assetId: 'asset-1', assetSymbol: 'SYNB' },
      ownedMetadata('SYNB'),
    );
    const sibling = activity('sibling', { assetId: 'asset-1', assetSymbol: 'SYNB' }, undefined);

    const out = toExistingActivities([seedA, seedB, sibling]);
    expect(out[0]?.sourceTickerSource).toBe('owned');
    expect(out[1]?.sourceTickerSource).toBe('owned');
    expect(out[2]?.sourceTicker).toBeUndefined();
    expect(out[2]?.sourceTickerSource).toBeUndefined();
  });

  it('does not use foreign importer metadata as owned or as a sibling hint', () => {
    const foreign = foreignSeededActivity('acct-1', 'foreign-fp', 'degiro-importer');
    const withTicker: ActivityDetails = {
      ...foreign,
      id: 'foreign',
      assetId: 'asset-1',
      assetSymbol: 'SYNA',
      metadata: {
        metadataVersion: 1,
        importerId: 'degiro-importer',
        importerVersion: '1.1.0',
        sourceSchemaVersion: '1',
        sourceType: 'degiro-account-statement-csv',
        sourceFingerprint: 'foreign-fp',
        sourceRowNumber: 1,
        sourceTicker: 'SYNA',
      },
    };
    const sibling = activity('sibling', { assetId: 'asset-1', assetSymbol: 'SYNB' }, undefined);

    const out = toExistingActivities([withTicker, sibling]);
    expect(out[0]?.sourceTicker).toBeUndefined();
    expect(out[1]?.sourceTicker).toBeUndefined();
  });

  it('ignores a foreign sibling sourceTicker and propagates only an inferred hint', () => {
    const ownedSeed = activity(
      'owned-seed',
      { assetId: 'asset-1', assetSymbol: 'SYNA' },
      ownedMetadata('SYNA'),
    );
    const foreign = foreignSeededActivity('acct-1', 'foreign-fp', 'degiro-importer');
    const foreignWithTicker: ActivityDetails = {
      ...foreign,
      id: 'foreign-sibling',
      assetId: 'asset-1',
      assetSymbol: 'SYNB',
      metadata: {
        metadataVersion: 1,
        importerId: 'degiro-importer',
        importerVersion: '1.1.0',
        sourceSchemaVersion: '1',
        sourceType: 'degiro-account-statement-csv',
        sourceFingerprint: 'foreign-fp',
        sourceRowNumber: 1,
        sourceTicker: 'SYNB',
      },
    };

    const out = toExistingActivities([ownedSeed, foreignWithTicker]);
    expect(out[0]).toMatchObject({
      sourceTicker: 'SYNA',
      sourceTickerSource: 'owned',
    });
    expect(out[1]).toMatchObject({
      sourceTicker: 'SYNA',
      sourceTickerSource: 'inferred',
    });
  });

  it('marks alias-inferred tickers as inferred', () => {
    const oldIdentity = { symbol: 'SYNOLD', exchangeMic: 'XAMS', providerId: 'yahoo' };
    const doc = mappingDoc(
      { [`${IMPORTER_ID}::SYNA`]: JSON.stringify({ symbol: 'SYNNEW', exchangeMic: 'XNAS' }) },
      {
        [`${IMPORTER_ID}::mappingAliases`]: JSON.stringify({
          SYNA: [oldIdentity],
        }),
      },
    );
    const legacy = activity(
      'legacy',
      { assetId: 'asset-old', assetSymbol: 'SYNOLD', exchangeMic: 'XAMS' },
      undefined,
    );

    const out = toExistingActivities([legacy], doc);
    expect(out[0]).toMatchObject({
      sourceTicker: 'SYNA',
      sourceTickerSource: 'inferred',
    });
  });

  it('refuses alias inference when current mappings and historical aliases conflict', () => {
    const shared = { symbol: 'SYNOLD', exchangeMic: 'XAMS', providerId: 'yahoo' };
    const doc = mappingDoc(
      { [`${IMPORTER_ID}::SYNB`]: JSON.stringify(shared) },
      {
        [`${IMPORTER_ID}::mappingAliases`]: JSON.stringify({
          SYNA: [shared],
        }),
      },
    );
    const legacy = activity(
      'legacy',
      { assetId: 'asset-old', assetSymbol: 'SYNOLD', exchangeMic: 'XAMS' },
      undefined,
    );

    const out = toExistingActivities([legacy], doc);
    expect(out[0]?.sourceTicker).toBeUndefined();
  });

  it('uses providerId to disambiguate alias inference when metadata supplies it', () => {
    const doc = mappingDoc({
      [`${IMPORTER_ID}::SYNA`]: JSON.stringify({
        symbol: 'SYNOLD',
        exchangeMic: 'XAMS',
        providerId: 'provider-a',
      }),
      [`${IMPORTER_ID}::SYNB`]: JSON.stringify({
        symbol: 'SYNOLD',
        exchangeMic: 'XAMS',
        providerId: 'provider-b',
      }),
    });
    const forA = activity(
      'for-a',
      { assetId: 'asset-a', assetSymbol: 'SYNOLD', exchangeMic: 'XAMS' },
      ownedMetadataWithoutTicker('provider-a'),
    );
    const forB = activity(
      'for-b',
      { assetId: 'asset-b', assetSymbol: 'SYNOLD', exchangeMic: 'XAMS' },
      ownedMetadataWithoutTicker('provider-b'),
    );
    const unknown = activity(
      'unknown',
      { assetId: 'asset-c', assetSymbol: 'SYNOLD', exchangeMic: 'XAMS' },
      ownedMetadataWithoutTicker(),
    );

    const out = toExistingActivities([forA, forB, unknown], doc);
    expect(out[0]?.sourceTicker).toBe('SYNA');
    expect(out[1]?.sourceTicker).toBe('SYNB');
    expect(out[2]?.sourceTicker).toBeUndefined();
  });
});

function ownedMetadataWithoutTicker(resolvedProviderId?: string): Record<string, unknown> {
  return {
    metadataVersion: 1,
    importerId: IMPORTER_ID,
    importerVersion: '0.6.1',
    sourceSchemaVersion: 'revolut-investment-csv:v1',
    sourceType: 'revolut-investment-csv',
    sourceFingerprint: 'fp',
    sourceRowNumber: 2,
    ...(resolvedProviderId ? { resolvedProviderId } : {}),
  };
}
