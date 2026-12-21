import { describe, expect, it } from 'vitest';

import {
  INITIAL_STATE,
  buildTickerEntries,
  computeAccountMatch,
  reducer,
  uploadSummaryFromBatch,
} from '../../src/state/import-state';
import { parseRevolutCsv } from '../../src/parser/parse-csv';
import { validateBatch } from '../../src/validation/validate-batch';
import { matchableFromDraft } from '../../src/duplicates/existing-match';
import type { ActivityDraft } from '../../src/domain/activity-draft';

const CSV = `Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate
2024-01-02T10:00:00.000000Z,SYNA,BUY - MARKET,2,EUR 50.00,EUR 100.00,EUR,1.0000
2024-01-03T10:00:00.000000Z,SYNA,COMMISSION REFUND,,,EUR 1.50,EUR,1.0000
`;

describe('account-match preview parity', () => {
  it('includes sourceTicker for asset-backed drafts and omits it for credits', async () => {
    const parsed = parseRevolutCsv(CSV);
    expect(parsed.header.ok).toBe(true);
    const batch = await validateBatch(parsed.rows);
    const buy = batch.imported.find((d) => d.activityType === 'BUY') as ActivityDraft;
    const credit = batch.imported.find((d) => d.activityType === 'CREDIT') as ActivityDraft;

    expect(matchableFromDraft(buy, 'SYNA.AS')).toMatchObject({
      assetSymbol: 'SYNA.AS',
      sourceTicker: 'SYNA',
    });
    expect(matchableFromDraft(credit, 'SYNA.AS')).not.toHaveProperty('sourceTicker');
    expect(matchableFromDraft(credit, 'SYNA.AS')).not.toHaveProperty('assetSymbol');
  });

  it('matches a pre-existing activity across different symbols by sourceTicker in the UI preview', async () => {
    const parsed = parseRevolutCsv(CSV);
    if (!parsed.header.ok) throw new Error('bad test CSV');
    const batch = await validateBatch(parsed.rows);
    let state = reducer(INITIAL_STATE, {
      type: 'UPLOAD_COMPLETE',
      batch,
      summary: uploadSummaryFromBatch(batch, true),
      rows: parsed.rows,
    });
    state = reducer(state, {
      type: 'TICKERS_INITIALIZED',
      tickers: buildTickerEntries(batch),
    });
    state = reducer(state, { type: 'SELECT_ACCOUNT', accountId: 'acct-1' });
    state = reducer(state, {
      type: 'TICKER_RESOLVED',
      ticker: 'SYNA',
      identity: { symbol: 'SYNNEW', exchangeMic: 'XNAS', providerId: 'yahoo' },
    });
    state = reducer(state, {
      type: 'EXISTING_ACTIVITIES_LOADED',
      accountId: 'acct-1',
      existing: [
        {
          id: 'old-buy',
          activityType: 'BUY',
          date: '2024-01-02T09:00:00.000Z',
          quantity: '2',
          unitPrice: '50',
          amount: '100',
          currency: 'EUR',
          assetSymbol: 'SYNOLD',
          assetId: 'asset-old',
          sourceTicker: 'SYNA',
        },
      ],
    });

    const match = computeAccountMatch(state);
    expect(match?.report.matches[0]).toEqual({ kind: 'existing', existingId: 'old-buy' });
    // Only the BUY is in the preview; the ticker-bearing credit needs no mapping.
    expect(Object.keys(state.tickers)).toEqual(['SYNA']);
  });
});
