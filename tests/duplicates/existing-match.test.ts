import { describe, expect, it } from 'vitest';

import {
  contentKey,
  matchExistingActivities,
  matchableFromDraft,
  type ExistingActivityLike,
  type MatchableActivity,
} from '../../src/duplicates/existing-match';
import type { ActivityDraft } from '../../src/domain/activity-draft';

function draft(opts: Partial<MatchableActivity> = {}): MatchableActivity {
  return {
    activityType: 'DIVIDEND',
    date: '2024-04-30T07:57:00+02:00',
    quantity: '1',
    unitPrice: '4.37',
    amount: '4.37',
    currency: 'EUR',
    assetSymbol: 'SYNB',
    ...opts,
  };
}

function stored(id: string, opts: Partial<ExistingActivityLike> = {}): ExistingActivityLike {
  return {
    id,
    activityType: 'DIVIDEND',
    date: '2024-04-30T05:57:00.000Z',
    quantity: null,
    unitPrice: null,
    amount: '4.37',
    currency: 'EUR',
    assetSymbol: 'SYNB',
    assetId: 'asset-ibgm',
    ...opts,
  };
}

describe('matchExistingActivities', () => {
  it('matches the same event regardless of source row numbers or stored precision', () => {
    const report = matchExistingActivities([draft()], [stored('a', { amount: '4.3700' })]);
    expect(report.matches).toEqual([{ kind: 'existing', existingId: 'a' }]);
    expect(report.counts).toMatchObject({ new: 0, existing: 1, extraCopies: 0 });
  });

  it('compares trades on quantity, not on a price that differs between versions', () => {
    const buy = draft({
      activityType: 'BUY',
      quantity: '37',
      unitPrice: '12.4108108108108',
      amount: '459.20',
      assetSymbol: 'SYNA',
    });
    const copy = stored('a', {
      activityType: 'BUY',
      quantity: '37',
      // Stored by an older version with the rounded display price.
      unitPrice: '12.41',
      amount: null,
      assetSymbol: 'SYNA',
    });
    expect(matchExistingActivities([buy], [copy]).matches[0]).toEqual({
      kind: 'existing',
      existingId: 'a',
    });
    expect(matchExistingActivities([buy], [{ ...copy, quantity: '38' }]).matches[0]?.kind).toBe(
      'new',
    );
  });

  it('accepts a stored copy that has no security linked, and reports it as unlinked', () => {
    const report = matchExistingActivities(
      [draft()],
      [stored('orphan', { assetSymbol: '', assetId: '' })],
    );
    expect(report.matches).toEqual([{ kind: 'existing-unlinked', existingId: 'orphan' }]);
  });

  it('prefers the linked copy and reports the unlinked one as an extra copy', () => {
    const orphan = stored('orphan', { assetSymbol: '', assetId: '' });
    const linked = stored('linked');
    const report = matchExistingActivities([draft()], [orphan, linked]);
    expect(report.matches).toEqual([{ kind: 'existing', existingId: 'linked' }]);
    expect(report.extraCopies.map((e) => e.id)).toEqual(['orphan']);
  });

  it('never matches a same-value activity on a different security', () => {
    const report = matchExistingActivities(
      [draft()],
      [stored('other', { assetSymbol: 'SYNC', assetId: 'asset-eun1' })],
    );
    expect(report.matches[0]?.kind).toBe('new');
    expect(report.extraCopies).toEqual([]);
  });

  it('is a multiset match for genuinely repeated bookkeeping rows', () => {
    const topUp = draft({
      activityType: 'DEPOSIT',
      amount: '25.00',
      unitPrice: '',
      assetSymbol: undefined,
    });
    const storedTopUp = (id: string) =>
      stored(id, { activityType: 'DEPOSIT', amount: '25', assetSymbol: '', assetId: '' });
    const report = matchExistingActivities(
      [topUp, topUp, topUp],
      [storedTopUp('t1'), storedTopUp('t2')],
    );
    expect(report.matches.map((m) => m.kind)).toEqual(['existing', 'existing', 'new']);
    expect(report.counts.new).toBe(1);
  });

  it('keeps activities on different days or in different currencies apart', () => {
    expect(
      matchExistingActivities([draft()], [stored('a', { date: '2024-05-01T05:57:00Z' })]).matches[0]
        ?.kind,
    ).toBe('new');
    expect(
      matchExistingActivities([draft()], [stored('a', { currency: 'USD' })]).matches[0]?.kind,
    ).toBe('new');
  });

  it('builds no key for unusable values instead of matching everything', () => {
    expect(contentKey({ ...draft(), amount: '', unitPrice: '', quantity: '' })).toBeUndefined();
    expect(contentKey({ ...draft(), date: 'not a date' })).toBeUndefined();
  });

  it('matches asset-backed activities across different mapped symbols when sourceTickers match', () => {
    const statement = draft({
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNNEW',
      sourceTicker: '  syna ',
    });
    const oldCopy = stored('old-copy', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNOLD',
      assetId: 'asset-old',
      sourceTicker: 'SYNA',
    });
    const report = matchExistingActivities([statement], [oldCopy]);
    expect(report.matches).toEqual([{ kind: 'existing', existingId: 'old-copy' }]);
    expect(report.counts).toMatchObject({ existing: 1, extraCopies: 0 });
  });

  it('never matches conflicting sourceTickers, even on the same symbol', () => {
    const statement = draft({ sourceTicker: 'SYNA' });
    const conflicting = stored('conflict', { sourceTicker: 'SYNB' });
    expect(matchExistingActivities([statement], [conflicting]).matches[0]?.kind).toBe('new');

    const acrossSymbols = stored('across', {
      assetSymbol: 'SYNOLD',
      sourceTicker: 'SYNB',
    });
    expect(matchExistingActivities([statement], [acrossSymbols]).matches[0]?.kind).toBe('new');
  });

  it('rejects a ticker-only cross-symbol match for cash and credit types', () => {
    const credit = draft({
      activityType: 'CREDIT',
      amount: '1.50',
      assetSymbol: 'SYNNEW',
      sourceTicker: 'SYNA',
    });
    const storedCredit = stored('credit', {
      activityType: 'CREDIT',
      amount: '1.50',
      assetSymbol: 'SYNOLD',
      assetId: 'asset-old',
      sourceTicker: 'SYNA',
    });
    expect(matchExistingActivities([credit], [storedCredit]).matches[0]?.kind).toBe('new');
  });

  it('includes source-ticker-compatible copies on another symbol in extraCopies', () => {
    const statement = draft({
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNNEW',
      sourceTicker: 'SYNA',
    });
    const matched = stored('matched', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNNEW',
      sourceTicker: 'SYNA',
    });
    const oldCopy = stored('old-copy', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNOLD',
      assetId: 'asset-old',
      sourceTicker: 'SYNA',
    });
    const unrelated = stored('unrelated', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'OTHER',
      assetId: 'asset-other',
      sourceTicker: 'OTHER',
    });
    const report = matchExistingActivities([statement], [matched, oldCopy, unrelated]);
    expect(report.matches).toEqual([{ kind: 'existing', existingId: 'matched' }]);
    expect(report.extraCopies.map((e) => e.id)).toEqual(['old-copy']);
  });

  it('does not let a sibling/alias-inferred sourceTicker block a same-symbol match', () => {
    const statement = draft({
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNB',
      sourceTicker: 'SYNB',
    });
    const storedSibling = stored('sibling', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNB',
      sourceTicker: 'SYNA',
      sourceTickerSource: 'inferred',
    });
    const report = matchExistingActivities([statement], [storedSibling]);
    expect(report.matches).toEqual([{ kind: 'existing', existingId: 'sibling' }]);

    const storedOrphan = stored('orphan', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: '',
      assetId: '',
      sourceTicker: 'SYNA',
      sourceTickerSource: 'inferred',
    });
    expect(matchExistingActivities([statement], [storedOrphan]).matches).toEqual([
      { kind: 'existing-unlinked', existingId: 'orphan' },
    ]);
  });

  it('keeps an owned conflicting sourceTicker authoritative on the same symbol', () => {
    const statement = draft({
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNB',
      sourceTicker: 'SYNB',
    });
    const owned = stored('owned', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNB',
      sourceTicker: 'SYNA',
      sourceTickerSource: 'owned',
    });
    expect(matchExistingActivities([statement], [owned]).matches[0]?.kind).toBe('new');
  });

  it('allows an inferred equal sourceTicker to enable pass-3 cross-symbol matching', () => {
    const statement = draft({
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNNEW',
      sourceTicker: 'SYNA',
    });
    const oldCopy = stored('old-copy', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNOLD',
      sourceTicker: 'SYNA',
      sourceTickerSource: 'inferred',
    });
    const report = matchExistingActivities([statement], [oldCopy]);
    expect(report.matches).toEqual([{ kind: 'existing', existingId: 'old-copy' }]);
  });

  it('does not let an inferred conflicting ticker exclude same-symbol extra copies', () => {
    const statement = draft({
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNB',
      sourceTicker: 'SYNB',
    });
    const matched = stored('matched', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNB',
      sourceTicker: 'SYNB',
      sourceTickerSource: 'owned',
    });
    const inferredExtra = stored('inferred-extra', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNB',
      sourceTicker: 'SYNA',
      sourceTickerSource: 'inferred',
    });
    const ownedExtra = stored('owned-extra', {
      activityType: 'BUY',
      quantity: '3',
      unitPrice: '41.37',
      amount: '124.11',
      assetSymbol: 'SYNB',
      sourceTicker: 'SYNOWN',
      sourceTickerSource: 'owned',
    });
    const report = matchExistingActivities([statement], [matched, inferredExtra, ownedExtra]);
    expect(report.matches).toEqual([{ kind: 'existing', existingId: 'matched' }]);
    expect(report.extraCopies.map((e) => e.id)).toEqual(['inferred-extra']);
  });

  it('uses voided activities to suppress re-import but keeps them out of extraCopies', () => {
    const voided = stored('voided', { status: 'VOID' });
    const report = matchExistingActivities([draft()], [voided]);
    expect(report.matches).toEqual([{ kind: 'existing', existingId: 'voided' }]);
    expect(report.extraCopies).toEqual([]);

    const active = stored('active');
    const extraVoid = stored('extra-void', { status: 'VOID' });
    const extra = matchExistingActivities([draft()], [active, extraVoid]);
    expect(extra.matches).toEqual([{ kind: 'existing', existingId: 'active' }]);
    expect(extra.extraCopies).toEqual([]);
  });
});

describe('matchableFromDraft', () => {
  const base: ActivityDraft = {
    schemaVersion: 'revolut-investment-csv:v1',
    date: '2024-01-02T10:00:00Z',
    sourceType: 'BUY - MARKET',
    activityType: 'BUY',
    ticker: 'SYNA',
    quantity: '1',
    unitPrice: { currency: 'EUR', amount: '10' },
    totalAmount: { currency: 'EUR', amount: '10' },
    currency: 'EUR',
    fxRate: '1',
    rawSignedAmount: '-10',
  };

  it('includes sourceTicker and resolved symbol for asset-backed drafts', () => {
    expect(matchableFromDraft(base, 'SYNA.AS')).toMatchObject({
      assetSymbol: 'SYNA.AS',
      sourceTicker: 'SYNA',
    });
    expect(matchableFromDraft({ ...base, ticker: ' syna ' }, 'SYNA.AS').sourceTicker).toBe('SYNA');
  });

  it('treats a ticker-bearing credit as cash with no asset identity', () => {
    const credit = matchableFromDraft(
      {
        ...base,
        activityType: 'CREDIT',
        subtype: 'FEE_REFUND',
        ticker: 'SYNA',
        quantity: undefined,
      },
      'SYNA.AS',
    );
    expect(credit.assetSymbol).toBeUndefined();
    expect(credit.sourceTicker).toBeUndefined();
  });
});
