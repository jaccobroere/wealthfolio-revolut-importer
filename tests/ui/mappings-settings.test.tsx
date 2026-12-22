/**
 * @vitest-environment jsdom
 */
import './setup';

import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Account, ImportMappingData, SymbolSearchResult } from '@wealthfolio/addon-sdk';

import { ImporterPage } from '../../src/pages/importer-page';
import {
  DEFAULT_SEARCH_RESULTS,
  GOOD_CSV,
  cleanupUi,
  createAddonContext,
  installFileReaderMock,
} from './helpers';
import { createFakeHost, deferred, type FakeHostOptions } from '../wealthfolio/fake-host';
import { readMappingAliases } from '../../src/wealthfolio/symbol-mappings';

const LOCATION = { pathname: '/addons/revolut-importer', search: '', hash: '', params: {} };

const CASH_ONLY_CSV = `Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate
2024-01-01T10:00:00.000000Z,,CASH TOP-UP,,,EUR 100.00,EUR,1.0000
`;

const TICKER_CREDIT_CSV = `Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate
2024-01-01T10:00:00.000000Z,SYNA,COMMISSION REFUND,,,EUR 1.50,EUR,1.0000
`;

function account(id: string, name: string): Account {
  return {
    id,
    name,
    accountType: 'SECURITIES',
    balance: 0,
    currency: 'EUR',
    isDefault: id === 'acct-1',
    isActive: true,
    isArchived: false,
    trackingMode: 'TRANSACTIONS',
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as Account;
}

const ACCOUNTS = [account('acct-1', 'Revolut One'), account('acct-2', 'Revolut Two')];

function mappingDoc(
  accountId: string,
  symbolMappings: Record<string, string>,
  fieldMappings: Record<string, string | string[]> = {},
): ImportMappingData {
  return {
    accountId,
    fieldMappings,
    activityMappings: {},
    accountMappings: {},
    symbolMappings,
  };
}

function result(
  symbol: string,
  exchangeMic: string,
  currency: string,
  shortName = 'Synthetic Fund',
  canonicalSymbol?: string,
): SymbolSearchResult {
  return {
    symbol,
    canonicalSymbol: canonicalSymbol ?? symbol.split('.')[0],
    exchange: exchangeMic,
    exchangeName: exchangeMic,
    exchangeMic,
    canonicalExchangeMic: exchangeMic,
    currency,
    longName: shortName,
    shortName,
    quoteType: 'ETF',
    providerId: 'YAHOO',
    providerSymbol: symbol,
  } as unknown as SymbolSearchResult;
}

const SYNA_OLD = JSON.stringify({
  symbol: 'SYNOLD',
  exchangeMic: 'XAMS',
  providerId: 'YAHOO',
  quoteCcy: 'EUR',
  instrumentType: 'ETF',
  providerSymbol: 'SYNOLD.AS',
});
const MSFT_SAVED = JSON.stringify({
  symbol: 'MSFT',
  exchangeMic: 'XNAS',
  providerId: 'YAHOO',
  quoteCcy: 'USD',
  instrumentType: 'EQUITY',
  providerSymbol: 'MSFT',
});

async function openPanel() {
  fireEvent.click(await screen.findByTestId('mappings-settings-toggle'));
  return screen.findByTestId('mappings-settings-panel');
}

async function selectPanelAccount(accountId: string) {
  const select = await screen.findByLabelText('Account for mappings');
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.change(select, { target: { value: accountId } });
}

describe('Mappings & settings panel', () => {
  afterEach(() => cleanupUi());

  it('is available before upload, lists remembered mappings with all fields, and is account-scoped', async () => {
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::SYNA': JSON.stringify({
            symbol: 'SYNNEW',
            exchangeMic: 'XNAS',
            quoteCcy: 'USD',
            instrumentType: 'EQUITY',
            providerSymbol: 'SYNNEW',
          }),
          'degiro-importer::SYNA': JSON.stringify({ symbol: 'FOREIGN' }),
        }),
        'acct-2': mappingDoc('acct-2', {
          'revolut-importer::SYNB': JSON.stringify({
            symbol: 'SYNOTHER',
            exchangeMic: 'XLON',
            quoteCcy: 'GBP',
            instrumentType: 'ETF',
            providerSymbol: 'SYNOTHER.L',
          }),
        }),
      },
    });
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);

    const toggle = await screen.findByTestId('mappings-settings-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const panel = await openPanel();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAttribute('aria-controls', 'revolut-mappings-settings-panel');
    expect(panel).toHaveAttribute('role', 'region');
    expect(panel).toHaveAttribute('aria-labelledby', 'revolut-mappings-settings-heading');
    expect(panel).toHaveFocus();

    await selectPanelAccount('acct-1');

    const row = await screen.findByTestId('saved-mapping-SYNA');
    expect(row.textContent).toContain('SYNA');
    expect(row.textContent).toContain('SYNNEW');
    expect(row.textContent).toContain('Exchange MIC: XNAS');
    expect(row.textContent).toContain('Quote currency: USD');
    expect(row.textContent).toContain('Instrument type: EQUITY');
    expect(row.textContent).toContain('Provider symbol: SYNNEW');
    expect(screen.queryByTestId('saved-mapping-degiro-importer::SYNA')).not.toBeInTheDocument();

    await selectPanelAccount('acct-2');
    await screen.findByTestId('saved-mapping-SYNB');
    expect(screen.queryByTestId('saved-mapping-SYNA')).not.toBeInTheDocument();
    expect(screen.getByTestId('saved-mapping-SYNB').textContent).toContain('XLON');
  });

  it('shows account loading, error with Retry, and empty states', async () => {
    const options: FakeHostOptions = { accounts: ACCOUNTS, accountsError: new Error('boom') };
    const host = createFakeHost(options);
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();

    const select = await screen.findByLabelText('Account for mappings');
    await waitFor(() => expect(screen.getByText(/Failed to load accounts/)).toBeInTheDocument());
    expect(select).toHaveValue('');
    options.accountsError = undefined;
    fireEvent.click(screen.getByTestId('revolut-account-select-panel-retry'));
    await waitFor(() => expect(select).toBeEnabled());
    expect(screen.queryByText(/Failed to load accounts/)).not.toBeInTheDocument();
    expect(within(select).getByText('Revolut One (EUR)')).toBeInTheDocument();
  });

  it('shows an account-loading state while the host accounts call is pending', async () => {
    const host = createFakeHost({ accounts: ACCOUNTS });
    const pending = deferred<Account[]>();
    (host.api.accounts as unknown as { getAll: () => Promise<Account[]> }).getAll = () =>
      pending.promise;
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    const select = await screen.findByLabelText('Account for mappings');
    expect(select).toBeDisabled();
    expect(screen.getAllByText('Loading accounts…').length).toBeGreaterThan(0);
    pending.resolve(ACCOUNTS);
    await waitFor(() => expect(select).toBeEnabled());
  });

  it('shows mapping-load error with Retry and recovers', async () => {
    const options: FakeHostOptions = {
      accounts: ACCOUNTS,
      getImportMappingError: new Error('mapping read failed'),
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::SYNA': SYNA_OLD,
        }),
      },
    };
    const host = createFakeHost(options);
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    await selectPanelAccount('acct-1');

    expect(await screen.findByTestId('mappings-load-error')).toBeInTheDocument();
    options.getImportMappingError = undefined;
    fireEvent.click(screen.getByTestId('retry-mappings-load'));
    await waitFor(() => expect(screen.queryByTestId('mappings-load-error')).toBeNull());
    expect(await screen.findByTestId('saved-mapping-SYNA')).toBeInTheDocument();
  });

  it('changes a saved mapping via broad search, preserves others, and shows ranking badges', async () => {
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc(
          'acct-1',
          {
            'revolut-importer::SYNA': SYNA_OLD,
            'revolut-importer::MSFT': MSFT_SAVED,
            'degiro-importer::SYNA': JSON.stringify({ symbol: 'FOREIGN' }),
          },
          { other: 'keep' },
        ),
      },
      searchResults: {
        SYNA: [
          result('SYNNEW', 'XNAS', 'USD', 'New Name', 'SYNA'),
          result('OTHER', 'XLON', 'GBP', 'Different Fund', 'OTHER'),
        ],
      },
    });
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    await selectPanelAccount('acct-1');
    await screen.findByTestId('saved-mapping-SYNA');

    fireEvent.click(screen.getByTestId('change-saved-mapping-SYNA'));
    const first = await screen.findByTestId('saved-mapping-result-SYNA-0');
    expect(first.textContent).toContain('SYNNEW');
    // A different instrument is visibly marked.
    expect(screen.getByText('Other instrument?')).toBeInTheDocument();
    expect(screen.getByText('Same instrument')).toBeInTheDocument();
    expect(screen.getByText('Preferred exchange')).toBeInTheDocument();
    expect(screen.getByLabelText('Search replacement for SYNA')).toBeInTheDocument();

    fireEvent.click(first);
    await waitFor(() => {
      const saved = host.mappingDocs['acct-1']?.symbolMappings['revolut-importer::SYNA'] ?? '';
      expect(saved).toContain('SYNNEW');
      expect(saved).toContain('XNAS');
      expect(saved).toContain('USD');
    });
    expect(host.mappingDocs['acct-1']?.symbolMappings['revolut-importer::MSFT']).toBe(MSFT_SAVED);
    expect(host.mappingDocs['acct-1']?.symbolMappings['degiro-importer::SYNA']).toContain(
      'FOREIGN',
    );
    expect(host.mappingDocs['acct-1']?.fieldMappings.other).toBe('keep');
    expect(
      readMappingAliases(host.mappingDocs['acct-1']!)
        .get('SYNA')
        ?.map((a) => a.symbol),
    ).toEqual(['SYNOLD']);
    await waitFor(() => expect(screen.queryByTestId('saved-mapping-query-SYNA')).toBeNull());
  });

  it('removes an individual saved mapping after inline confirmation/cancel', async () => {
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::SYNA': SYNA_OLD,
          'revolut-importer::MSFT': MSFT_SAVED,
          'degiro-importer::SYNA': JSON.stringify({ symbol: 'FOREIGN' }),
        }),
      },
    });
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    await selectPanelAccount('acct-1');
    await screen.findByTestId('saved-mapping-SYNA');

    fireEvent.click(screen.getByTestId('remove-saved-mapping-SYNA'));
    fireEvent.click(await screen.findByTestId('cancel-remove-saved-mapping-SYNA'));
    expect(screen.getByTestId('saved-mapping-SYNA')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('remove-saved-mapping-SYNA')).toHaveFocus());

    fireEvent.click(screen.getByTestId('remove-saved-mapping-SYNA'));
    fireEvent.click(await screen.findByTestId('confirm-remove-saved-mapping-SYNA'));
    await waitFor(() => expect(screen.queryByTestId('saved-mapping-SYNA')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('mappings-settings-panel')).toHaveFocus());
    const doc = host.mappingDocs['acct-1']!;
    expect(doc.symbolMappings['revolut-importer::SYNA']).toBeUndefined();
    expect(doc.symbolMappings['revolut-importer::MSFT']).toBe(MSFT_SAVED);
    expect(doc.symbolMappings['degiro-importer::SYNA']).toContain('FOREIGN');
    expect(
      readMappingAliases(doc)
        .get('SYNA')
        ?.map((a) => a.symbol),
    ).toEqual(['SYNOLD']);
  });

  it('disables preferred exchanges without an account and retries a failed save', async () => {
    const options: FakeHostOptions = {
      accounts: ACCOUNTS,
      importMappings: { 'acct-1': mappingDoc('acct-1', {}) },
      saveImportMappingError: new Error('write failed'),
    };
    const host = createFakeHost(options);
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    expect(screen.getByTestId('preferred-exchanges-guidance')).toBeInTheDocument();
    expect(screen.getByTestId('preferred-exchanges')).toBeDisabled();

    await selectPanelAccount('acct-1');
    const input = await screen.findByTestId('preferred-exchanges');
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: 'XETR, XAMS' } });
    fireEvent.click(screen.getByTestId('save-preferred-exchanges'));
    expect(await screen.findByTestId('mapping-persist-error')).toBeInTheDocument();
    expect(host.mappingDocs['acct-1']?.fieldMappings['revolut-importer::preferredExchanges']).toBe(
      undefined,
    );
    expect(screen.getByTestId('preferred-exchanges')).toHaveValue('XETR, XAMS');
    expect(screen.getByTestId('save-preferred-exchanges')).toBeEnabled();

    options.saveImportMappingError = undefined;
    fireEvent.click(screen.getByTestId('save-preferred-exchanges'));
    await waitFor(() => {
      expect(
        host.mappingDocs['acct-1']?.fieldMappings['revolut-importer::preferredExchanges'],
      ).toEqual(['XETR', 'XAMS']);
    });
    await waitFor(() => expect(screen.queryByTestId('mapping-persist-error')).toBeNull());
  });

  it('forgets all mappings with a count confirmation, preserving other importers and preferences', async () => {
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc(
          'acct-1',
          {
            'revolut-importer::SYNA': SYNA_OLD,
            'revolut-importer::MSFT': MSFT_SAVED,
            'degiro-importer::SYNA': JSON.stringify({ symbol: 'FOREIGN' }),
          },
          {
            'revolut-importer::preferredExchanges': ['XETR', 'XAMS'],
            other: 'keep',
          },
        ),
      },
    });
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    await selectPanelAccount('acct-1');
    await screen.findByTestId('saved-mapping-SYNA');

    fireEvent.click(await screen.findByTestId('forget-all-mappings'));
    expect(await screen.findByText(/Forget all 2 remembered mappings/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('confirm-forget-all-mappings'));

    await waitFor(() => {
      const doc = host.mappingDocs['acct-1']!;
      expect(Object.keys(doc.symbolMappings)).toEqual(['degiro-importer::SYNA']);
      expect(doc.fieldMappings['revolut-importer::preferredExchanges']).toEqual(['XETR', 'XAMS']);
      expect(doc.fieldMappings.other).toBe('keep');
      expect(readMappingAliases(doc).size).toBe(0);
    });
    await waitFor(() => expect(screen.queryByTestId('saved-mapping-SYNA')).toBeNull());
  });

  it('runs a custom query fresh without reusing an old anchor and surfaces errors', async () => {
    const calls: string[] = [];
    let slow = deferred<SymbolSearchResult[]>();
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::SYNA': SYNA_OLD,
        }),
      },
      searchTickerHandler: (query) => {
        calls.push(query);
        if (query === 'SYNA') {
          return Promise.resolve([result('SYNA.AS', 'XAMS', 'EUR', 'Old Instrument', 'SYNA')]);
        }
        if (query === 'SYNA.MI') {
          return Promise.resolve([result('SYNA.MI', 'XMIL', 'EUR', 'Different Name', 'SYNA')]);
        }
        if (query === 'SLOW') return slow.promise;
        if (query === 'BAD') return Promise.reject(new Error('search failed'));
        return Promise.resolve([]);
      },
    });
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    await selectPanelAccount('acct-1');
    await screen.findByTestId('saved-mapping-SYNA');

    fireEvent.click(screen.getByTestId('change-saved-mapping-SYNA'));
    await screen.findByTestId('saved-mapping-result-SYNA-0');
    expect(screen.getByTestId('saved-mapping-result-SYNA-0').textContent).toContain(
      'Same instrument',
    );

    const queryInput = screen.getByTestId('saved-mapping-query-SYNA');
    fireEvent.change(queryInput, { target: { value: 'SYNA.MI' } });
    const callsBefore = calls.length;
    fireEvent.click(screen.getByTestId('saved-mapping-search-SYNA'));
    await waitFor(() => {
      expect(calls.slice(callsBefore)).toEqual(['SYNA.MI']);
      expect(screen.getByTestId('saved-mapping-result-SYNA-0').textContent).toContain('SYNA.MI');
    });
    // Without the old anchor, the ticker root still matches the instrument.
    expect(screen.getByTestId('saved-mapping-result-SYNA-0').textContent).toContain(
      'Same instrument',
    );
    expect(screen.getByTestId('saved-mapping-result-SYNA-0').textContent).not.toContain(
      'Other instrument?',
    );

    // Submitting disabled while searching, and stale results clear immediately.
    fireEvent.change(screen.getByTestId('saved-mapping-query-SYNA'), {
      target: { value: 'SLOW' },
    });
    fireEvent.click(screen.getByTestId('saved-mapping-search-SYNA'));
    await waitFor(() => {
      expect(screen.getByTestId('saved-mapping-search-SYNA')).toBeDisabled();
      expect(screen.queryByTestId('saved-mapping-result-SYNA-0')).toBeNull();
    });
    slow.resolve([result('SLOW.AS', 'XAMS', 'EUR', 'Slow', 'SLOW')]);
    await screen.findByText('SLOW.AS');

    // A failing custom search surfaces an error.
    slow = deferred<SymbolSearchResult[]>();
    fireEvent.change(screen.getByTestId('saved-mapping-query-SYNA'), {
      target: { value: 'BAD' },
    });
    fireEvent.click(screen.getByTestId('saved-mapping-search-SYNA'));
    expect(await screen.findByTestId('saved-mapping-error-SYNA')).toBeInTheDocument();
  });

  it('ignores out-of-order search responses using request sequencing', async () => {
    const pending: ReturnType<typeof deferred<SymbolSearchResult[]>>[] = [];
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::SYNA': SYNA_OLD,
        }),
      },
      searchTickerHandler: (query) => {
        if (query === 'SYNA') {
          const d = deferred<SymbolSearchResult[]>();
          pending.push(d);
          return d.promise;
        }
        return Promise.resolve([]);
      },
    });
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    await selectPanelAccount('acct-1');
    await screen.findByTestId('saved-mapping-SYNA');

    fireEvent.click(screen.getByTestId('change-saved-mapping-SYNA'));
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.click(screen.getByTestId('cancel-change-saved-mapping-SYNA'));
    fireEvent.click(screen.getByTestId('change-saved-mapping-SYNA'));
    await waitFor(() => expect(pending).toHaveLength(2));

    // Second request resolves first with the fresh result.
    pending[1]!.resolve([result('FRESH.AS', 'XAMS', 'EUR', 'Fresh', 'FRESH')]);
    await waitFor(() =>
      expect(screen.getByTestId('saved-mapping-result-SYNA-0').textContent).toContain('FRESH.AS'),
    );
    // First request resolves later with stale data and must not overwrite.
    pending[0]!.resolve([result('STALE.AS', 'XAMS', 'EUR', 'Stale', 'STALE')]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.getByTestId('saved-mapping-result-SYNA-0').textContent).toContain('FRESH.AS');
    expect(screen.queryByText(/STALE\.AS/)).toBeNull();
  });

  it('ignores late searches and mutations after switching accounts', async () => {
    const pending = deferred<SymbolSearchResult[]>();
    const savePending = deferred<ImportMappingData>();
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::SYNA': SYNA_OLD,
        }),
        'acct-2': mappingDoc('acct-2', {
          'revolut-importer::MSFT': MSFT_SAVED,
        }),
      },
      searchTickerHandler: (query) => {
        if (query === 'SYNA') return pending.promise;
        if (query === 'MSFT') {
          return Promise.resolve([result('MSFT', 'XNAS', 'USD', 'Microsoft', 'MSFT')]);
        }
        return Promise.resolve([]);
      },
    });
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    await selectPanelAccount('acct-1');
    await screen.findByTestId('saved-mapping-SYNA');

    fireEvent.click(screen.getByTestId('change-saved-mapping-SYNA'));
    await waitFor(() => expect(screen.getByTestId('saved-mapping-query-SYNA')).toBeInTheDocument());

    await selectPanelAccount('acct-2');
    await screen.findByTestId('saved-mapping-MSFT');
    expect(screen.queryByTestId('saved-mapping-SYNA')).not.toBeInTheDocument();

    pending.resolve([result('STALE.AS', 'XAMS', 'EUR', 'Stale', 'STALE')]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.getByTestId('saved-mapping-MSFT')).toBeInTheDocument();
    expect(screen.queryByText(/STALE\.AS/)).toBeNull();

    // Start a persistence mutation on acct-2, switch back to acct-1 while it is
    // in flight, then let the old save finish; the UI must keep acct-1's data.
    let saveStarted = false;
    const originalSave = host.api.activities.saveImportMapping;
    (
      host.api.activities as unknown as {
        saveImportMapping: (mapping: ImportMappingData) => Promise<ImportMappingData>;
      }
    ).saveImportMapping = () => {
      saveStarted = true;
      return savePending.promise;
    };
    fireEvent.click(screen.getByTestId('change-saved-mapping-MSFT'));
    const replacement = await screen.findByTestId('saved-mapping-result-MSFT-0');
    fireEvent.click(replacement);
    await waitFor(() => expect(saveStarted).toBe(true));
    await selectPanelAccount('acct-1');
    await screen.findByTestId('saved-mapping-SYNA');
    savePending.resolve(
      mappingDoc('acct-2', {
        'revolut-importer::MSFT': JSON.stringify({ symbol: 'MSFTNEW', exchangeMic: 'XNAS' }),
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.getByTestId('saved-mapping-SYNA')).toBeInTheDocument();
    expect(screen.queryByTestId('saved-mapping-MSFT')).not.toBeInTheDocument();
    void originalSave;
  });

  it('keeps panel mappings in sync with the wizard for current statement tickers', async () => {
    const savedAapl = JSON.stringify({
      symbol: 'AAPL',
      exchangeMic: 'XNAS',
      providerId: 'wf-aapl',
      quoteCcy: 'USD',
      instrumentType: 'EQUITY',
      providerSymbol: 'AAPL',
    });
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::AAPL': savedAapl,
        }),
      },
      searchResults: {
        ...DEFAULT_SEARCH_RESULTS,
        'AAPL.L': [
          {
            symbol: 'AAPL.L',
            canonicalSymbol: 'AAPL',
            exchangeName: 'London',
            exchange: 'LSE',
            exchangeMic: 'XLON',
            canonicalExchangeMic: 'XLON',
            providerId: 'YAHOO',
            providerSymbol: 'AAPL.L',
            currency: 'GBp',
            shortName: 'Apple Inc.',
            quoteType: 'EQUITY',
          } as unknown as SymbolSearchResult,
        ],
      },
    });
    const { restore } = installFileReaderMock(GOOD_CSV);
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    try {
      fireEvent.change(await screen.findByLabelText('Revolut CSV file'), {
        target: { files: [new File([GOOD_CSV], 'synthetic.csv', { type: 'text/csv' })] },
      });
      const mappingSelect = await screen.findByLabelText('Destination account');
      expect(mappingSelect).toHaveAttribute('id', 'revolut-account-select-mapping');
      await waitFor(() => expect(mappingSelect).toBeEnabled());
      fireEvent.change(mappingSelect, { target: { value: 'acct-1' } });
      await waitFor(() => expect(screen.getByTestId('mapping-continue')).toBeEnabled());
      expect(screen.getByTestId('ticker-row-AAPL').textContent).toContain('Resolved → AAPL');

      fireEvent.click(screen.getByTestId('manage-mappings-settings'));
      const panel = await screen.findByTestId('mappings-settings-panel');
      expect(panel).toHaveFocus();
      const panelSelect = await screen.findByLabelText('Account for mappings');
      expect(panelSelect).toHaveAttribute('id', 'revolut-account-select-panel');
      expect(panelSelect).toHaveAttribute('aria-label', 'Account for mappings');
      await screen.findByTestId('saved-mapping-AAPL');
      fireEvent.click(screen.getByTestId('change-saved-mapping-AAPL'));
      await screen.findByTestId('saved-mapping-result-AAPL-0');
      fireEvent.change(screen.getByTestId('saved-mapping-query-AAPL'), {
        target: { value: 'AAPL.L' },
      });
      fireEvent.click(screen.getByTestId('saved-mapping-search-AAPL'));
      const london = await screen.findByTestId('saved-mapping-result-AAPL-0');
      expect(london.textContent).toContain('AAPL.L');
      fireEvent.click(london);

      await waitFor(() => {
        expect(host.mappingDocs['acct-1']?.symbolMappings['revolut-importer::AAPL']).toContain(
          'XLON',
        );
        expect(screen.getByTestId('ticker-row-AAPL').textContent).toContain('XLON');
      });
      expect(screen.getByTestId('mapping-continue')).toBeEnabled();
    } finally {
      restore();
    }
  });

  it('returns a current-statement ticker to pending and blocks Continue when removed', async () => {
    const savedAapl = JSON.stringify({
      symbol: 'AAPL',
      exchangeMic: 'XNAS',
      providerId: 'wf-aapl',
      quoteCcy: 'USD',
      instrumentType: 'EQUITY',
      providerSymbol: 'AAPL',
    });
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::AAPL': savedAapl,
        }),
      },
      searchResults: DEFAULT_SEARCH_RESULTS,
    });
    const { restore } = installFileReaderMock(GOOD_CSV);
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    try {
      fireEvent.change(await screen.findByLabelText('Revolut CSV file'), {
        target: { files: [new File([GOOD_CSV], 'synthetic.csv', { type: 'text/csv' })] },
      });
      const mappingSelect = await screen.findByLabelText('Destination account');
      await waitFor(() => expect(mappingSelect).toBeEnabled());
      fireEvent.change(mappingSelect, { target: { value: 'acct-1' } });
      await waitFor(() => expect(screen.getByTestId('mapping-continue')).toBeEnabled());

      await openPanel();
      await screen.findByTestId('saved-mapping-AAPL');
      fireEvent.click(screen.getByTestId('remove-saved-mapping-AAPL'));
      fireEvent.click(await screen.findByTestId('confirm-remove-saved-mapping-AAPL'));

      await waitFor(() => {
        expect(screen.getByTestId('mapping-continue')).toBeDisabled();
        expect(screen.getByTestId('ticker-row-AAPL').textContent).not.toContain('Resolved →');
      });
    } finally {
      restore();
    }
  });

  it('supports cash-only uploads and ticker-bearing credits with no mapping required', async () => {
    for (const csv of [CASH_ONLY_CSV, TICKER_CREDIT_CSV]) {
      cleanupUi();
      const host = createFakeHost({ accounts: ACCOUNTS, searchResults: DEFAULT_SEARCH_RESULTS });
      const { restore } = installFileReaderMock(csv);
      try {
        render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
        fireEvent.change(await screen.findByLabelText('Revolut CSV file'), {
          target: { files: [new File([csv], 'synthetic.csv', { type: 'text/csv' })] },
        });
        await screen.findByTestId('mapping-continue');
        expect(screen.getByText(/only cash movements\. Nothing to map/)).toBeInTheDocument();
        expect(screen.queryByTestId('ticker-row-SYNA')).not.toBeInTheDocument();

        // The settings panel remains reachable and account selection is independent.
        await openPanel();
        await selectPanelAccount('acct-1');
        await waitFor(() => expect(screen.getByTestId('mapping-continue')).toBeEnabled());
      } finally {
        restore();
      }
    }
  });

  it('shows a ticker-bearing credit as Cash in the review table', async () => {
    const host = createFakeHost({ accounts: ACCOUNTS });
    const { restore } = installFileReaderMock(TICKER_CREDIT_CSV);
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    try {
      fireEvent.change(await screen.findByLabelText('Revolut CSV file'), {
        target: { files: [new File([TICKER_CREDIT_CSV], 'synthetic.csv', { type: 'text/csv' })] },
      });
      const mappingSelect = await screen.findByLabelText('Destination account');
      await waitFor(() => expect(mappingSelect).toBeEnabled());
      fireEvent.change(mappingSelect, { target: { value: 'acct-1' } });
      await waitFor(() => expect(screen.getByTestId('mapping-continue')).toBeEnabled());
      fireEvent.click(screen.getByTestId('mapping-continue'));
      await screen.findByTestId('review-continue');
      expect(screen.getByText('Cash')).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  it('clears old account data synchronously on account switch and does not steal focus', async () => {
    const options: FakeHostOptions = {
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc(
          'acct-1',
          {
            'revolut-importer::SYNA': SYNA_OLD,
          },
          { 'revolut-importer::preferredExchanges': ['XETR'] },
        ),
        'acct-2': mappingDoc(
          'acct-2',
          {
            'revolut-importer::MSFT': MSFT_SAVED,
          },
          { 'revolut-importer::preferredExchanges': ['XPAR'] },
        ),
      },
    };
    const host = createFakeHost(options);
    const originalGetMapping = host.api.activities.getImportMapping;
    const acct2Pending = deferred<ImportMappingData>();
    (
      host.api.activities as unknown as {
        getImportMapping: (accountId: string, contextKind?: string) => Promise<ImportMappingData>;
      }
    ).getImportMapping = (accountId: string, contextKind?: string) =>
      accountId === 'acct-2' ? acct2Pending.promise : originalGetMapping(accountId, contextKind);

    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    const panel = await openPanel();
    await selectPanelAccount('acct-1');
    await screen.findByTestId('saved-mapping-SYNA');
    const preferred = await screen.findByTestId('preferred-exchanges');
    await waitFor(() => expect(preferred).toHaveValue('XETR'));

    const select = await screen.findByLabelText('Account for mappings');
    select.focus();
    fireEvent.change(select, { target: { value: 'acct-2' } });

    // Old account data must disappear immediately, before the new load resolves.
    await waitFor(() => expect(screen.queryByTestId('saved-mapping-SYNA')).toBeNull());
    expect(screen.getByText(/Loading remembered mappings/)).toBeInTheDocument();
    expect(screen.getByTestId('preferred-exchanges')).toBeDisabled();
    expect(screen.getByTestId('mappings-settings-panel')).toBe(panel);
    expect(select).toHaveFocus();

    acct2Pending.resolve(
      mappingDoc(
        'acct-2',
        { 'revolut-importer::MSFT': MSFT_SAVED },
        { 'revolut-importer::preferredExchanges': ['XPAR'] },
      ),
    );
    await screen.findByTestId('saved-mapping-MSFT');
    await waitFor(() => expect(screen.getByTestId('preferred-exchanges')).toHaveValue('XPAR'));
    expect(screen.queryByTestId('saved-mapping-SYNA')).toBeNull();
  });

  it('guards replacement selection against double clicks and disables the editor while saving', async () => {
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::SYNA': SYNA_OLD,
        }),
      },
      searchResults: {
        SYNA: [result('SYNNEW', 'XNAS', 'USD', 'New Name', 'SYNA')],
      },
    });
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    await selectPanelAccount('acct-1');
    await screen.findByTestId('saved-mapping-SYNA');
    fireEvent.click(screen.getByTestId('change-saved-mapping-SYNA'));
    const replacement = await screen.findByTestId('saved-mapping-result-SYNA-0');

    const savePending = deferred<ImportMappingData>();
    let saveCalls = 0;
    (
      host.api.activities as unknown as {
        saveImportMapping: (mapping: ImportMappingData) => Promise<ImportMappingData>;
      }
    ).saveImportMapping = () => {
      saveCalls++;
      return savePending.promise;
    };

    fireEvent.click(replacement);
    fireEvent.click(replacement);
    await waitFor(() => expect(saveCalls).toBe(1));
    expect(screen.getByTestId('saved-mapping-result-SYNA-0')).toBeDisabled();
    expect(screen.getByTestId('saved-mapping-query-SYNA')).toBeDisabled();
    expect(screen.getByTestId('cancel-change-saved-mapping-SYNA')).toBeDisabled();

    const saved = mappingDoc('acct-1', {
      'revolut-importer::SYNA': JSON.stringify({
        symbol: 'SYNNEW',
        exchangeMic: 'XNAS',
        providerId: 'YAHOO',
        quoteCcy: 'USD',
        instrumentType: 'ETF',
        providerSymbol: 'SYNNEW',
      }),
    });
    savePending.resolve(saved);
    await waitFor(() => expect(screen.queryByTestId('saved-mapping-editor-SYNA')).toBeNull());
    expect(saveCalls).toBe(1);
  });

  it('closes the editor with sequence-cleared search and preserves wizard custom-search anchor', async () => {
    const pending: ReturnType<typeof deferred<SymbolSearchResult[]>>[] = [];
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::SYNA': SYNA_OLD,
        }),
      },
      searchTickerHandler: (query) => {
        if (query === 'SYNA') {
          const d = deferred<SymbolSearchResult[]>();
          pending.push(d);
          return d.promise;
        }
        return Promise.resolve([]);
      },
    });
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    await openPanel();
    await selectPanelAccount('acct-1');
    await screen.findByTestId('saved-mapping-SYNA');
    const change = screen.getByTestId('change-saved-mapping-SYNA');
    expect(change).toHaveAttribute('aria-controls', 'saved-mapping-editor-SYNA');
    fireEvent.click(change);
    await waitFor(() => expect(pending).toHaveLength(1));
    await screen.findByTestId('saved-mapping-editor-SYNA');
    fireEvent.click(screen.getByTestId('cancel-change-saved-mapping-SYNA'));
    await waitFor(() => expect(change).toHaveFocus());
    expect(screen.queryByTestId('saved-mapping-editor-SYNA')).not.toBeInTheDocument();

    // Late response for the closed editor must not populate hidden state.
    pending[0]!.resolve([result('STALE.AS', 'XAMS', 'EUR', 'Stale', 'STALE')]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.queryByText(/STALE\.AS/)).toBeNull();

    // Reopen: a fresh request is in flight; the old response did not leak.
    fireEvent.click(change);
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(screen.getByTestId('saved-mapping-search-SYNA')).toBeDisabled();
    pending[1]!.resolve([result('FRESH.AS', 'XAMS', 'EUR', 'Fresh', 'FRESH')]);
    await screen.findByText('FRESH.AS');
  });

  it('preserves the previous anchorName for a wizard custom ticker search', async () => {
    const csv = `Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate
2024-01-02T10:00:00.000000Z,SYNA,BUY - MARKET,2,EUR 50.00,EUR 100.00,EUR,1.0000
`;
    const host = createFakeHost({
      accounts: ACCOUNTS,
      searchTickerHandler: (query) => {
        if (query === 'SYNA') {
          return Promise.resolve([result('SYNA.AS', 'XAMS', 'EUR', 'Old Instrument', 'SYNA')]);
        }
        if (query === 'SYNA.CUSTOM') {
          return Promise.resolve([result('SYNA.CUSTOM', 'XMIL', 'EUR', 'Different Name', 'SYNA')]);
        }
        return Promise.resolve([]);
      },
    });
    const { restore } = installFileReaderMock(csv);
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    try {
      fireEvent.change(await screen.findByLabelText('Revolut CSV file'), {
        target: { files: [new File([csv], 'synthetic.csv', { type: 'text/csv' })] },
      });
      const mappingSelect = await screen.findByLabelText('Destination account');
      await waitFor(() => expect(mappingSelect).toBeEnabled());
      fireEvent.change(mappingSelect, { target: { value: 'acct-1' } });
      await screen.findByTestId('ticker-candidate-SYNA-0');
      await waitFor(() => expect(screen.queryByText('Searching…')).toBeNull());

      fireEvent.change(screen.getByTestId('custom-query-SYNA'), {
        target: { value: 'SYNA.CUSTOM' },
      });
      fireEvent.click(screen.getByTestId('custom-search-SYNA'));
      await waitFor(() => {
        const candidate = screen.getByTestId('ticker-candidate-SYNA-0');
        expect(candidate.textContent).toContain('SYNA.CUSTOM');
        // The previous anchor name is preserved, so the differently-named
        // listing is flagged rather than treated as the same instrument via
        // ticker root.
        expect(candidate.textContent).toContain('Other instrument?');
      });
    } finally {
      restore();
    }
  });

  it('preserves ticker resolutions when navigating back from review to mapping', async () => {
    const savedAapl = JSON.stringify({
      symbol: 'AAPL',
      exchangeMic: 'XNAS',
      providerId: 'wf-aapl',
      quoteCcy: 'USD',
      instrumentType: 'EQUITY',
      providerSymbol: 'AAPL',
    });
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::AAPL': savedAapl,
        }),
      },
      searchResults: DEFAULT_SEARCH_RESULTS,
    });
    const { restore } = installFileReaderMock(GOOD_CSV);
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    try {
      fireEvent.change(await screen.findByLabelText('Revolut CSV file'), {
        target: { files: [new File([GOOD_CSV], 'synthetic.csv', { type: 'text/csv' })] },
      });
      const mappingSelect = await screen.findByLabelText('Destination account');
      await waitFor(() => expect(mappingSelect).toBeEnabled());
      fireEvent.change(mappingSelect, { target: { value: 'acct-1' } });
      await waitFor(() => expect(screen.getByTestId('mapping-continue')).toBeEnabled());
      fireEvent.click(screen.getByTestId('mapping-continue'));
      fireEvent.click(await screen.findByTestId('review-back'));

      await screen.findByTestId('ticker-row-AAPL');
      expect(screen.getByTestId('ticker-row-AAPL').textContent).toContain('Resolved → AAPL');
      expect(screen.getByTestId('mapping-continue')).toBeEnabled();
    } finally {
      restore();
    }
  });

  it('re-verifies mappings and existing activities on Review mappings after an import', async () => {
    const savedAapl = JSON.stringify({
      symbol: 'AAPL',
      exchangeMic: 'XNAS',
      providerId: 'wf-aapl',
      quoteCcy: 'USD',
      instrumentType: 'EQUITY',
      providerSymbol: 'AAPL',
    });
    const host = createFakeHost({
      accounts: ACCOUNTS,
      importMappings: {
        'acct-1': mappingDoc('acct-1', {
          'revolut-importer::AAPL': savedAapl,
        }),
      },
      searchResults: DEFAULT_SEARCH_RESULTS,
      importError: new Error('host down'),
      assets: [{ id: 'asset-aapl', symbol: 'AAPL', exchangeMic: 'XNAS' }],
    });
    const originalGetAll = host.api.activities.getAll;
    let activitiesReads = 0;
    (
      host.api.activities as unknown as {
        getAll: (accountId?: string) => Promise<unknown>;
      }
    ).getAll = (accountId?: string) => {
      activitiesReads++;
      return originalGetAll(accountId);
    };
    const { restore } = installFileReaderMock(GOOD_CSV);
    render(<ImporterPage ctx={createAddonContext(host.api)} location={LOCATION} />);
    try {
      fireEvent.change(await screen.findByLabelText('Revolut CSV file'), {
        target: { files: [new File([GOOD_CSV], 'synthetic.csv', { type: 'text/csv' })] },
      });
      const mappingSelect = await screen.findByLabelText('Destination account');
      await waitFor(() => expect(mappingSelect).toBeEnabled());
      fireEvent.change(mappingSelect, { target: { value: 'acct-1' } });
      await waitFor(() => expect(screen.getByTestId('mapping-continue')).toBeEnabled());
      fireEvent.click(screen.getByTestId('mapping-continue'));
      fireEvent.click(await screen.findByTestId('review-continue'));
      await screen.findByTestId('import-button');
      fireEvent.click(screen.getByTestId('acknowledge-checkbox'));
      fireEvent.click(screen.getByTestId('import-button'));

      const review = await screen.findByRole('button', { name: 'Review mappings' });
      const readsBefore = activitiesReads;
      fireEvent.click(review);

      await waitFor(() => {
        expect(screen.getByTestId('ticker-row-AAPL').textContent).toContain('Resolved → AAPL');
        expect(screen.getByTestId('mapping-continue')).toBeEnabled();
      });
      expect(activitiesReads).toBeGreaterThan(readsBefore);
    } finally {
      restore();
    }
  });
});
