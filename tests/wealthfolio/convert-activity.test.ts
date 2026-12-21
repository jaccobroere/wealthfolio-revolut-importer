import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { ActivityDraft } from '../../src/domain/activity-draft';
import {
  buildMetadata,
  IMPORTER_VERSION,
  toActivityImport,
} from '../../src/wealthfolio/convert-activity';
import type { PreparedDraft } from '../../src/wealthfolio/types';

describe('toActivityImport', () => {
  it('supplies the released host-required empty symbol for cash activity validation', () => {
    const draft: ActivityDraft = {
      schemaVersion: 'revolut-investment-csv:v1',
      date: '2024-01-01T10:00:00Z',
      sourceType: 'CASH TOP-UP',
      activityType: 'DEPOSIT',
      ticker: '',
      totalAmount: { currency: 'EUR', amount: '100' },
      currency: 'EUR',
      fxRate: '1',
      rawSignedAmount: '100',
    };
    const prepared: PreparedDraft = { draft, fingerprint: 'synthetic', sourceRowNumber: 2 };

    expect(toActivityImport(prepared, 'account-1')).toMatchObject({
      accountId: 'account-1',
      symbol: '',
      isDraft: true,
      isValid: true,
    });
  });

  it('treats a ticker-bearing credit as cash with an empty symbol', () => {
    const draft: ActivityDraft = {
      schemaVersion: 'revolut-investment-csv:v1',
      date: '2024-01-01T10:00:00Z',
      sourceType: 'COMMISSION REFUND',
      activityType: 'CREDIT',
      subtype: 'FEE_REFUND',
      ticker: 'SYNA',
      totalAmount: { currency: 'EUR', amount: '1.50' },
      currency: 'EUR',
      fxRate: '1',
      rawSignedAmount: '1.50',
    };
    const prepared: PreparedDraft = {
      draft,
      fingerprint: 'synthetic',
      sourceRowNumber: 2,
      asset: { symbol: 'SYNA' },
    };

    expect(toActivityImport(prepared, 'account-1')).toMatchObject({
      activityType: 'CREDIT',
      symbol: '',
    });
    expect(buildMetadata(draft, 'synthetic', 2, { symbol: 'SYNA' })).not.toHaveProperty(
      'sourceTicker',
    );
  });

  it('records the actual package/manifest version in metadata', () => {
    const packageJson = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as {
      version: string;
    };
    const manifest = JSON.parse(
      readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8'),
    ) as {
      version: string;
    };
    const draft: ActivityDraft = {
      schemaVersion: 'revolut-investment-csv:v1',
      date: '2024-01-01T10:00:00Z',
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
    const meta = buildMetadata(draft, 'synthetic', 2);
    expect(IMPORTER_VERSION).toBe(packageJson.version);
    expect(meta.importerVersion).toBe(packageJson.version);
    expect(meta.importerVersion).toBe(manifest.version);
    expect(meta.sourceTicker).toBe('SYNA');
  });
});
