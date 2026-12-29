/**
 * Idempotent import flow tests for the Revolut adapter.
 *
 * Proves with a fake/in-memory HostAPI:
 * 1. Reviewed rows are committed through `activities.import`; `saveMany` only
 *    seeds one row per security Wealthfolio does not know yet.
 * 2. Rows already on the account are matched on content before writing;
 *    host-reported duplicates are still honored.
 * 3. Rejected/incomplete imports never mark fingerprints as imported.
 * 4. Legacy add-on metadata remains scoped to its owning importer.
 * 6. `UNKNOWN` activity types are blocked (never sent to the host).
 * 7. Large imports are chunked (default 100/chunk) so a host payload-size
 *    cap or a single bad row no longer takes down a 200+ row batch.
 * 8. Per-row host-side validation failures are reported as per-row
 *    failures, not as a fatal; only a complete host outage is fatal.
 */
import { describe, expect, it } from 'vitest';
import type { ActivityImport } from '@wealthfolio/addon-sdk';

import type { ActivityDraft } from '../../src/domain/activity-draft';
import { runImport } from '../../src/wealthfolio/import';
import { buildDuplicateIndex } from '../../src/wealthfolio/duplicate-index';
import { withSavedMapping } from '../../src/wealthfolio/symbol-mappings';
import { createFakeHost, foreignSeededActivity, seededActivity } from './fake-host';

/** A security that already exists in Wealthfolio. */
const AAPL = { id: 'asset-aapl', symbol: 'AAPL', name: 'Apple Inc.' };

/** `SYM0..SYMn-1` securities that already exist in Wealthfolio. */
function symAssets(n: number) {
  return Array.from({ length: n }, (_, i) => ({ id: `asset-sym-${i}`, symbol: `SYM${i}` }));
}

/** A minimal valid BUY draft. */
function buyDraft(opts: Partial<ActivityDraft> = {}): ActivityDraft {
  return {
    schemaVersion: 'revolut-investment-csv:v1',
    date: '2024-01-15T10:00:00Z',
    sourceType: 'BUY - MARKET',
    activityType: 'BUY',
    ticker: 'AAPL',
    quantity: '10',
    unitPrice: { currency: 'USD', amount: '150' },
    totalAmount: { currency: 'USD', amount: '1500' },
    currency: 'USD',
    fxRate: '1',
    rawSignedAmount: '-1500',
    ...opts,
  };
}

/** A minimal valid DIVIDEND draft. */
function dividendDraft(opts: Partial<ActivityDraft> = {}): ActivityDraft {
  return {
    schemaVersion: 'revolut-investment-csv:v1',
    date: '2024-02-15T10:00:00Z',
    sourceType: 'DIVIDEND',
    activityType: 'DIVIDEND',
    ticker: 'AAPL',
    quantity: '10',
    totalAmount: { currency: 'USD', amount: '50' },
    currency: 'USD',
    fxRate: '1',
    rawSignedAmount: '50',
    ...opts,
  };
}

/** A minimal valid DEPOSIT (cash) draft. */
function depositDraft(opts: Partial<ActivityDraft> = {}): ActivityDraft {
  return {
    schemaVersion: 'revolut-investment-csv:v1',
    date: '2024-03-01T10:00:00Z',
    sourceType: 'CASH TOP-UP',
    activityType: 'DEPOSIT',
    ticker: '',
    totalAmount: { currency: 'EUR', amount: '500' },
    currency: 'EUR',
    fxRate: '1',
    rawSignedAmount: '500',
    ...opts,
  };
}

/** A blocked UNKNOWN draft. */
function unknownDraft(opts: Partial<ActivityDraft> = {}): ActivityDraft {
  return {
    schemaVersion: 'revolut-investment-csv:v1',
    date: '2024-04-01T10:00:00Z',
    sourceType: 'SOME UNKNOWN TYPE',
    activityType: 'UNKNOWN',
    ticker: 'XYZ',
    totalAmount: { currency: 'EUR', amount: '10' },
    currency: 'EUR',
    fxRate: '1',
    rawSignedAmount: '10',
    ...opts,
  };
}

describe('Revolut adapter: idempotent import flow', () => {
  it('creates all rows on first import and marks their fingerprints imported', async () => {
    const host = createFakeHost({ assets: [AAPL] });
    const drafts = [buyDraft(), dividendDraft()];
    const fps = ['fp-buy-1', 'fp-div-1'];
    const rows = [2, 3];

    const result = await runImport(host.api, 'acct-1', drafts, fps, rows);

    expect(result.attempted).toBe(2);
    expect(result.created).toBe(2);
    expect(result.importedFingerprints).toHaveLength(2);
    expect(result.failedFingerprints).toHaveLength(0);
    expect(result.skippedDuplicates).toBe(0);
    expect(result.fatal).toBeUndefined();
    expect(host.saveManyCalls).toHaveLength(0);
    expect(host.importCalls).toHaveLength(1);
    expect(host.importCalls[0]).toHaveLength(2);
    expect(host.importCalls[0]?.every((activity) => activity.isDraft === false)).toBe(true);
  });

  it('identical second import is recognised as already in the account', async () => {
    const host = createFakeHost({ assets: [AAPL] });
    const drafts = [buyDraft(), dividendDraft()];
    const fps = ['fp-buy-1', 'fp-div-1'];
    const rows = [2, 3];

    await runImport(host.api, 'acct-1', drafts, fps, rows);
    expect(host.importCalls).toHaveLength(1);

    // Every row is matched to the stored copy before anything is submitted.
    const result2 = await runImport(host.api, 'acct-1', drafts, fps, rows);

    expect(result2.attempted).toBe(0);
    expect(result2.created).toBe(0);
    expect(result2.importedFingerprints).toHaveLength(0);
    expect(result2.skippedDuplicates).toBe(2);
    expect(result2.alreadyInAccount).toBe(2);
    expect(host.importCalls).toHaveLength(1);
    expect(host.storedActivities).toHaveLength(2);
  });

  it('still honors host-reported duplicates for rows it could not match', async () => {
    const host = createFakeHost({ assets: [AAPL] });
    await runImport(host.api, 'acct-1', [buyDraft()], ['fp-buy-1'], [2]);
    // Hide the stored copy from the content matcher; the host still has it.
    const stored = [...host.storedActivities];
    host.storedActivities.length = 0;

    const result = await runImport(host.api, 'acct-1', [buyDraft()], ['fp-buy-1'], [2]);

    expect(result.attempted).toBe(1);
    expect(result.created).toBe(0);
    expect(result.skippedDuplicates).toBe(1);
    host.storedActivities.push(...stored);
  });

  it('overlapping import creates only new rows', async () => {
    const host = createFakeHost({ assets: [AAPL] });
    const firstDrafts = [buyDraft(), dividendDraft()];
    const firstFps = ['fp-buy-1', 'fp-div-1'];
    const firstRows = [2, 3];
    await runImport(host.api, 'acct-1', firstDrafts, firstFps, firstRows);
    expect(host.importCalls).toHaveLength(1);

    // Overlapping import: same BUY + a new DEPOSIT.
    const overlap = [buyDraft(), depositDraft()];
    const overlapFps = ['fp-buy-1', 'fp-dep-1'];
    const overlapRows = [2, 4];
    const result2 = await runImport(host.api, 'acct-1', overlap, overlapFps, overlapRows);

    expect(result2.attempted).toBe(1);
    expect(result2.created).toBe(1);
    expect(result2.skippedDuplicates).toBe(1);
    expect(result2.alreadyInAccount).toBe(1);
    expect(result2.importedFingerprints).toHaveLength(1);
    expect(host.importCalls).toHaveLength(2);
    expect(host.importCalls[1]).toHaveLength(1);
  });

  it('failed import never marks failed fingerprints as imported', async () => {
    const host = createFakeHost({ assets: [AAPL], importError: new Error('host down') });
    const drafts = [buyDraft(), dividendDraft()];
    const fps = ['fp-buy-1', 'fp-div-1'];
    const rows = [2, 3];

    const result = await runImport(host.api, 'acct-1', drafts, fps, rows);

    expect(result.attempted).toBe(2);
    expect(result.created).toBe(0);
    expect(result.importedFingerprints).toHaveLength(0);
    expect(result.failedFingerprints).toHaveLength(2);
    expect(result.fatal).toBe(
      'Wealthfolio could not complete this import batch. Re-check the destination account and security mappings, then retry.',
    );
    expect(host.storedActivities).toHaveLength(0);
  });

  it('identifies an unavailable destination account without rendering the host error', async () => {
    const host = createFakeHost({
      assets: [AAPL],
      checkImportError: new Error('account not found'),
    });

    const result = await runImport(host.api, 'acct-1', [buyDraft()], ['fp-buy-1'], [2]);

    expect(result.fatal).toBe(
      'The selected destination account is no longer available. Select it again and retry.',
    );
  });

  it('import-time validation failure returns safe diagnostics without a partial write', async () => {
    const host = createFakeHost({ assets: [AAPL], importValidationErrorCount: 1 });
    const drafts = [buyDraft(), dividendDraft()];
    const fps = ['fp-buy-1', 'fp-div-1'];
    const rows = [2, 3];

    const result = await runImport(host.api, 'acct-1', drafts, fps, rows);

    // Under chunking, a host-reported per-row validation failure is a per-row
    // failure for the invalid row, not a fatal. The valid row is treated as
    // imported based on its per-row outcome (the fake's `imported: 0` summary
    // is overridden by the per-row signal).
    expect(result.attempted).toBe(2);
    expect(result.created).toBe(1);
    expect(result.importedFingerprints).toHaveLength(1);
    expect(result.failedFingerprints).toHaveLength(1);
    expect(result.fatal).toBeUndefined();
    expect(result.failures).toEqual([
      {
        sourceRowNumber: 2,
        message: 'Wealthfolio rejected this activity during general validation.',
      },
    ]);
    // The fake does not actually store the "valid" row when
    // importValidationErrorCount is set; per-row outcome is the source of truth.
    expect(host.storedActivities).toHaveLength(0);
  });

  it('submits the checked asset resolution through the import API', async () => {
    const host = createFakeHost({
      assets: [AAPL],
      checkImportTransform: (activities) =>
        activities.map((activity) => ({
          ...activity,
          symbol: 'AAPL',
          exchangeMic: 'XNAS',
          quoteCcy: 'USD',
          instrumentType: 'EQUITY',
          quoteMode: 'MARKET',
          providerId: 'yahoo',
          providerSymbol: 'AAPL',
        })),
    });

    const result = await runImport(host.api, 'acct-1', [buyDraft()], ['fp-buy-1'], [2]);

    expect(result.created).toBe(1);
    expect(host.importCalls[0]?.[0]).toMatchObject({
      symbol: 'AAPL',
      exchangeMic: 'XNAS',
      quoteCcy: 'USD',
      instrumentType: 'EQUITY',
      quoteMode: 'MARKET',
      providerId: 'yahoo',
      providerSymbol: 'AAPL',
      isDraft: false,
    });
  });

  it('passes the selected canonical symbol to checkImport', async () => {
    const host = createFakeHost({ assets: [AAPL] });

    await runImport(
      host.api,
      'acct-1',
      [buyDraft({ ticker: 'APPLE-REVOLUT' })],
      ['fp-buy-1'],
      [2],
      async () => ({
        symbol: 'AAPL',
        exchangeMic: 'XNAS',
        quoteCcy: 'USD',
        instrumentType: 'EQUITY',
      }),
    );

    expect(host.checkImportCalls[0]?.[0]?.symbol).toBe('AAPL');
  });

  it('submits a host-normalized cash dividend unchanged', async () => {
    const host = createFakeHost({
      checkImportTransform: (activities) =>
        activities.map((activity) => ({ ...activity, symbol: '' })),
    });

    const result = await runImport(host.api, 'acct-1', [dividendDraft()], ['fp-div-1'], [2]);

    expect(result.created).toBe(1);
    expect(host.importCalls[0]?.[0]?.symbol).toBe('');
  });

  it('fatal checkImport error returns to review and keeps Import disabled', async () => {
    const host = createFakeHost({
      assets: [AAPL],
      checkImportError: new Error('host validation fatal'),
    });
    const drafts = [buyDraft()];
    const fps = ['fp-buy-1'];
    const rows = [2];

    const result = await runImport(host.api, 'acct-1', drafts, fps, rows);

    expect(result.attempted).toBe(0);
    expect(result.created).toBe(0);
    expect(result.fatal).toBe(
      'Wealthfolio rejected this batch without a row-level reason. Re-check the destination account and security mappings, then retry.',
    );
    expect(host.importCalls).toHaveLength(0);
  });

  it('UNKNOWN activity types are blocked and never sent to the host', async () => {
    const host = createFakeHost({ assets: [AAPL] });
    const drafts = [buyDraft(), unknownDraft()];
    const fps = ['fp-buy-1', 'fp-unk-1'];
    const rows = [2, 3];

    const result = await runImport(host.api, 'acct-1', drafts, fps, rows);

    expect(result.attempted).toBe(1);
    expect(result.created).toBe(1);
    expect(result.blocked).toBe(1);
    expect(host.importCalls).toHaveLength(1);
    expect(host.importCalls[0]).toHaveLength(1);
  });

  it('each add-on ignores the other importer metadata', async () => {
    const foreignFp = 'foreign-fingerprint-aaaa';
    const foreign = foreignSeededActivity('acct-1', foreignFp, 'degiro-importer');
    const host = createFakeHost({ assets: [AAPL], activities: [foreign] });

    const drafts = [buyDraft()];
    const fps = ['fp-buy-1'];
    const rows = [2];
    const result = await runImport(host.api, 'acct-1', drafts, fps, rows);

    expect(result.attempted).toBe(1);
    expect(result.created).toBe(1);
    expect(result.skippedDuplicates).toBe(0);
  });

  it('duplicate index filters by importerId', () => {
    const fp = 'shared-fp';
    const mine = seededActivity('acct-1', fp);
    const theirs = foreignSeededActivity('acct-1', fp, 'degiro-importer');

    const index = buildDuplicateIndex([mine, theirs]);
    expect(index.importedFingerprints.has(fp)).toBe(true);

    const indexOnlyTheirs = buildDuplicateIndex([theirs]);
    expect(indexOnlyTheirs.importedFingerprints.has(fp)).toBe(false);
  });

  it('uses activities.import and not the bulk editor endpoint for known securities', async () => {
    const host = createFakeHost({ assets: [AAPL] });
    await runImport(host.api, 'acct-1', [buyDraft()], ['fp-buy-1'], [2]);
    expect(host.importCalls).toHaveLength(1);
    expect(host.saveManyCalls).toHaveLength(0);
  });

  it('does not attach add-on provenance metadata to the host import payload', async () => {
    const host = createFakeHost({ assets: [AAPL] });
    await runImport(host.api, 'acct-1', [buyDraft()], ['fp-buy-1'], [2]);

    expect(host.importCalls[0]?.[0]).not.toHaveProperty('metadata');
  });

  it('prepareDrafts rejects mismatched input lengths', async () => {
    const { prepareDrafts } = await import('../../src/wealthfolio/import');
    await expect(prepareDrafts([buyDraft()], ['fp-1', 'fp-2'], [2])).rejects.toThrow(
      /length mismatch/,
    );
  });

  it('chunks a 300-row import and imports every row through multiple host calls', async () => {
    const host = createFakeHost({ assets: symAssets(500) });
    const drafts: ActivityDraft[] = Array.from({ length: 300 }, (_, i) =>
      buyDraft({
        date: `2024-01-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`,
        ticker: `SYM${i}`,
        totalAmount: { currency: 'USD', amount: '1500' },
      }),
    );
    const fps = Array.from({ length: 300 }, (_, i) => `fp-${i}`);
    const rows = Array.from({ length: 300 }, (_, i) => i + 2);

    const result = await runImport(host.api, 'acct-1', drafts, fps, rows, undefined, {
      chunkSize: 100,
    });

    expect(result.attempted).toBe(300);
    expect(result.created).toBe(300);
    expect(result.failedFingerprints).toHaveLength(0);
    expect(result.fatal).toBeUndefined();
    expect(result.chunkSize).toBe(100);
    expect(result.chunks).toHaveLength(3);
    expect(result.chunks.every((c) => c.size === 100)).toBe(true);
    expect(result.chunks.every((c) => c.imported === 100)).toBe(true);
    expect(result.chunks.every((c) => c.failed === 0)).toBe(true);
    expect(host.importCalls).toHaveLength(3);
    expect(host.importCalls.every((c) => c.length === 100)).toBe(true);
  });

  it('survives a host payload-size cap by chunking the import', async () => {
    const host = createFakeHost({ assets: symAssets(500), importBatchSizeLimit: 200 });
    const drafts: ActivityDraft[] = Array.from({ length: 500 }, (_, i) =>
      buyDraft({
        date: `2024-01-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`,
        ticker: `SYM${i}`,
        totalAmount: { currency: 'USD', amount: '1500' },
      }),
    );
    const fps = Array.from({ length: 500 }, (_, i) => `fp-${i}`);
    const rows = Array.from({ length: 500 }, (_, i) => i + 2);

    const result = await runImport(host.api, 'acct-1', drafts, fps, rows, undefined, {
      chunkSize: 100,
    });

    expect(result.attempted).toBe(500);
    expect(result.created).toBe(500);
    expect(result.fatal).toBeUndefined();
    expect(result.failedFingerprints).toHaveLength(0);
    expect(host.importCalls.length).toBeGreaterThanOrEqual(5);
    expect(host.importCalls.every((c) => c.length <= 200)).toBe(true);
  });

  it('excludes already-imported fingerprints from later chunks across re-attempts', async () => {
    const host = createFakeHost({ assets: symAssets(500) });
    const drafts: ActivityDraft[] = Array.from({ length: 250 }, (_, i) =>
      buyDraft({
        date: `2024-01-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`,
        ticker: `SYM${i}`,
        totalAmount: { currency: 'USD', amount: '1500' },
      }),
    );
    const fps = Array.from({ length: 250 }, (_, i) => `fp-${i}`);
    const rows = Array.from({ length: 250 }, (_, i) => i + 2);

    // First run: succeeds, imports 250.
    const result1 = await runImport(host.api, 'acct-1', drafts, fps, rows, undefined, {
      chunkSize: 100,
    });
    expect(result1.created).toBe(250);
    expect(result1.fatal).toBeUndefined();
    expect(host.storedActivities.length).toBe(250);

    // Second run: must dedupe via the host, returning 0 created, 250 skipped.
    const result2 = await runImport(host.api, 'acct-1', drafts, fps, rows, undefined, {
      chunkSize: 100,
    });
    expect(result2.created).toBe(0);
    expect(result2.skippedDuplicates).toBe(250);
    expect(result2.fatal).toBeUndefined();
  });

  it('a failed chunk produces per-row failures without a fatal when other chunks succeed', async () => {
    // Host that fails the 2nd call only.
    let callIndex = 0;
    const host = createFakeHost({ assets: symAssets(500) });
    const originalImport = host.api.activities.import as unknown as (
      activities: ActivityImport[],
    ) => Promise<unknown>;
    (
      host.api.activities as unknown as { import: (a: ActivityImport[]) => Promise<unknown> }
    ).import = async (activities: ActivityImport[]) => {
      callIndex++;
      if (callIndex === 2) throw new Error('host 500: chunk rejected');
      return originalImport(activities);
    };
    const drafts: ActivityDraft[] = Array.from({ length: 250 }, (_, i) =>
      buyDraft({
        date: `2024-01-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`,
        ticker: `SYM${i}`,
        totalAmount: { currency: 'USD', amount: '1500' },
      }),
    );
    const fps = Array.from({ length: 250 }, (_, i) => `fp-${i}`);
    const rows = Array.from({ length: 250 }, (_, i) => i + 2);

    const result = await runImport(host.api, 'acct-1', drafts, fps, rows, undefined, {
      chunkSize: 100,
    });

    expect(result.fatal).toBeUndefined();
    expect(result.created).toBe(150); // chunk 1 (100) + chunk 3 (50) succeed
    expect(result.failedFingerprints).toHaveLength(100); // chunk 2 (100) failed
    expect(result.failures.length).toBeGreaterThan(0);
  });

  it('chunks the import using the default chunk size when no options are passed', async () => {
    const host = createFakeHost({ assets: symAssets(500) });
    const drafts: ActivityDraft[] = Array.from({ length: 250 }, (_, i) =>
      buyDraft({
        date: `2024-01-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`,
        ticker: `SYM${i}`,
        totalAmount: { currency: 'USD', amount: '1500' },
      }),
    );
    const fps = Array.from({ length: 250 }, (_, i) => `fp-${i}`);
    const rows = Array.from({ length: 250 }, (_, i) => i + 2);

    const result = await runImport(host.api, 'acct-1', drafts, fps, rows);

    expect(result.chunkSize).toBe(100);
    expect(host.importCalls).toHaveLength(3);
    expect(host.importCalls[0]).toHaveLength(100);
    expect(host.importCalls[1]).toHaveLength(100);
    expect(host.importCalls[2]).toHaveLength(50);
  });

  it('validates the chunkSize option is a positive integer', async () => {
    const host = createFakeHost({ assets: [AAPL] });
    const drafts = [buyDraft()];
    const fps = ['fp-1'];
    const rows = [2];

    await expect(
      runImport(host.api, 'acct-1', drafts, fps, rows, undefined, { chunkSize: 0 }),
    ).rejects.toThrow(/chunkSize must be a positive integer/);
    await expect(
      runImport(host.api, 'acct-1', drafts, fps, rows, undefined, { chunkSize: -1 }),
    ).rejects.toThrow(/chunkSize must be a positive integer/);
    await expect(
      runImport(host.api, 'acct-1', drafts, fps, rows, undefined, { chunkSize: 1.5 }),
    ).rejects.toThrow(/chunkSize must be a positive integer/);
  });
});

describe('Revolut adapter: re-importing a full history', () => {
  const synb = (opts: Partial<ActivityDraft> = {}) =>
    buyDraft({
      date: '2024-03-11T14:02:00Z',
      ticker: 'SYNB',
      quantity: '3',
      unitPrice: { currency: 'USD', amount: '41.37' },
      totalAmount: { currency: 'USD', amount: '124.10' },
      ...opts,
    });
  const synbDividend = (opts: Partial<ActivityDraft> = {}) =>
    dividendDraft({
      date: '2024-06-28T09:00:00Z',
      ticker: 'SYNB',
      totalAmount: { currency: 'USD', amount: '0.84' },
      ...opts,
    });
  const resolveSynb = async (d: ActivityDraft) =>
    d.ticker
      ? { symbol: 'SYNB', exchangeMic: 'XNYS', quoteCcy: 'USD', instrumentType: 'EQUITY' }
      : undefined;

  it('creates a missing security once and links every activity to it', async () => {
    const host = createFakeHost();

    const result = await runImport(
      host.api,
      'acct-1',
      [synb(), synbDividend()],
      ['fp-1', 'fp-2'],
      [2, 3],
      resolveSynb,
    );

    expect(result.created).toBe(2);
    expect(result.assetsCreated).toBe(1);
    expect(host.assets).toHaveLength(1);
    expect(host.saveManyCalls).toHaveLength(1);
    expect(host.saveManyCalls[0]?.request.creates?.[0]?.asset).toMatchObject({
      symbol: 'SYNB',
      exchangeMic: 'XNYS',
    });
    expect(host.importCalls[0]?.[0]?.assetId).toBe(host.assets[0]?.id);
    expect(host.storedActivities.every((a) => a.assetId === host.assets[0]?.id)).toBe(true);
  });

  it('a later full export only adds the new activities', async () => {
    const host = createFakeHost();
    await runImport(host.api, 'acct-1', [synb()], ['fp-1'], [2], resolveSynb);

    const result = await runImport(
      host.api,
      'acct-1',
      [synb(), synbDividend()],
      ['fp-1', 'fp-2'],
      [2, 3],
      resolveSynb,
    );

    expect(result.created).toBe(1);
    // The seeded copy carries legacy metadata, so it is skipped by fingerprint.
    expect(result.skippedDuplicates).toBe(1);
    expect(host.storedActivities).toHaveLength(2);
  });

  it('does not re-add activities an earlier version stored without a security', async () => {
    const orphan = (id: string, d: ActivityDraft) =>
      seededActivity('acct-1', `legacy-${id}`, {
        id,
        activityType: d.activityType as never,
        date: new Date(d.date),
        quantity: d.activityType === 'DIVIDEND' ? null : (d.quantity ?? null),
        unitPrice: d.activityType === 'DIVIDEND' ? null : (d.unitPrice?.amount ?? null),
        amount: d.totalAmount.amount,
        currency: d.currency,
        assetSymbol: '',
        assetId: '',
        metadata: undefined,
      });
    const host = createFakeHost({
      assets: [{ id: 'asset-synb', symbol: 'SYNB', exchangeMic: 'XNYS' }],
      activities: [orphan('o1', synb()), orphan('o2', synbDividend())],
    });

    const result = await runImport(
      host.api,
      'acct-1',
      [synb(), synbDividend()],
      ['fp-1', 'fp-2'],
      [2, 3],
      resolveSynb,
    );

    expect(result.created).toBe(0);
    expect(result.alreadyInAccountUnlinked).toBe(2);
    expect(host.importCalls).toHaveLength(0);
  });

  it('never stores an activity without its security when the security cannot be created', async () => {
    const host = createFakeHost({ saveManyError: new Error('asset rejected') });

    const result = await runImport(
      host.api,
      'acct-1',
      [synb(), synbDividend()],
      ['fp-1', 'fp-2'],
      [2, 3],
      resolveSynb,
    );

    expect(result.created).toBe(0);
    expect(result.failedFingerprints).toHaveLength(2);
    expect(host.importCalls).toHaveLength(0);
    expect(host.storedActivities).toHaveLength(0);
  });

  it('sends the cash-consistent unit price and no source FX rate', async () => {
    const host = createFakeHost({ assets: [{ id: 'asset-synb', symbol: 'SYNB' }] });

    await runImport(host.api, 'acct-1', [synb({ fxRate: '1.0843' })], ['fp-1'], [2]);

    const sent = host.importCalls[0]?.[0];
    // 124.10 / 3, not the rounded displayed 41.37 (3 × 41.37 = 124.11).
    expect(sent?.unitPrice).toBe('41.366666666666666667');
    expect(sent?.fxRate).toBeUndefined();
  });
});

describe('Revolut adapter: repeated identical activities', () => {
  it('imports every same-day top-up instead of letting the host collapse them', async () => {
    const host = createFakeHost();
    const topUps = [1, 2].map((n) => depositDraft({ date: `2024-03-01T0${n}:00:00Z` }));

    const result = await runImport(host.api, 'acct-1', topUps, ['fp-1', 'fp-2'], [2, 3]);

    expect(result.created).toBe(2);
    expect(host.importCalls[0]?.map((a) => a.comment)).toEqual([undefined, '#2']);

    const again = await runImport(host.api, 'acct-1', topUps, ['fp-1', 'fp-2'], [2, 3]);
    expect(again.created).toBe(0);
    expect(again.alreadyInAccount).toBe(2);
  });

  it('numbers same-amount credits even when their tickers differ', async () => {
    const credit = (ticker: string, time: string) =>
      depositDraft({
        date: `2024-05-02T${time}:00Z`,
        activityType: 'CREDIT',
        subtype: 'FEE_REFUND',
        sourceType: 'COMMISSION REFUND',
        ticker,
        totalAmount: { currency: 'EUR', amount: '0.99' },
      });
    const host = createFakeHost();

    // The host stores credits as cash, so the ticker does not separate them.
    const result = await runImport(
      host.api,
      'acct-1',
      [credit('SYNA', '08'), credit('SYNB', '09')],
      ['fp-1', 'fp-2'],
      [2, 3],
    );

    expect(host.importCalls[0]?.map((a) => a.comment)).toEqual([undefined, '#2']);
    expect(result.created).toBe(2);
  });

  it('imports a ticker-bearing credit as cash and re-imports it as existing (not unlinked)', async () => {
    const credit = depositDraft({
      activityType: 'CREDIT',
      subtype: 'FEE_REFUND',
      sourceType: 'COMMISSION REFUND',
      ticker: 'SYNA',
      date: '2024-05-02T08:00:00Z',
      totalAmount: { currency: 'EUR', amount: '0.99' },
      rawSignedAmount: '0.99',
    });
    const host = createFakeHost();
    const resolveAsset = async () => {
      throw new Error('a credit must never resolve an asset');
    };

    const first = await runImport(host.api, 'acct-1', [credit], ['fp-credit-1'], [2], resolveAsset);
    expect(first.created).toBe(1);
    expect(host.importCalls[0]?.[0]?.symbol).toBe('');
    expect(host.storedActivities[0]?.assetSymbol).toBe('');
    expect(host.storedActivities[0]?.assetId).toBe('');

    const second = await runImport(
      host.api,
      'acct-1',
      [credit],
      ['fp-credit-1'],
      [2],
      resolveAsset,
    );
    expect(second.created).toBe(0);
    expect(second.alreadyInAccount).toBe(1);
    expect(second.alreadyInAccountUnlinked).toBe(0);
    expect(host.importCalls).toHaveLength(1);
  });
});

describe('Revolut adapter: cross-listing duplicate safety', () => {
  const oldIdentity = { symbol: 'SYNOLD', exchangeMic: 'XAMS', providerId: 'yahoo' };
  const newIdentity = { symbol: 'SYNNEW', exchangeMic: 'XNAS', providerId: 'yahoo' };
  const resolveNew = async () => ({
    symbol: 'SYNNEW',
    exchangeMic: 'XNAS',
    quoteCcy: 'USD',
    instrumentType: 'EQUITY',
  });
  const synaBuy = (ticker = 'SYNA') =>
    buyDraft({
      date: '2024-03-11T14:02:00Z',
      ticker,
      quantity: '3',
      unitPrice: { currency: 'USD', amount: '41.37' },
      totalAmount: { currency: 'USD', amount: '124.10' },
    });

  it('recognizes a pre-existing asset after its saved mapping changed', async () => {
    let mapping: Parameters<typeof withSavedMapping>[0] = {
      accountId: 'acct-1',
      fieldMappings: {},
      activityMappings: {},
      symbolMappings: {},
      accountMappings: {},
    };
    mapping = withSavedMapping(mapping, 'SYNA', oldIdentity);
    mapping = withSavedMapping(mapping, 'SYNA', newIdentity);

    const legacy = seededActivity('acct-1', 'legacy-fp', {
      id: 'legacy-buy',
      metadata: undefined,
      activityType: 'BUY',
      date: new Date('2024-03-11T14:02:00Z'),
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.10',
      currency: 'USD',
      assetSymbol: 'SYNOLD',
      exchangeMic: 'XAMS',
      assetId: 'asset-old',
    });
    const host = createFakeHost({
      activities: [legacy],
      importMappings: { 'acct-1': mapping },
      assets: [{ id: 'asset-new', symbol: 'SYNNEW', exchangeMic: 'XNAS' }],
    });

    const result = await runImport(host.api, 'acct-1', [synaBuy()], ['fp-buy-1'], [2], resolveNew);

    expect(result.created).toBe(0);
    expect(result.alreadyInAccount).toBe(1);
    expect(result.alreadyInAccountUnlinked).toBe(0);
    expect(host.importCalls).toHaveLength(0);
  });

  it('leaves a different symbol new when there is no source-ticker proof', async () => {
    const legacy = seededActivity('acct-1', 'legacy-fp', {
      id: 'legacy-buy',
      metadata: undefined,
      activityType: 'BUY',
      date: new Date('2024-03-11T14:02:00Z'),
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.10',
      currency: 'USD',
      assetSymbol: 'SYNOLD',
      exchangeMic: 'XAMS',
      assetId: 'asset-old',
    });
    const host = createFakeHost({
      activities: [legacy],
      assets: [{ id: 'asset-new', symbol: 'SYNNEW', exchangeMic: 'XNAS' }],
    });

    const result = await runImport(host.api, 'acct-1', [synaBuy()], ['fp-buy-1'], [2], resolveNew);

    expect(result.created).toBe(1);
  });

  it('propagates an unambiguous source ticker from a seeded sibling on the same asset', async () => {
    const seeded = seededActivity('acct-1', 'seed-fp', {
      id: 'seeded-buy',
      metadata: {
        metadataVersion: 1,
        importerId: 'revolut-importer',
        importerVersion: '0.6.1',
        sourceSchemaVersion: 'revolut-investment-csv:v1',
        sourceType: 'revolut-investment-csv',
        sourceFingerprint: 'seed-fp',
        sourceRowNumber: 2,
        sourceTicker: 'SYNA',
      },
      activityType: 'BUY',
      date: new Date('2024-03-11T14:02:00Z'),
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.10',
      currency: 'USD',
      assetSymbol: 'SYNNEW',
      exchangeMic: 'XNAS',
      assetId: 'asset-new',
    });
    const sibling = seededActivity('acct-1', 'sibling-fp', {
      id: 'sibling-buy',
      metadata: undefined,
      activityType: 'BUY',
      date: new Date('2024-03-12T14:02:00Z'),
      quantity: '1',
      unitPrice: '41.37',
      amount: '41.37',
      currency: 'USD',
      assetSymbol: 'SYNNEW',
      exchangeMic: 'XNAS',
      assetId: 'asset-new',
    });
    const host = createFakeHost({
      activities: [seeded, sibling],
      assets: [{ id: 'asset-other', symbol: 'SYNA2', exchangeMic: 'XNAS' }],
    });

    const result = await runImport(
      host.api,
      'acct-1',
      [
        buyDraft({
          date: '2024-03-12T14:02:00Z',
          ticker: 'SYNA',
          quantity: '1',
          unitPrice: { currency: 'USD', amount: '41.37' },
          totalAmount: { currency: 'USD', amount: '41.37' },
        }),
      ],
      ['fp-buy-1'],
      [2],
      async () => ({
        symbol: 'SYNA2',
        exchangeMic: 'XNAS',
        quoteCcy: 'USD',
        instrumentType: 'EQUITY',
      }),
    );

    // Different mapped symbol, but the draft and the metadata-less sibling
    // share source ticker SYNA via the seeded activity on the same asset.
    expect(result.created).toBe(0);
    expect(result.alreadyInAccount).toBe(1);
  });

  it('ignores foreign-importer metadata sourceTickers when matching', async () => {
    const foreign = foreignSeededActivity('acct-1', 'foreign-fp', 'degiro-importer');
    const existing = {
      ...foreign,
      id: 'foreign-buy',
      activityType: 'BUY' as never,
      date: new Date('2024-03-11T14:02:00Z'),
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.10',
      currency: 'USD',
      assetSymbol: 'SYNNEW',
      exchangeMic: 'XNAS',
      assetId: 'asset-new',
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
    const host = createFakeHost({
      activities: [existing],
      assets: [{ id: 'asset-other', symbol: 'SYNA2', exchangeMic: 'XNAS' }],
    });

    const result = await runImport(
      host.api,
      'acct-1',
      [synaBuy()],
      ['fp-buy-1'],
      [2],
      async () => ({
        symbol: 'SYNA2',
        exchangeMic: 'XNAS',
        quoteCcy: 'USD',
        instrumentType: 'EQUITY',
      }),
    );

    expect(result.created).toBe(1);
  });

  it('a voided seeded activity still suppresses its fingerprint', () => {
    const fp = 'voided-fingerprint';
    const voided = seededActivity('acct-1', fp, { status: 'VOID' as never });
    const index = buildDuplicateIndex([voided]);
    expect(index.importedFingerprints.has(fp)).toBe(true);
  });

  it('re-imports a same-symbol sibling without conflicting with its inferred source ticker', async () => {
    const seed = seededActivity('acct-1', 'sibling-seed-fp', {
      id: 'sibling-seed',
      metadata: {
        metadataVersion: 1,
        importerId: 'revolut-importer',
        importerVersion: '0.6.1',
        sourceSchemaVersion: 'revolut-investment-csv:v1',
        sourceType: 'revolut-investment-csv',
        sourceFingerprint: 'sibling-seed-fp',
        sourceRowNumber: 2,
        sourceTicker: 'SYNA',
      },
      activityType: 'BUY',
      date: new Date('2024-03-10T14:02:00Z'),
      quantity: '5',
      unitPrice: '20',
      amount: '100',
      currency: 'USD',
      assetSymbol: 'SYNNEW',
      exchangeMic: 'XNAS',
      assetId: 'asset-new',
    });
    const sibling = seededActivity('acct-1', 'sibling-content-fp', {
      id: 'sibling-content',
      metadata: undefined,
      activityType: 'BUY',
      date: new Date('2024-03-12T14:02:00Z'),
      quantity: '1',
      unitPrice: '41.37',
      amount: '41.37',
      currency: 'USD',
      assetSymbol: 'SYNB',
      exchangeMic: 'XNAS',
      assetId: 'asset-new',
    });
    const host = createFakeHost({
      activities: [seed, sibling],
      assets: [{ id: 'asset-synb', symbol: 'SYNB', exchangeMic: 'XNAS' }],
    });

    const result = await runImport(
      host.api,
      'acct-1',
      [
        buyDraft({
          date: '2024-03-12T14:02:00Z',
          ticker: 'SYNB',
          quantity: '1',
          unitPrice: { currency: 'USD', amount: '41.37' },
          totalAmount: { currency: 'USD', amount: '41.37' },
        }),
      ],
      ['fp-buy-1'],
      [2],
      async () => ({
        symbol: 'SYNB',
        exchangeMic: 'XNAS',
        quoteCcy: 'USD',
        instrumentType: 'EQUITY',
      }),
    );

    expect(result.created).toBe(0);
    expect(result.alreadyInAccount).toBe(1);
  });

  it('a voided account activity suppresses content matching instead of resurrecting', async () => {
    const voided = seededActivity('acct-1', 'void-content-fp', {
      id: 'void-content',
      metadata: undefined,
      status: 'VOID' as never,
      activityType: 'BUY',
      date: new Date('2024-03-11T14:02:00Z'),
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.10',
      currency: 'USD',
      assetSymbol: 'SYNNEW',
      exchangeMic: 'XNAS',
      assetId: 'asset-new',
    });
    const host = createFakeHost({
      activities: [voided],
      assets: [{ id: 'asset-new', symbol: 'SYNNEW', exchangeMic: 'XNAS' }],
    });

    const result = await runImport(host.api, 'acct-1', [synaBuy()], ['fp-buy-1'], [2], resolveNew);

    expect(result.created).toBe(0);
    expect(result.alreadyInAccount).toBe(1);
    expect(host.importCalls).toHaveLength(0);
  });
});

describe('Revolut adapter: charges from negative income', () => {
  /** What validation produces for a negative dividend of 50 USD. */
  function chargeDraft(): ActivityDraft {
    const { quantity: _quantity, ...rest } = dividendDraft();
    return { ...rest, activityType: 'FEE', rawSignedAmount: '-50' };
  }

  /** The same row as stored by a version before 0.8.1: positive income. */
  function storedAsDividend(fingerprint: string) {
    return seededActivity('acct-1', fingerprint, {
      activityType: 'DIVIDEND',
      date: new Date('2024-02-15T10:00:00Z'),
      quantity: null,
      unitPrice: null,
      amount: '50',
      currency: 'USD',
      assetSymbol: 'AAPL',
      assetId: AAPL.id,
    });
  }

  it('sends a positive FEE without a security and matches it on re-import', async () => {
    const host = createFakeHost({ assets: [AAPL] });
    const first = await runImport(host.api, 'acct-1', [chargeDraft()], ['fp-neg'], [2]);
    expect(first.created).toBe(1);
    expect(host.importCalls[0]?.[0]).toMatchObject({
      activityType: 'FEE',
      amount: '50',
      symbol: '',
    });
    expect(host.importCalls[0]?.[0]?.subtype).toBeUndefined();

    const second = await runImport(host.api, 'acct-1', [chargeDraft()], ['fp-neg'], [2]);
    expect(second.created).toBe(0);
    expect(second.alreadyInAccount).toBe(1);
    expect(host.storedActivities).toHaveLength(1);
  });

  it('does not take an earlier positive import of the same row for the charge', async () => {
    const host = createFakeHost({ assets: [AAPL], activities: [storedAsDividend('fp-neg')] });
    const result = await runImport(host.api, 'acct-1', [chargeDraft()], ['fp-neg'], [2]);
    expect(result.created).toBe(1);
    expect(result.skippedDuplicates).toBe(0);
    // The wrong dividend is left alone; the user has to delete it.
    expect(host.storedActivities.map((a) => a.activityType)).toEqual(['DIVIDEND', 'FEE']);
  });

  it('still honors the fingerprint of a charge stored as a charge', async () => {
    const stored = { ...storedAsDividend('fp-neg'), activityType: 'FEE' as const, amount: '51' };
    const host = createFakeHost({ assets: [AAPL], activities: [stored] });
    const result = await runImport(host.api, 'acct-1', [chargeDraft()], ['fp-neg'], [2]);
    expect(result.created).toBe(0);
    expect(result.skippedDuplicates).toBe(1);
  });
  it('does not add the charge again next to the earlier positive import', async () => {
    const stored = { ...storedAsDividend('fp-neg'), activityType: 'FEE' as const, amount: '51' };
    const host = createFakeHost({
      assets: [AAPL],
      activities: [stored, storedAsDividend('fp-neg')],
    });
    const result = await runImport(host.api, 'acct-1', [chargeDraft()], ['fp-neg'], [2]);
    expect(result.created).toBe(0);
    expect(result.skippedDuplicates).toBe(1);
  });
});
