/**
 * Mapping step — destination account selection + explicit ticker resolution.
 *
 * Saved mappings, search state, preferred exchanges, and persistence are
 * owned by the page controller and the always-available Mappings & settings
 * panel. This step renders ticker resolution cards and a compact settings
 * summary that opens that panel.
 *
 * Privacy: shows the normalized source ticker and the resolved canonical
 * identity only. Never displays raw rows or balances.
 */
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@wealthfolio/ui';
import { Button } from '@wealthfolio/ui';
import { Card, CardContent, CardHeader, CardTitle } from '@wealthfolio/ui';
import type { Account, SymbolSearchResult } from '@wealthfolio/addon-sdk';
import type { TickerEntry, UploadSummary } from '../state/import-state';
import { AccountSelect } from './account-select';
import { resultToIdentity, type CanonicalIdentity } from '../wealthfolio/symbol-mappings';
import { rankListings, suggestListing, type RankedListing } from '../mapping/listing-choice';

export interface MappingStepProps {
  uploadSummary: UploadSummary;
  accounts: readonly Account[];
  accountId: string | null;
  accountsLoading: boolean;
  accountsError: string | null;
  onRetryAccounts: () => void;
  onSelectAccount: (accountId: string) => void;
  tickers: Readonly<Record<string, TickerEntry>>;
  preferredExchanges: readonly string[];
  mappingsReady: boolean;
  mappingsLoading: boolean;
  mappingsLoadError: string | null;
  rememberedCount: number;
  tickerSearching: string | null;
  tickerSearchError: string | null;
  mappingPersistError: string | null;
  accepting: boolean;
  onOpenMappingsSettings: () => void;
  onResolveTicker: (ticker: string, identity: CanonicalIdentity) => Promise<void> | void;
  onForgetTicker: (ticker: string, results: SymbolSearchResult[]) => Promise<void> | void;
  onRetrySearch: (ticker: string, query?: string) => Promise<void> | void;
  onAcceptSuggested: () => Promise<void> | void;
  onContinue: () => void;
  onBack: () => void;
}

export function MappingStep({
  uploadSummary,
  accounts,
  accountId,
  accountsLoading,
  accountsError,
  onRetryAccounts,
  onSelectAccount,
  tickers,
  preferredExchanges,
  mappingsReady,
  mappingsLoading,
  mappingsLoadError,
  rememberedCount,
  tickerSearching,
  tickerSearchError,
  mappingPersistError,
  accepting,
  onOpenMappingsSettings,
  onResolveTicker,
  onForgetTicker,
  onRetrySearch,
  onAcceptSuggested,
  onContinue,
  onBack,
}: MappingStepProps) {
  function rankFor(entry: TickerEntry): RankedListing<SymbolSearchResult>[] {
    const r = entry.resolution;
    if (r.status !== 'candidates' && r.status !== 'stale') return [];
    return rankListings(r.results, {
      ...(entry.tradedCurrency ? { tradedCurrency: entry.tradedCurrency } : {}),
      ...(r.anchorName ? { anchorName: r.anchorName } : { sourceSymbol: entry.ticker }),
      preferredExchanges,
    });
  }

  const entries = Object.values(tickers);
  const unresolved = entries.filter((e) => e.resolution.status !== 'resolved');
  const canContinue = !!accountId && mappingsReady && unresolved.length === 0;

  return (
    <div className="space-y-4">
      <Card data-testid="parsed-statement-summary">
        <CardHeader>
          <CardTitle>File parsed successfully</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-muted-foreground text-sm">
            <span data-testid="parsed-row-count">Rows: {uploadSummary.rowCount}</span>
            {uploadSummary.minDate && uploadSummary.maxDate
              ? ` · Date range: ${uploadSummary.minDate} to ${uploadSummary.maxDate}`
              : ''}
          </p>
        </CardContent>
      </Card>

      <AccountSelect
        accounts={accounts}
        accountId={accountId}
        onChange={onSelectAccount}
        loading={accountsLoading}
        error={accountsError}
        onRetry={onRetryAccounts}
        disabled={accepting}
        id="revolut-account-select-mapping"
        ariaLabel="Destination account"
        title="Destination account"
      />

      <Card>
        <CardHeader>
          <CardTitle>Step 2 — Confirm symbol mappings</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-muted-foreground text-sm">
            Revolut statements identify securities by ticker only (no ISIN or exchange). Each unseen
            ticker is searched broadly and its listings are ranked: the same instrument first, then
            the currency you traded it in, then your preferred exchanges. Confirm the listing you
            hold for each ticker below, or search for another one.
          </p>

          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"
            data-testid="mapping-settings-summary"
          >
            <p className="text-muted-foreground text-sm" role="status" aria-live="polite">
              {!accountId
                ? 'Select a destination account to manage saved mappings and preferred exchanges.'
                : mappingsLoading
                  ? 'Loading remembered mappings…'
                  : mappingsLoadError
                    ? 'Remembered mappings could not be loaded.'
                    : `${rememberedCount} remembered mapping${rememberedCount === 1 ? '' : 's'} for this account.`}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={onOpenMappingsSettings}
              data-testid="manage-mappings-settings"
            >
              Manage mappings &amp; settings
            </Button>
          </div>

          {entries.some(
            (e) => e.resolution.status === 'candidates' && suggestListing(rankFor(e)),
          ) && (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                disabled={accepting || !accountId}
                onClick={() => void onAcceptSuggested()}
                data-testid="accept-all-suggested"
              >
                Accept suggested listings
              </Button>
              <p className="text-muted-foreground text-xs">
                Accepts a listing only when it is the same instrument, in the currency you traded it
                in, and first on your exchange preference.
              </p>
            </div>
          )}

          {entries.length === 0 && (
            <p className="text-muted-foreground text-sm">
              No traded securities in this file — only cash movements. Nothing to map.
            </p>
          )}

          {entries.map((entry) => (
            <TickerRow
              key={entry.ticker}
              entry={entry}
              searching={tickerSearching === entry.ticker}
              busy={accepting}
              onResolve={(identity) => onResolveTicker(entry.ticker, identity)}
              onForget={() =>
                entry.resolution.status === 'stale'
                  ? onForgetTicker(entry.ticker, entry.resolution.results)
                  : undefined
              }
              onRetry={(query) => onRetrySearch(entry.ticker, query)}
              ranked={rankFor(entry)}
            />
          ))}

          {tickerSearchError && (
            <Alert variant="destructive">
              <AlertTitle>Search failed</AlertTitle>
              <AlertDescription role="alert">{tickerSearchError}</AlertDescription>
            </Alert>
          )}

          {mappingPersistError && (
            <Alert variant="destructive">
              <AlertTitle>Could not save mapping</AlertTitle>
              <AlertDescription role="alert">{mappingPersistError}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      <div className="flex items-center justify-between gap-3">
        <Button variant="ghost" onClick={onBack} data-testid="mapping-back">
          Start over
        </Button>
        <Button disabled={!canContinue} onClick={onContinue} data-testid="mapping-continue">
          Continue to review
        </Button>
      </div>
    </div>
  );
}

interface TickerRowProps {
  entry: TickerEntry;
  searching: boolean;
  busy: boolean;
  ranked: RankedListing<SymbolSearchResult>[];
  onResolve: (identity: CanonicalIdentity) => Promise<void> | void;
  onForget: () => Promise<void> | void;
  onRetry: (query?: string) => Promise<void> | void;
}

function TickerRow({
  entry,
  searching,
  busy,
  ranked,
  onResolve,
  onForget,
  onRetry,
}: TickerRowProps) {
  const { resolution } = entry;
  const [query, setQuery] = useState('');
  const suggested = suggestListing(ranked);
  const choosing = resolution.status === 'candidates' || resolution.status === 'stale';
  return (
    <div className="rounded-md border p-3" data-testid={`ticker-row-${entry.ticker}`}>
      <div className="flex items-center justify-between">
        <div>
          <div className="font-medium">{entry.ticker}</div>
          <div className="text-muted-foreground text-xs">
            Referenced by {entry.rowIndices.length} row
            {entry.rowIndices.length === 1 ? '' : 's'}
            {entry.tradedCurrency ? ` · traded in ${entry.tradedCurrency}` : ''}
          </div>
        </div>
        <ResolutionBadge status={resolution.status} />
      </div>

      {resolution.status === 'resolved' && (
        <div className="text-muted-foreground mt-2 flex flex-wrap items-center gap-2 text-sm">
          <span>
            Resolved → {resolution.identity.symbol}
            {resolution.identity.exchangeMic ? ` · ${resolution.identity.exchangeMic}` : ''}
            {resolution.identity.quoteCcy ? ` · ${resolution.identity.quoteCcy}` : ''}
            {resolution.fromSaved ? ' (saved mapping)' : ''}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void onRetry()}
            disabled={searching || busy}
            data-testid={`change-mapping-${entry.ticker}`}
          >
            Change
          </Button>
        </div>
      )}

      {resolution.status === 'stale' && (
        <p className="mt-2 text-sm text-destructive">
          The remembered mapping for this account no longer matches Wealthfolio’s current results.
          Select a replacement below, or remove the remembered mapping.
        </p>
      )}

      {choosing && (
        <div className="mt-2 space-y-2">
          <div className="text-sm">
            {ranked.length} listing(s), best match first — select the one you hold:
          </div>
          {ranked.map((r) => {
            const c = r.candidate;
            const identity = resultToIdentity(c);
            return (
              <button
                key={`${c.symbol}-${c.exchangeMic ?? ''}-${r.index}`}
                type="button"
                className={`block w-full rounded-md border px-3 py-2 text-left text-sm hover:bg-accent ${
                  r === suggested ? 'border-emerald-500' : ''
                } ${r.sameInstrument ? '' : 'opacity-70'}`}
                disabled={busy || searching}
                onClick={() => onResolve(identity)}
                data-testid={`ticker-candidate-${entry.ticker}-${r.index}`}
              >
                <span className="font-medium">{c.symbol}</span>
                {c.exchangeName ? ` · ${c.exchangeName}` : ''}
                {identity.exchangeMic ? ` (${identity.exchangeMic})` : ''}
                {c.currency ? ` · ${c.currency}` : ''}
                {r === suggested ? (
                  <span className="ml-2 rounded bg-emerald-100 px-1.5 text-xs text-emerald-800">
                    Suggested
                  </span>
                ) : null}
                {r.currencyMatch ? (
                  <span className="ml-2 rounded bg-muted px-1.5 text-xs">Traded currency</span>
                ) : null}
                {!r.sameInstrument ? (
                  <span className="ml-2 rounded bg-amber-100 px-1.5 text-xs text-amber-800">
                    Other instrument?
                  </span>
                ) : null}
                {c.longName || c.shortName ? (
                  <span className="text-muted-foreground block text-xs">
                    {c.longName || c.shortName}
                  </span>
                ) : null}
              </button>
            );
          })}
          {resolution.status === 'stale' && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void onForget()}
              disabled={searching || busy}
              data-testid={`forget-saved-mapping-${entry.ticker}`}
            >
              Remove remembered mapping
            </Button>
          )}
        </div>
      )}

      {resolution.status === 'no-results' && (
        <p className="text-destructive mt-2 text-sm">
          No instruments found for “{entry.ticker}”. Search for another ticker or name below.
        </p>
      )}

      {resolution.status === 'blocked' && (
        <p className="text-destructive mt-2 text-sm">{resolution.reason}</p>
      )}

      {resolution.status !== 'resolved' && (
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (searching || busy) return;
            void onRetry(query.trim() || undefined);
          }}
        >
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            disabled={busy}
            placeholder="Search another ticker or name, e.g. IWDA.AS"
            className="h-8 flex-1 rounded-md border bg-background px-2 text-sm"
            aria-label={`Custom search for ${entry.ticker}`}
            data-testid={`custom-query-${entry.ticker}`}
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={searching || busy}
            data-testid={`custom-search-${entry.ticker}`}
          >
            {query.trim() ? 'Search' : 'Search again'}
          </Button>
        </form>
      )}
      {searching && <div className="text-muted-foreground mt-2 text-sm">Searching…</div>}
    </div>
  );
}

function ResolutionBadge({ status }: { status: TickerEntry['resolution']['status'] }) {
  const map: Record<string, { label: string; className: string }> = {
    pending: { label: 'Pending', className: 'bg-muted text-muted-foreground' },
    resolved: { label: 'Resolved', className: 'bg-emerald-100 text-emerald-800' },
    candidates: { label: 'Review required', className: 'bg-amber-100 text-amber-800' },
    stale: { label: 'Update mapping', className: 'bg-amber-100 text-amber-800' },
    'no-results': { label: 'No results', className: 'bg-red-100 text-red-800' },
    blocked: { label: 'Blocked', className: 'bg-red-100 text-red-800' },
  };
  const cfg = map[status] ?? map.pending;
  return (
    <span className={`rounded px-2 py-0.5 text-xs font-medium ${cfg.className}`}>{cfg.label}</span>
  );
}

export default MappingStep;
