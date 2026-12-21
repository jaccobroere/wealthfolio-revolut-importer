/**
 * Account mappings & settings panel.
 *
 * Always reachable from the page header (including before a CSV is uploaded).
 * Shows the destination account select, every remembered mapping for that
 * account, per-mapping replacement search, individual removal, preferred
 * exchanges, and forget-all. All persistence happens through the page-owned
 * controller and its single `MappingPersistence` queue.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@wealthfolio/ui';
import { Button } from '@wealthfolio/ui';
import { Card, CardContent, CardHeader, CardTitle } from '@wealthfolio/ui';
import type { Account, SymbolSearchResult } from '@wealthfolio/addon-sdk';

import {
  rankListings,
  suggestListing,
  parseExchangeList,
  type RankedListing,
} from '../mapping/listing-choice';
import type { CanonicalIdentity } from '../wealthfolio/symbol-mappings';
import { resultToIdentity } from '../wealthfolio/symbol-mappings';
import { AccountSelect } from './account-select';

/** Per-source replacement search state owned by the page controller. */
export interface SavedMappingSearchState {
  /** Current text in the custom query field. */
  query: string;
  loading: boolean;
  error: string | null;
  results: SymbolSearchResult[];
  anchorName?: string;
}

export interface MappingsSettingsPanelProps {
  accounts: readonly Account[];
  accountId: string | null;
  accountsLoading: boolean;
  accountsError: string | null;
  onRetryAccounts: () => void;
  onSelectAccount: (accountId: string) => void;
  mappingsLoading: boolean;
  mappingsLoadError: string | null;
  onRetryMappingsLoad: () => void;
  savedMappings: ReadonlyMap<string, CanonicalIdentity>;
  rememberedCount: number;
  preferredExchanges: readonly string[];
  onSavePreferred: (exchanges: string[]) => Promise<void>;
  onForgetAll: () => Promise<void>;
  mappingPersistError: string | null;
  /** Disable mutations while a bulk accept/import is in flight. */
  mutationsDisabled: boolean;
  /** Incremented by the page when the panel should take focus (open/manage). */
  focusNonce?: number;
  editingSource: string | null;
  searchBySource: Readonly<Record<string, SavedMappingSearchState>>;
  onEditingSourceChange: (source: string | null) => void;
  onQueryChange: (source: string, query: string) => void;
  onSearch: (source: string, query?: string) => void;
  onSelectReplacement: (source: string, identity: CanonicalIdentity) => Promise<void> | void;
  onRemoveSavedMapping: (source: string) => Promise<void> | void;
}

function searchKey(source: string): string {
  return source.trim().toUpperCase();
}

function rankedFor(
  source: string,
  identity: CanonicalIdentity | undefined,
  search: SavedMappingSearchState | undefined,
  preferredExchanges: readonly string[],
): RankedListing<SymbolSearchResult>[] {
  if (!search || search.results.length === 0) return [];
  return rankListings(search.results, {
    ...(identity?.quoteCcy ? { tradedCurrency: identity.quoteCcy } : {}),
    ...(search.anchorName ? { anchorName: search.anchorName } : { sourceSymbol: source }),
    preferredExchanges,
  });
}

export function MappingsSettingsPanel({
  accounts,
  accountId,
  accountsLoading,
  accountsError,
  onRetryAccounts,
  onSelectAccount,
  mappingsLoading,
  mappingsLoadError,
  onRetryMappingsLoad,
  savedMappings,
  rememberedCount,
  preferredExchanges,
  onSavePreferred,
  onForgetAll,
  mappingPersistError,
  mutationsDisabled,
  focusNonce = 0,
  editingSource,
  searchBySource,
  onEditingSourceChange,
  onQueryChange,
  onSearch,
  onSelectReplacement,
  onRemoveSavedMapping,
}: MappingsSettingsPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [confirmRemoveSource, setConfirmRemoveSource] = useState<string | null>(null);
  const [confirmForgetAll, setConfirmForgetAll] = useState(false);
  const [busySource, setBusySource] = useState<string | null>(null);
  const [forgetBusy, setForgetBusy] = useState(false);
  const [preferredText, setPreferredText] = useState(preferredExchanges.join(', '));
  const [preferredBusy, setPreferredBusy] = useState(false);
  const [pendingFocus, setPendingFocus] = useState<{
    id: string;
    fallbackId?: string;
  } | null>(null);
  const selectingSourceRef = useRef<Set<string>>(new Set());

  // Focus only when opened (or explicitly focused by Manage mappings), never
  // on every account change.
  useEffect(() => {
    panelRef.current?.focus();
  }, [focusNonce]);

  useEffect(() => {
    if (!pendingFocus) return;
    const target =
      document.getElementById(pendingFocus.id) ??
      (pendingFocus.fallbackId ? document.getElementById(pendingFocus.fallbackId) : null);
    target?.focus();
    setPendingFocus(null);
  }, [pendingFocus]);

  useEffect(() => {
    setPreferredText(preferredExchanges.join(', '));
  }, [preferredExchanges]);

  // Reset row/confirm state whenever the destination account changes.
  useEffect(() => {
    setConfirmRemoveSource(null);
    setConfirmForgetAll(false);
    setBusySource(null);
    setForgetBusy(false);
    setPreferredBusy(false);
    setPendingFocus(null);
  }, [accountId]);

  const dirtyPreferred =
    parseExchangeList(preferredText).join(',') !== preferredExchanges.join(',');
  const preferredDisabled =
    !accountId || mappingsLoading || !!mappingsLoadError || mutationsDisabled || preferredBusy;
  const settingsDisabled = mutationsDisabled || !!mappingsLoadError;
  const selectionKeyFor = (source: string) => `${accountId ?? ''}:${searchKey(source)}`;

  const entries = [...savedMappings.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  async function submitPreferred(event: FormEvent) {
    event.preventDefault();
    if (preferredDisabled || !dirtyPreferred) return;
    setPreferredBusy(true);
    try {
      await onSavePreferred(parseExchangeList(preferredText));
    } finally {
      setPreferredBusy(false);
    }
  }

  return (
    <section
      ref={panelRef}
      id="revolut-mappings-settings-panel"
      role="region"
      aria-labelledby="revolut-mappings-settings-heading"
      tabIndex={-1}
      className="space-y-4 rounded-md border p-4 outline-none"
      data-testid="mappings-settings-panel"
    >
      <div>
        <h2 id="revolut-mappings-settings-heading" className="text-lg font-semibold">
          Mappings &amp; settings
        </h2>
        <p className="text-muted-foreground text-sm">
          Saved mappings and exchange preferences are scoped to the selected account. They apply to
          future imports and can be changed here at any time.
        </p>
      </div>

      <AccountSelect
        accounts={accounts}
        accountId={accountId}
        onChange={onSelectAccount}
        loading={accountsLoading}
        disabled={mutationsDisabled}
        error={accountsError}
        onRetry={onRetryAccounts}
        id="revolut-account-select-panel"
        ariaLabel="Account for mappings"
        label="Select the account whose mappings you want to manage"
        title="Account for mappings"
      />

      {mappingPersistError && (
        <Alert variant="destructive">
          <AlertTitle>Could not save mapping settings</AlertTitle>
          <AlertDescription data-testid="mapping-persist-error">
            <span role="alert">{mappingPersistError}</span>
          </AlertDescription>
        </Alert>
      )}

      {!accountId ? (
        <p className="text-muted-foreground text-sm" data-testid="mappings-no-account">
          Select an account to view and edit its remembered mappings.
        </p>
      ) : mappingsLoading ? (
        <p className="text-muted-foreground text-sm" role="status" aria-live="polite">
          Loading remembered mappings…
        </p>
      ) : mappingsLoadError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load remembered mappings</AlertTitle>
          <AlertDescription>
            <p role="alert" data-testid="mappings-load-error">
              {mappingsLoadError}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={onRetryMappingsLoad}
              data-testid="retry-mappings-load"
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Remembered mappings</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {entries.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                No saved mappings yet for this account.
              </p>
            ) : (
              <ul className="space-y-3" aria-label="Remembered mappings">
                {entries.map(([source, identity]) => {
                  const key = searchKey(source);
                  const search = searchBySource[key];
                  const editing = editingSource === source;
                  const ranked = rankedFor(source, identity, search, preferredExchanges);
                  const suggested = suggestListing(ranked);
                  const rowBusy = busySource === source;
                  return (
                    <li
                      key={source}
                      className="rounded-md border p-3"
                      data-testid={`saved-mapping-${source}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="font-mono text-sm font-medium">
                            {source} → {identity.symbol}
                          </div>
                          <div className="text-muted-foreground text-xs">
                            Exchange MIC: {identity.exchangeMic ?? '—'} · Quote currency:{' '}
                            {identity.quoteCcy ?? '—'} · Instrument type:{' '}
                            {identity.instrumentType ?? '—'} · Provider symbol:{' '}
                            {identity.providerSymbol ?? identity.providerId ?? '—'}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={mutationsDisabled || rowBusy}
                            id={`saved-mapping-change-${source}`}
                            onClick={() => onEditingSourceChange(editing ? null : source)}
                            aria-expanded={editing}
                            aria-controls={`saved-mapping-editor-${source}`}
                            aria-label={`Change saved mapping for ${source}`}
                            data-testid={`change-saved-mapping-${source}`}
                          >
                            Change
                          </Button>
                          {confirmRemoveSource === source ? (
                            <>
                              <span className="text-xs" role="status">
                                Remove this mapping for {source}?
                              </span>
                              <Button
                                variant="destructive"
                                size="sm"
                                disabled={mutationsDisabled || rowBusy}
                                onClick={() => {
                                  setBusySource(source);
                                  Promise.resolve(onRemoveSavedMapping(source))
                                    .catch(() => {
                                      // Error is surfaced by the page controller.
                                    })
                                    .finally(() => {
                                      setBusySource(null);
                                      setConfirmRemoveSource(null);
                                      setPendingFocus({
                                        id: `saved-mapping-remove-${source}`,
                                        fallbackId: 'revolut-mappings-settings-panel',
                                      });
                                    });
                                }}
                                aria-label={`Confirm removing saved mapping for ${source}`}
                                data-testid={`confirm-remove-saved-mapping-${source}`}
                              >
                                Remove
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={rowBusy}
                                onClick={() => {
                                  setConfirmRemoveSource(null);
                                  setPendingFocus({ id: `saved-mapping-remove-${source}` });
                                }}
                                data-testid={`cancel-remove-saved-mapping-${source}`}
                              >
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={mutationsDisabled || rowBusy}
                              id={`saved-mapping-remove-${source}`}
                              onClick={() => setConfirmRemoveSource(source)}
                              aria-label={`Remove saved mapping for ${source}`}
                              data-testid={`remove-saved-mapping-${source}`}
                            >
                              Remove
                            </Button>
                          )}
                        </div>
                      </div>

                      {editing && (
                        <div
                          id={`saved-mapping-editor-${source}`}
                          data-testid={`saved-mapping-editor-${source}`}
                          className="mt-3 space-y-2 border-t pt-3"
                          aria-busy={rowBusy}
                        >
                          <form
                            className="flex flex-wrap items-center gap-2"
                            onSubmit={(event) => {
                              event.preventDefault();
                              if (search?.loading || mutationsDisabled || rowBusy) return;
                              onSearch(source, search?.query.trim() || undefined);
                            }}
                          >
                            <input
                              type="text"
                              value={search?.query ?? ''}
                              onChange={(event) => onQueryChange(source, event.target.value)}
                              disabled={mutationsDisabled || rowBusy}
                              placeholder="Search another ticker or name, e.g. IWDA.AS"
                              className="h-8 flex-1 rounded-md border bg-background px-2 text-sm"
                              aria-label={`Search replacement for ${source}`}
                              data-testid={`saved-mapping-query-${source}`}
                            />
                            <Button
                              type="submit"
                              variant="outline"
                              size="sm"
                              disabled={
                                !!search?.loading ||
                                mutationsDisabled ||
                                rowBusy ||
                                !search?.query.trim()
                              }
                              data-testid={`saved-mapping-search-${source}`}
                            >
                              {search?.loading ? 'Searching…' : 'Search'}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={rowBusy}
                              onClick={() => {
                                onEditingSourceChange(null);
                                setPendingFocus({ id: `saved-mapping-change-${source}` });
                              }}
                              data-testid={`cancel-change-saved-mapping-${source}`}
                            >
                              Close
                            </Button>
                          </form>

                          {search?.loading && (
                            <p
                              className="text-muted-foreground text-sm"
                              role="status"
                              aria-live="polite"
                            >
                              Searching…
                            </p>
                          )}

                          {search?.error && (
                            <Alert variant="destructive">
                              <AlertDescription data-testid={`saved-mapping-error-${source}`}>
                                <span role="alert">{search.error}</span>
                              </AlertDescription>
                            </Alert>
                          )}

                          {!search?.loading && !search?.error && search && ranked.length === 0 && (
                            <p className="text-muted-foreground text-sm">
                              No instruments found. Search for another ticker or name.
                            </p>
                          )}

                          {ranked.length > 0 && (
                            <div className="space-y-2">
                              <p className="text-muted-foreground text-xs">
                                {ranked.length} listing(s), best match first — select the
                                replacement:
                              </p>
                              {ranked.map((r, index) => {
                                const candidate = r.candidate;
                                const identityForResult = resultToIdentity(candidate);
                                return (
                                  <button
                                    key={`${candidate.symbol}-${candidate.exchangeMic ?? ''}-${index}`}
                                    type="button"
                                    className={`block w-full rounded-md border px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-50 ${
                                      r === suggested ? 'border-emerald-500' : ''
                                    } ${r.sameInstrument ? '' : 'opacity-70'}`}
                                    disabled={mutationsDisabled || rowBusy}
                                    onClick={() => {
                                      const selectionKey = selectionKeyFor(source);
                                      if (
                                        mutationsDisabled ||
                                        rowBusy ||
                                        selectingSourceRef.current.has(selectionKey)
                                      ) {
                                        return;
                                      }
                                      selectingSourceRef.current.add(selectionKey);
                                      setBusySource(source);
                                      Promise.resolve(
                                        onSelectReplacement(source, identityForResult),
                                      )
                                        .catch(() => {
                                          // Error is surfaced by the page controller.
                                        })
                                        .finally(() => {
                                          selectingSourceRef.current.delete(selectionKey);
                                          setBusySource((current) =>
                                            current === source ? null : current,
                                          );
                                        });
                                    }}
                                    aria-label={`Use ${identityForResult.symbol} for ${source}`}
                                    data-testid={`saved-mapping-result-${source}-${index}`}
                                  >
                                    <span className="font-medium">{candidate.symbol}</span>
                                    {candidate.exchangeName ? ` · ${candidate.exchangeName}` : ''}
                                    {identityForResult.exchangeMic
                                      ? ` (${identityForResult.exchangeMic})`
                                      : ''}
                                    {candidate.currency ? ` · ${candidate.currency}` : ''}
                                    {r === suggested ? (
                                      <span className="ml-2 rounded bg-emerald-100 px-1.5 text-xs text-emerald-800">
                                        Suggested
                                      </span>
                                    ) : null}
                                    {r.sameInstrument ? (
                                      <span className="ml-2 rounded bg-emerald-100 px-1.5 text-xs text-emerald-800">
                                        Same instrument
                                      </span>
                                    ) : (
                                      <span className="ml-2 rounded bg-amber-100 px-1.5 text-xs text-amber-800">
                                        Other instrument?
                                      </span>
                                    )}
                                    {r.currencyMatch ? (
                                      <span className="ml-2 rounded bg-muted px-1.5 text-xs">
                                        Traded currency
                                      </span>
                                    ) : null}
                                    {Number.isFinite(r.exchangeRank) ? (
                                      <span className="ml-2 rounded bg-muted px-1.5 text-xs">
                                        Preferred exchange
                                      </span>
                                    ) : null}
                                    {candidate.longName || candidate.shortName ? (
                                      <span className="text-muted-foreground block text-xs">
                                        {candidate.longName || candidate.shortName}
                                      </span>
                                    ) : null}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      <div className="space-y-3 rounded-md border p-3">
        <form className="space-y-1" onSubmit={submitPreferred}>
          <label className="text-sm font-medium" htmlFor="revolut-preferred-exchanges">
            Preferred exchanges
          </label>
          {!accountId && (
            <p className="text-muted-foreground text-xs" data-testid="preferred-exchanges-guidance">
              Select an account to edit preferred exchanges.
            </p>
          )}
          <div className="flex items-center gap-2">
            <input
              id="revolut-preferred-exchanges"
              type="text"
              value={preferredText}
              onChange={(event) => setPreferredText(event.target.value)}
              disabled={preferredDisabled}
              className="h-8 flex-1 rounded-md border bg-background px-2 font-mono text-sm"
              data-testid="preferred-exchanges"
            />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={!dirtyPreferred || preferredDisabled}
              data-testid="save-preferred-exchanges"
            >
              Save
            </Button>
          </div>
          <p className="text-muted-foreground text-xs">
            Exchange codes (MIC) in order of preference, e.g. XAMS (Amsterdam), XETR (Xetra), XPAR
            (Paris), XNAS/XNYS (US), XLON (London). Listings in the currency you traded in always
            come first. Saved for this account.
          </p>
        </form>

        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          <p className="text-muted-foreground flex-1 text-xs">
            {rememberedCount > 0
              ? `${rememberedCount} remembered mapping(s) for this account are applied automatically.`
              : 'No remembered mappings for this account.'}
          </p>
          {confirmForgetAll ? (
            <>
              <span className="text-xs" role="status">
                Forget all {rememberedCount} remembered mapping
                {rememberedCount === 1 ? '' : 's'} for this account?
              </span>
              <Button
                variant="destructive"
                size="sm"
                disabled={forgetBusy || mutationsDisabled}
                onClick={() => {
                  setForgetBusy(true);
                  Promise.resolve(onForgetAll())
                    .catch(() => {
                      // Error is surfaced by the page controller.
                    })
                    .finally(() => {
                      setForgetBusy(false);
                      setConfirmForgetAll(false);
                      setPendingFocus({ id: 'saved-mapping-forget-all-button' });
                    });
                }}
                data-testid="confirm-forget-all-mappings"
              >
                Forget all
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={forgetBusy}
                onClick={() => {
                  setConfirmForgetAll(false);
                  setPendingFocus({ id: 'saved-mapping-forget-all-button' });
                }}
                data-testid="cancel-forget-all-mappings"
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button
              variant="outline"
              size="sm"
              id="saved-mapping-forget-all-button"
              disabled={
                !accountId ||
                mappingsLoading ||
                rememberedCount === 0 ||
                settingsDisabled ||
                forgetBusy
              }
              onClick={() => setConfirmForgetAll(true)}
              data-testid="forget-all-mappings"
            >
              Forget remembered mappings
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

export default MappingsSettingsPanel;
