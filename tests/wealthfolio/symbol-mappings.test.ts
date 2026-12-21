/**
 * Symbol-mapping persistence and resolution tests.
 *
 * Proves:
 * - A saved mapping auto-applies ONLY when canonical identity matches.
 * - Ambiguous `searchTicker` (multiple results, none matching a saved
 *   identity) blocks.
 * - The first search result is NEVER auto-selected.
 * - New single-result mappings resolve and can be persisted.
 */
import { describe, expect, it } from 'vitest';

import type { ImportMappingData, SymbolSearchResult } from '@wealthfolio/addon-sdk';

import {
  countSavedMappings,
  inferSourceTickerFromAliases,
  inferSourceTickerFromMapping,
  MAX_MAPPING_ALIASES_PER_TICKER,
  readMappingAliases,
  readPreferredExchanges,
  withPreferredExchanges,
  withoutAllSavedMappings,
  identityToAsset,
  readSavedMappings,
  resolveSymbol,
  resultToIdentity,
  withSavedMapping,
  withoutSavedMapping,
} from '../../src/wealthfolio/symbol-mappings';
import { IMPORTER_ID } from '../../src/wealthfolio/types';

function fakeResult(opts: Partial<SymbolSearchResult>): SymbolSearchResult {
  return {
    exchange: 'NASDAQ',
    exchangeMic: 'XNAS',
    canonicalSymbol: 'AAPL',
    canonicalExchangeMic: 'XNAS',
    providerId: 'yahoo',
    providerSymbol: 'AAPL',
    currency: 'USD',
    assetKind: 'INVESTMENT',
    shortName: 'Apple',
    quoteType: 'EQUITY',
    symbol: 'AAPL',
    index: '0',
    score: 1,
    typeDisplay: 'Equity',
    longName: 'Apple Inc.',
    ...opts,
  };
}

function emptyMapping(accountId = 'acct-1'): ImportMappingData {
  return {
    accountId,
    fieldMappings: {},
    activityMappings: {},
    symbolMappings: {},
    accountMappings: {},
  };
}

describe('Revolut adapter: symbol mappings', () => {
  it('reads saved mappings namespaced by importer id', () => {
    const identity = {
      symbol: 'AAPL',
      exchangeMic: 'XNAS',
      providerId: 'yahoo',
      quoteCcy: 'USD',
      instrumentType: 'EQUITY',
      providerSymbol: 'AAPL',
      kind: 'INVESTMENT',
    };
    const mapping = withSavedMapping(emptyMapping(), 'AAPL', identity);
    const read = readSavedMappings(mapping);
    expect(read.get('AAPL')).toEqual(identity);
  });

  it('retains all persistence fields from the current market result', () => {
    expect(resultToIdentity(fakeResult({}))).toMatchObject({
      symbol: 'AAPL',
      exchangeMic: 'XNAS',
      providerId: 'yahoo',
      quoteCcy: 'USD',
      instrumentType: 'EQUITY',
      providerSymbol: 'AAPL',
      kind: 'INVESTMENT',
    });
  });

  it('ignores saved mappings from other importers', () => {
    const mapping: ImportMappingData = {
      ...emptyMapping(),
      symbolMappings: {
        'degiro-importer::AAPL': JSON.stringify({ symbol: 'AAPL', exchangeMic: 'XNAS' }),
        [`${IMPORTER_ID}::AAPL`]: JSON.stringify({
          symbol: 'AAPL',
          exchangeMic: 'XNAS',
          providerId: 'yahoo',
        }),
      },
    };
    const read = readSavedMappings(mapping);
    expect(read.get('AAPL')?.providerId).toBe('yahoo');
  });

  it('auto-applies a saved mapping only when canonical identity matches a search result', () => {
    const identity = { symbol: 'AAPL', exchangeMic: 'XNAS', providerId: 'yahoo' };
    const saved = new Map([['AAPL', identity]]);
    const results = [fakeResult({})];
    const outcome = resolveSymbol('AAPL', saved, results);
    expect(outcome.status).toBe('resolved');
    if (outcome.status === 'resolved') {
      expect(outcome.identity).toMatchObject(identity);
      expect(outcome.identity.quoteCcy).toBe('USD');
      expect(outcome.fromSaved).toBe(true);
    }
  });

  it('blocks when a saved mapping does not match any current search result', () => {
    const identity = { symbol: 'AAPL', exchangeMic: 'XNAS', providerId: 'yahoo' };
    const saved = new Map([['AAPL', identity]]);
    const results = [
      fakeResult({ canonicalSymbol: 'MSFT', exchangeMic: 'XNAS', providerId: 'yahoo' }),
    ];
    const outcome = resolveSymbol('AAPL', saved, results);
    expect(outcome.status).toBe('blocked');
  });

  it('ambiguous search (multiple results, no saved mapping) blocks', () => {
    const saved = new Map<string, { symbol: string; exchangeMic?: string; providerId?: string }>();
    const results = [
      fakeResult({ canonicalSymbol: 'AAPL' }),
      fakeResult({ canonicalSymbol: 'AAPL', exchangeMic: 'XLON' }),
    ];
    const outcome = resolveSymbol('AAPL', saved, results);
    expect(outcome.status).toBe('ambiguous');
  });

  it('never auto-selects the first result when multiple results are returned', () => {
    const saved = new Map<string, { symbol: string; exchangeMic?: string; providerId?: string }>();
    const results = [
      fakeResult({ canonicalSymbol: 'AAPL', exchangeMic: 'XNAS' }),
      fakeResult({ canonicalSymbol: 'AAPL', exchangeMic: 'XLON' }),
    ];
    const outcome = resolveSymbol('AAPL', saved, results);
    expect(outcome.status).not.toBe('resolved');
  });

  it('single unambiguous search result resolves when no saved mapping exists', () => {
    const saved = new Map<string, { symbol: string; exchangeMic?: string; providerId?: string }>();
    const results = [
      fakeResult({ canonicalSymbol: 'AAPL', exchangeMic: 'XNAS', providerId: 'yahoo' }),
    ];
    const outcome = resolveSymbol('AAPL', saved, results);
    expect(outcome.status).toBe('resolved');
    if (outcome.status === 'resolved') {
      expect(outcome.fromSaved).toBe(false);
      expect(outcome.identity.symbol).toBe('AAPL');
    }
  });

  it('no search results and no saved mapping yields no-results', () => {
    const saved = new Map<string, { symbol: string; exchangeMic?: string; providerId?: string }>();
    const outcome = resolveSymbol('AAPL', saved, []);
    expect(outcome.status).toBe('no-results');
  });

  it('identityToAsset produces an AssetResolutionInput', () => {
    const asset = identityToAsset({ symbol: 'AAPL', exchangeMic: 'XNAS', providerId: 'yahoo' });
    expect(asset.symbol).toBe('AAPL');
    expect(asset.exchangeMic).toBe('XNAS');
    expect(asset.providerId).toBe('yahoo');
  });

  it('resultToIdentity prefers canonicalSymbol over symbol', () => {
    const id = resultToIdentity(fakeResult({ symbol: 'AAPL.BA', canonicalSymbol: 'AAPL' }));
    expect(id.symbol).toBe('AAPL');
  });

  it('withSavedMapping does not mutate the input', () => {
    const original = emptyMapping();
    const updated = withSavedMapping(original, 'AAPL', { symbol: 'AAPL' });
    expect(original.symbolMappings).toEqual({});
    expect(updated.symbolMappings[`${IMPORTER_ID}::AAPL`]).toContain('AAPL');
  });

  it('removes only the selected Revolut mapping without mutating the host document', () => {
    const original: ImportMappingData = {
      ...emptyMapping(),
      symbolMappings: {
        [`${IMPORTER_ID}::AAPL`]: JSON.stringify({ symbol: 'OUTDATED' }),
        [`${IMPORTER_ID}::MSFT`]: JSON.stringify({ symbol: 'MSFT' }),
        'degiro-importer::AAPL': JSON.stringify({ symbol: 'AAPL' }),
      },
    };

    const updated = withoutSavedMapping(original, 'AAPL');

    expect(updated.symbolMappings[`${IMPORTER_ID}::AAPL`]).toBeUndefined();
    expect(updated.symbolMappings[`${IMPORTER_ID}::MSFT`]).toBeDefined();
    expect(updated.symbolMappings['degiro-importer::AAPL']).toBeDefined();
    expect(original.symbolMappings[`${IMPORTER_ID}::AAPL`]).toBeDefined();
  });
});

describe('account-level mapping maintenance', () => {
  const doc = {
    accountId: 'acct-1',
    fieldMappings: { other: 'x' },
    activityMappings: {},
    accountMappings: {},
    symbolMappings: {
      'revolut-importer::SYNA': JSON.stringify({ symbol: 'SYNA', exchangeMic: 'XAMS' }),
      'revolut-importer::SYNB': JSON.stringify({ symbol: 'SYNB', exchangeMic: 'XNAS' }),
      'degiro-importer::IE00SYN00001': JSON.stringify({ symbol: 'SYNC' }),
    },
  };

  it('forgets every mapping of this add-on and keeps other importers’', () => {
    expect(countSavedMappings(doc)).toBe(2);
    const cleared = withoutAllSavedMappings(doc);
    expect(countSavedMappings(cleared)).toBe(0);
    expect(Object.keys(cleared.symbolMappings)).toEqual(['degiro-importer::IE00SYN00001']);
    expect(cleared.fieldMappings).toEqual({ other: 'x' });
  });

  it('round-trips the preferred exchanges without touching other fields', () => {
    expect(readPreferredExchanges(doc)).toBeUndefined();
    const saved = withPreferredExchanges(doc, ['XETR', 'XAMS']);
    expect(readPreferredExchanges(saved)).toEqual(['XETR', 'XAMS']);
    expect(saved.fieldMappings.other).toBe('x');
  });
});

describe('mapping alias history', () => {
  const oldIdentity = { symbol: 'SYNOLD', exchangeMic: 'XAMS', providerId: 'yahoo' };
  const newIdentity = { symbol: 'SYNNEW', exchangeMic: 'XNAS', providerId: 'yahoo' };

  it('records the previous identity when a mapping changes and preserves everything else', () => {
    const start: ImportMappingData = {
      ...emptyMapping(),
      fieldMappings: { other: 'x', 'degiro-importer::preferences': 'keep' },
      symbolMappings: {
        'degiro-importer::SYNA': JSON.stringify({ symbol: 'FOREIGN' }),
      },
    };
    const first = withSavedMapping(start, 'SYNA', oldIdentity);
    const second = withSavedMapping(first, 'SYNA', newIdentity);

    expect(readSavedMappings(second).get('SYNA')).toEqual(newIdentity);
    expect(readMappingAliases(second).get('SYNA')).toEqual([oldIdentity]);
    expect(second.fieldMappings.other).toBe('x');
    expect(second.fieldMappings['degiro-importer::preferences']).toBe('keep');
    expect(second.symbolMappings['degiro-importer::SYNA']).toContain('FOREIGN');

    // Re-saving the same identity does not duplicate aliases.
    const third = withSavedMapping(second, 'SYNA', newIdentity);
    expect(readMappingAliases(third).get('SYNA')).toEqual([oldIdentity]);
  });

  it('records the removed identity when a mapping is removed', () => {
    const saved = withSavedMapping(emptyMapping(), 'SYNA', oldIdentity);
    const removed = withoutSavedMapping(saved, 'SYNA');
    expect(readSavedMappings(removed).has('SYNA')).toBe(false);
    expect(readMappingAliases(removed).get('SYNA')).toEqual([oldIdentity]);
  });

  it('bounds aliases per ticker while keeping the most recent identities', () => {
    let mapping: ImportMappingData = emptyMapping();
    mapping = withSavedMapping(mapping, 'SYNA', { symbol: 'V0', exchangeMic: 'XAMS' });
    for (let i = 1; i <= MAX_MAPPING_ALIASES_PER_TICKER + 2; i++) {
      mapping = withSavedMapping(mapping, 'SYNA', { symbol: `V${i}`, exchangeMic: 'XAMS' });
    }
    const aliases = readMappingAliases(mapping).get('SYNA') ?? [];
    expect(aliases).toHaveLength(MAX_MAPPING_ALIASES_PER_TICKER);
    expect(aliases.map((a) => a.symbol)).toEqual(['V2', 'V3', 'V4', 'V5', 'V6']);
  });

  it('forget-all clears aliases but preserves other importers and preferred exchanges', () => {
    let mapping = withPreferredExchanges(emptyMapping(), ['XETR']);
    mapping = withSavedMapping(mapping, 'SYNA', oldIdentity);
    mapping = withSavedMapping(mapping, 'SYNA', newIdentity);
    mapping = {
      ...mapping,
      fieldMappings: { ...mapping.fieldMappings, other: 'keep' },
      symbolMappings: {
        ...mapping.symbolMappings,
        'degiro-importer::SYNA': JSON.stringify({ symbol: 'FOREIGN' }),
      },
    };
    const cleared = withoutAllSavedMappings(mapping);
    expect(countSavedMappings(cleared)).toBe(0);
    expect(readMappingAliases(cleared).size).toBe(0);
    expect(readPreferredExchanges(cleared)).toEqual(['XETR']);
    expect(cleared.fieldMappings.other).toBe('keep');
    expect(cleared.symbolMappings['degiro-importer::SYNA']).toBeDefined();
  });

  it('infers a sole source ticker from an unambiguous symbol + MIC alias', () => {
    let mapping = withSavedMapping(emptyMapping(), 'SYNA', oldIdentity);
    mapping = withSavedMapping(mapping, 'SYNA', newIdentity);

    expect(inferSourceTickerFromMapping(mapping, 'synold', 'xams')).toBe('SYNA');
    expect(inferSourceTickerFromMapping(mapping, 'SYNOLD', 'XNAS')).toBeUndefined();
    expect(inferSourceTickerFromMapping(mapping, 'UNRELATED', 'XAMS')).toBeUndefined();
  });

  it('does not infer when multiple source tickers share the same alias identity', () => {
    const aliases = new Map([
      ['SYNA', [oldIdentity]],
      ['SYNB', [oldIdentity]],
    ]);
    expect(inferSourceTickerFromAliases(aliases, 'SYNOLD', 'XAMS')).toBeUndefined();
  });

  it('includes current saved mappings in alias ambiguity detection', () => {
    const mapping: ImportMappingData = {
      ...emptyMapping(),
      symbolMappings: {
        [`${IMPORTER_ID}::SYNB`]: JSON.stringify({
          symbol: 'SYNOLD',
          exchangeMic: 'XAMS',
          providerId: 'yahoo',
        }),
      },
      fieldMappings: {
        [`${IMPORTER_ID}::mappingAliases`]: JSON.stringify({ SYNA: [oldIdentity] }),
      },
    };
    expect(inferSourceTickerFromMapping(mapping, 'SYNOLD', 'XAMS')).toBeUndefined();
  });

  it('matches providerId when present for alias inference', () => {
    const aliases = new Map([
      ['SYNA', [{ symbol: 'SYNOLD', exchangeMic: 'XAMS', providerId: 'provider-a' }]],
      ['SYNB', [{ symbol: 'SYNOLD', exchangeMic: 'XAMS', providerId: 'provider-b' }]],
    ]);
    expect(inferSourceTickerFromAliases(aliases, 'SYNOLD', 'XAMS', 'provider-a')).toBe('SYNA');
    expect(inferSourceTickerFromAliases(aliases, 'SYNOLD', 'XAMS', 'provider-b')).toBe('SYNB');
    expect(inferSourceTickerFromAliases(aliases, 'SYNOLD', 'XAMS', 'provider-c')).toBeUndefined();
    expect(inferSourceTickerFromAliases(aliases, 'SYNOLD', 'XAMS')).toBeUndefined();
  });

  it('ignores malformed alias metadata fields without throwing', () => {
    const mapping: ImportMappingData = {
      ...emptyMapping(),
      fieldMappings: {
        [`${IMPORTER_ID}::mappingAliases`]: JSON.stringify({
          SYNA: [
            { symbol: 'SYNBAD', exchangeMic: 123 },
            { symbol: 'SYNOK', exchangeMic: 'XAMS' },
            { symbol: 42 },
            { symbol: 'SYNBAD2', providerId: { bad: true } },
          ],
        }),
      },
    };
    const aliases = readMappingAliases(mapping);
    expect(aliases.get('SYNA')).toEqual([{ symbol: 'SYNOK', exchangeMic: 'XAMS' }]);
    expect(inferSourceTickerFromMapping(mapping, 'SYNOK', 'XAMS')).toBe('SYNA');
    expect(inferSourceTickerFromMapping(mapping, 'SYNBAD', 'XAMS')).toBeUndefined();
  });

  it('normalizes mapping source keys and migrates legacy casing on write/delete', () => {
    const legacy: ImportMappingData = {
      ...emptyMapping(),
      fieldMappings: { other: 'x' },
      symbolMappings: {
        [`${IMPORTER_ID}::iwda`]: JSON.stringify(oldIdentity),
        [`${IMPORTER_ID}::MSFT`]: JSON.stringify({ symbol: 'MSFT', exchangeMic: 'XNAS' }),
        'degiro-importer::iwda': JSON.stringify({ symbol: 'FOREIGN' }),
      },
    };
    const read = readSavedMappings(legacy);
    expect([...read.keys()].sort()).toEqual(['IWDA', 'MSFT']);
    expect(read.get('IWDA')).toEqual(oldIdentity);

    const updated = withSavedMapping(legacy, '  iwda ', newIdentity);
    expect(updated.symbolMappings[`${IMPORTER_ID}::IWDA`]).toContain('SYNNEW');
    expect(updated.symbolMappings[`${IMPORTER_ID}::iwda`]).toBeUndefined();
    expect(updated.symbolMappings[`${IMPORTER_ID}::MSFT`]).toContain('MSFT');
    expect(updated.symbolMappings['degiro-importer::iwda']).toContain('FOREIGN');
    expect(updated.fieldMappings.other).toBe('x');
    expect(readMappingAliases(updated).get('IWDA')).toEqual([oldIdentity]);

    const withDuplicateCasing: ImportMappingData = {
      ...emptyMapping(),
      symbolMappings: {
        [`${IMPORTER_ID}::IWDA`]: JSON.stringify(newIdentity),
        [`${IMPORTER_ID}::iwda`]: JSON.stringify(oldIdentity),
        [`${IMPORTER_ID}::MSFT`]: JSON.stringify({ symbol: 'MSFT' }),
      },
    };
    expect(countSavedMappings(withDuplicateCasing)).toBe(2);
    expect(readSavedMappings(withDuplicateCasing).size).toBe(2);
    expect(readSavedMappings(withDuplicateCasing).get('IWDA')).toEqual(newIdentity);

    const removed = withoutSavedMapping(withDuplicateCasing, 'Iwda');
    expect(removed.symbolMappings[`${IMPORTER_ID}::IWDA`]).toBeUndefined();
    expect(removed.symbolMappings[`${IMPORTER_ID}::iwda`]).toBeUndefined();
    expect(removed.symbolMappings[`${IMPORTER_ID}::MSFT`]).toBeDefined();
    expect(
      readMappingAliases(removed)
        .get('IWDA')
        ?.map((a) => a.symbol),
    ).toContain('SYNNEW');
  });
});
