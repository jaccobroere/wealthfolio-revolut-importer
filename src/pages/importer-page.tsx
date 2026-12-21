/**
 * Revolut Importer page — four-step review/reconciliation wizard.
 *
 * State machine: `upload → mapping → review → reconcile → importing → done`.
 *
 * The wizard is the single React root target for the sandbox route. It uses
 * React state/effects + direct `ctx.api` calls — no QueryClient provider, no
 * router hooks. Account loading, remembered mappings, preferred exchanges,
 * search state, and the shared `MappingPersistence` queue are owned here so
 * the always-available Mappings & settings panel and the wizard share one
 * source of truth.
 *
 * Privacy: the UI never displays raw rows, balances, or order ids by
 * default. Review shows source row number/type + normalized values.
 * Reconciliation shows decimal-string totals only.
 *
 * Import is disabled until ALL blocking conditions are clear (see
 * `canImport` in `src/state/import-state.ts`):
 *   1. account selected;
 *   2. zero fatal/unknown rows;
 *   3. all traded securities resolved;
 *   4. reconciliation residual rules pass;
 *   5. user acknowledgement checked.
 *
 * No write occurs before explicit confirmation. Upload, mapping, review,
 * and reconciliation never write.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type {
  AddonContext,
  AddonRouteLocation,
  ImportMappingData,
  SymbolSearchResult,
} from '@wealthfolio/addon-sdk';
import { Button } from '@wealthfolio/ui';
import { Card, CardContent } from '@wealthfolio/ui';
import {
  INITIAL_STATE,
  reducer,
  canImport,
  buildImportPayload,
  uploadSummaryFromBatch,
  type ImportState,
  type ReviewFilter,
  type TickerResolution,
  type TickerEntry,
  type UploadSummary,
} from '../state/import-state';
import { isAssetBackedActivityType, type ActivityDraft } from '../domain/activity-draft';
import type { BatchResult } from '../domain/import-outcome';
import type { RevolutSourceRow } from '../domain/revolut-row';
import type { RowOverride } from '../domain/row-override';
import { validateBatch } from '../validation/validate-batch';
import { reconcile } from '../reconciliation/reconcile';
import { runImport } from '../wealthfolio/import';
import { getActivities, getAllAccounts, getImportMapping, searchTicker } from '../wealthfolio/api';
import { toExistingActivities } from '../wealthfolio/existing-activities';
import {
  countSavedMappings,
  identityToAsset,
  readPreferredExchanges,
  readSavedMappings,
  resultToIdentity,
  resolveSymbol,
  withPreferredExchanges,
  withSavedMapping,
  withoutAllSavedMappings,
  withoutSavedMapping,
  type CanonicalIdentity,
} from '../wealthfolio/symbol-mappings';
import { broadSearch, dedupeSearchResults } from '../wealthfolio/broad-search';
import { MappingPersistence } from '../wealthfolio/mapping-persistence';
import { IMPORTER_ID } from '../wealthfolio/types';
import {
  DEFAULT_PREFERRED_EXCHANGES,
  rankListings,
  suggestListing,
  type RankedListing,
} from '../mapping/listing-choice';
import { UploadStep } from '../components/upload-step';
import { MappingStep } from '../components/mapping-step';
import { ReviewStep } from '../components/review-step';
import { ReconciliationPanel } from '../components/reconciliation-panel';
import { ImportResult } from '../components/import-result';
import {
  MappingsSettingsPanel,
  type SavedMappingSearchState,
} from '../components/mappings-settings-panel';

export interface ImporterPageProps {
  ctx: AddonContext;
  location: AddonRouteLocation;
}

interface SearchOutcome {
  outcome: ReturnType<typeof resolveSymbol>;
  results: SymbolSearchResult[];
  anchorName?: string;
}

function savedIdentityFor(
  saved: ReadonlyMap<string, CanonicalIdentity>,
  sourceTicker: string,
): CanonicalIdentity | undefined {
  const direct = saved.get(sourceTicker);
  if (direct) return direct;
  const normalized = sourceTicker.trim().toUpperCase();
  for (const [ticker, identity] of saved) {
    if (ticker.trim().toUpperCase() === normalized) return identity;
  }
  return undefined;
}

function findWizardTickerKey(
  tickers: Readonly<Record<string, TickerEntry>>,
  sourceTicker: string,
): string | undefined {
  const normalized = sourceTicker.trim().toUpperCase();
  return Object.keys(tickers).find((ticker) => ticker.trim().toUpperCase() === normalized);
}

function rankTickerEntry(
  entry: TickerEntry,
  preferredExchanges: readonly string[],
): RankedListing<SymbolSearchResult>[] {
  const r = entry.resolution;
  if (r.status !== 'candidates' && r.status !== 'stale') return [];
  return rankListings(r.results, {
    ...(entry.tradedCurrency ? { tradedCurrency: entry.tradedCurrency } : {}),
    ...(r.anchorName ? { anchorName: r.anchorName } : { sourceSymbol: entry.ticker }),
    preferredExchanges,
  });
}

export function ImporterPage({ ctx, location }: ImporterPageProps) {
  const api = ctx.api;
  const [state, dispatch] = useReducer(reducer, INITIAL_STATE);

  // Track the selected account and a monotonic generation so late responses
  // and mutations from a previous account are ignored.
  const accountIdRef = useRef<string | null>(state.accountId);
  const accountGenerationRef = useRef(0);
  if (accountIdRef.current !== state.accountId) {
    accountIdRef.current = state.accountId;
    accountGenerationRef.current += 1;
  }
  const isCurrentAccount = (accountId: string, generation: number) =>
    accountIdRef.current === accountId && accountGenerationRef.current === generation;

  // --- Accounts -------------------------------------------------------------

  const [accountsLoading, setAccountsLoading] = useState(true);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [accountsReloadNonce, setAccountsReloadNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setAccountsLoading(true);
    setAccountsError(null);
    getAllAccounts(api)
      .then((list) => {
        if (cancelled) return;
        dispatch({ type: 'ACCOUNTS_LOADED', accounts: list });
        setAccountsLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setAccountsError(err instanceof Error ? err.message : String(err));
        setAccountsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, accountsReloadNonce]);

  // --- Mapping settings state (page-owned) ---------------------------------

  const [loadedAccountId, setLoadedAccountId] = useState<string | null>(null);
  const [savedMappings, setSavedMappings] = useState<Map<string, CanonicalIdentity>>(new Map());
  const [rememberedCount, setRememberedCount] = useState(0);
  const [preferredExchanges, setPreferredExchanges] = useState<string[]>([
    ...DEFAULT_PREFERRED_EXCHANGES,
  ]);
  const [mappingsLoading, setMappingsLoading] = useState(false);
  const [mappingsReady, setMappingsReady] = useState(false);
  const [mappingsLoadError, setMappingsLoadError] = useState<string | null>(null);
  const [mappingPersistError, setMappingPersistError] = useState<string | null>(null);
  const [mappingDoc, setMappingDoc] = useState<ImportMappingData | undefined>(undefined);
  const [accepting, setAccepting] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [tickerSearching, setTickerSearching] = useState<string | null>(null);
  const [tickerSearchError, setTickerSearchError] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelFocusNonce, setPanelFocusNonce] = useState(0);
  const [editingSavedSource, setEditingSavedSource] = useState<string | null>(null);
  const selectingSourceRef = useRef<Set<string>>(new Set());
  const [panelSearchBySource, setPanelSearchBySource] = useState<
    Record<string, SavedMappingSearchState>
  >({});
  const panelSearchSeq = useRef<Record<string, number>>({});
  const mappingPersistence = useRef<MappingPersistence | null>(null);
  if (!mappingPersistence.current) {
    mappingPersistence.current = new MappingPersistence(api, IMPORTER_ID);
  }

  const selectedAccountId = state.accountId;
  const mutationsDisabled = accepting || state.step === 'importing';
  const accountMappingsCurrent = !!selectedAccountId && loadedAccountId === selectedAccountId;
  const visibleSavedMappings = accountMappingsCurrent
    ? savedMappings
    : new Map<string, CanonicalIdentity>();
  const visibleRememberedCount = accountMappingsCurrent ? rememberedCount : 0;
  const visiblePreferredExchanges = accountMappingsCurrent
    ? preferredExchanges
    : DEFAULT_PREFERRED_EXCHANGES;
  const visibleMappingsLoading =
    mappingsLoading || (!!selectedAccountId && !accountMappingsCurrent);

  // Load remembered mappings for the selected account (and on explicit
  // re-verify nonce, e.g. "Review mappings" after an import).
  useEffect(() => {
    let cancelled = false;
    setMappingPersistError(null);
    setEditingSavedSource(null);
    setPanelSearchBySource({});
    panelSearchSeq.current = {};
    setTickerSearchError(null);
    if (!selectedAccountId) {
      setLoadedAccountId(null);
      setSavedMappings(new Map());
      setRememberedCount(0);
      setPreferredExchanges([...DEFAULT_PREFERRED_EXCHANGES]);
      setMappingsLoading(false);
      setMappingsReady(false);
      setMappingsLoadError(null);
      setMappingDoc(undefined);
      return;
    }
    const requestedAccountId = selectedAccountId;
    setLoadedAccountId(null);
    setMappingsLoading(true);
    setMappingsReady(false);
    setMappingsLoadError(null);
    setSavedMappings(new Map());
    setRememberedCount(0);
    setPreferredExchanges([...DEFAULT_PREFERRED_EXCHANGES]);
    setMappingDoc(undefined);
    getImportMapping(api, requestedAccountId, IMPORTER_ID)
      .then((mapping) => {
        if (cancelled) return;
        setSavedMappings(readSavedMappings(mapping));
        setRememberedCount(countSavedMappings(mapping));
        setPreferredExchanges(readPreferredExchanges(mapping) ?? [...DEFAULT_PREFERRED_EXCHANGES]);
        setMappingDoc(mapping);
        setLoadedAccountId(requestedAccountId);
      })
      .catch(() => {
        if (cancelled) return;
        setSavedMappings(new Map());
        setRememberedCount(0);
        setMappingsLoadError('Wealthfolio could not load the saved mappings for this account.');
        setMappingDoc(undefined);
        setLoadedAccountId(requestedAccountId);
      })
      .finally(() => {
        if (cancelled) return;
        setMappingsReady(true);
        setMappingsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, selectedAccountId, reloadNonce]);

  // Load what is already on the selected account for the preview. Non-fatal:
  // the import re-checks against a fresh read.
  useEffect(() => {
    if (!selectedAccountId) return;
    let cancelled = false;
    getActivities(api, selectedAccountId)
      .then((activities) => {
        if (cancelled) return;
        dispatch({
          type: 'EXISTING_ACTIVITIES_LOADED',
          accountId: selectedAccountId,
          existing: toExistingActivities(activities, mappingDoc),
        });
      })
      .catch(() => {
        // The preview stays in its loading state; import still re-checks.
      });
    return () => {
      cancelled = true;
    };
  }, [api, selectedAccountId, reloadNonce, mappingDoc]);

  const applyTickerSearch = useCallback((ticker: string, found: SearchOutcome) => {
    const anchor = found.anchorName ? { anchorName: found.anchorName } : {};
    const { outcome, results } = found;
    if (outcome.status === 'resolved' && outcome.fromSaved) {
      dispatch({
        type: 'TICKER_RESOLVED',
        ticker,
        identity: outcome.identity,
        fromSaved: true,
      });
    } else if (outcome.status === 'blocked') {
      dispatch({
        type: 'TICKER_RESOLUTION_SET',
        ticker,
        resolution: { status: 'stale', results, ...anchor },
      });
    } else if (results.length === 0) {
      dispatch({ type: 'TICKER_RESOLUTION_SET', ticker, resolution: { status: 'no-results' } });
    } else {
      dispatch({
        type: 'TICKER_RESOLUTION_SET',
        ticker,
        resolution: { status: 'candidates', results, ...anchor },
      });
    }
  }, []);

  async function searchWithSaved(
    entry: TickerEntry,
    saved: ReadonlyMap<string, CanonicalIdentity>,
  ): Promise<SearchOutcome> {
    const savedIdentity = savedIdentityFor(saved, entry.ticker);
    const savedForResolve = new Map(saved);
    if (savedIdentity) savedForResolve.set(entry.ticker, savedIdentity);
    let direct: SymbolSearchResult[] = [];
    let directError: unknown;
    if (savedIdentity) {
      try {
        direct = await searchTicker(api, savedIdentity.providerSymbol ?? savedIdentity.symbol);
      } catch (error) {
        directError = error;
      }
      if (direct.length > 0) {
        const outcome = resolveSymbol(entry.ticker, savedForResolve, direct);
        if (outcome.status === 'resolved') return { outcome, results: direct };
      }
    }
    let broadError: unknown;
    const broad = await broadSearch(api, {
      ticker: entry.ticker,
      ...(entry.tradedCurrency ? { tradedCurrency: entry.tradedCurrency } : {}),
      onSearchError: (error) => {
        if (broadError === undefined) broadError = error;
      },
    });
    const results = dedupeSearchResults(direct, broad.results);
    if (results.length === 0 && (broadError !== undefined || directError !== undefined)) {
      throw broadError ?? directError;
    }
    return {
      outcome: resolveSymbol(entry.ticker, savedForResolve, results),
      results,
      ...(broad.anchorName ? { anchorName: broad.anchorName } : {}),
    };
  }

  // Auto-resolve pending tickers once mappings are ready. Saved mappings are
  // re-verified; otherwise candidates appear for explicit reviewer choice.
  useEffect(() => {
    if (!selectedAccountId || !mappingsReady) return;
    let cancelled = false;
    const account = selectedAccountId;
    const generation = accountGenerationRef.current;
    (async () => {
      for (const entry of Object.values(state.tickers)) {
        if (cancelled) return;
        if (entry.resolution.status !== 'pending') continue;
        setTickerSearching(entry.ticker);
        try {
          const found = await searchWithSaved(entry, savedMappings);
          if (cancelled || !isCurrentAccount(account, generation)) return;
          applyTickerSearch(entry.ticker, found);
        } catch {
          if (cancelled || !isCurrentAccount(account, generation)) return;
          setTickerSearchError(
            'Wealthfolio could not search this ticker. Try again before importing.',
          );
        } finally {
          if (!cancelled && isCurrentAccount(account, generation)) setTickerSearching(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, selectedAccountId, mappingsReady, savedMappings, state.tickers]);

  // --- Step transitions -----------------------------------------------------

  const [rebuilding, setRebuilding] = useState(false);

  const handleUploadComplete = useCallback(
    (batch: BatchResult, summary: UploadSummary, rows: readonly RevolutSourceRow[]) => {
      dispatch({ type: 'UPLOAD_COMPLETE', batch, summary, rows });
    },
    [],
  );

  const handleOverrideChange = useCallback((rowIndex: number, override: RowOverride | null) => {
    dispatch({ type: 'SET_ROW_OVERRIDE', rowIndex, override });
  }, []);

  const handleClearOverrides = useCallback(() => {
    dispatch({ type: 'CLEAR_ROW_OVERRIDES' });
  }, []);

  const handleUploadError = useCallback((message: string) => {
    dispatch({ type: 'UPLOAD_FAILED', error: message });
  }, []);

  const handleSelectAccount = useCallback((accountId: string) => {
    if (accountId === accountIdRef.current) {
      dispatch({ type: 'SELECT_ACCOUNT', accountId });
      return;
    }
    // Clear account-scoped mapping/search state synchronously so the
    // previously selected account's data is never rendered or actionable
    // under the new account before its load starts.
    setLoadedAccountId(null);
    setSavedMappings(new Map());
    setRememberedCount(0);
    setPreferredExchanges([...DEFAULT_PREFERRED_EXCHANGES]);
    setMappingsLoading(true);
    setMappingsReady(false);
    setMappingsLoadError(null);
    setMappingPersistError(null);
    setMappingDoc(undefined);
    setTickerSearching(null);
    setTickerSearchError(null);
    setEditingSavedSource(null);
    setPanelSearchBySource({});
    panelSearchSeq.current = {};
    dispatch({ type: 'SELECT_ACCOUNT', accountId });
  }, []);

  const handleTickerResolutionSet = useCallback((ticker: string, resolution: TickerResolution) => {
    dispatch({ type: 'TICKER_RESOLUTION_SET', ticker, resolution });
  }, []);

  const handleFilterChange = useCallback((filter: ReviewFilter) => {
    dispatch({ type: 'SET_FILTER', filter });
  }, []);

  const handleAcknowledge = useCallback((acknowledged: boolean) => {
    dispatch({ type: 'SET_ACKNOWLEDGED', acknowledged });
  }, []);

  // Re-run validation whenever the reviewer changes a row decision. The stored
  // source rows stay pristine, so overrides are re-applied from the original
  // values rather than stacked on a previous edit.
  const { sourceRows, overrides, overridesVersion } = state;
  useEffect(() => {
    if (overridesVersion === 0 || sourceRows.length === 0) {
      // A reset clears the decisions; make sure the flag does not stick true
      // when an in-flight rebuild was cancelled before it could settle.
      setRebuilding(false);
      return;
    }
    let cancelled = false;
    setRebuilding(true);
    validateBatch(sourceRows, overrides)
      .then((batch) => {
        if (cancelled) return;
        dispatch({
          type: 'BATCH_REBUILT',
          batch,
          summary: uploadSummaryFromBatch(batch, true),
        });
      })
      .catch((err) => {
        // The recorded decisions and the batch in state have diverged, so the
        // batch must not be imported until a later rebuild succeeds. The raw
        // message is deliberately dropped: a parse error can embed the row's
        // own value, which must not reach a rendered surface.
        if (cancelled) return;
        void err;
        dispatch({ type: 'REBUILD_FAILED', error: 'Could not recalculate the changed rows' });
      })
      .finally(() => {
        if (!cancelled) setRebuilding(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceRows, overrides, overridesVersion]);

  // Compute the reconciliation report whenever the reconcile step lacks one for
  // the current batch. Self-healing by construction: a rebuild that lands after
  // the user has already moved on clears the report, and this recomputes it
  // rather than leaving Import permanently blocked.
  const { step, batch, reconciliation } = state;
  useEffect(() => {
    if (step !== 'reconcile' || !batch || reconciliation !== null || rebuilding) return;
    dispatch({ type: 'RECONCILE_COMPLETE', report: reconcile(batch.outcomes) });
  }, [step, batch, reconciliation, rebuilding]);

  const goToReview = useCallback(() => {
    dispatch({ type: 'GOTO', step: 'review' });
  }, []);

  const goToReconcile = useCallback(() => {
    dispatch({ type: 'GOTO', step: 'reconcile' });
  }, []);

  const goBackToMapping = useCallback(() => {
    dispatch({ type: 'GOTO', step: 'mapping' });
  }, []);

  const goBackToReview = useCallback(() => {
    dispatch({ type: 'GOTO', step: 'review' });
  }, []);

  // --- Mapping actions ------------------------------------------------------

  async function handleResolveTicker(ticker: string, identity: CanonicalIdentity): Promise<void> {
    dispatch({ type: 'TICKER_RESOLVED', ticker, identity });
    if (!selectedAccountId) return;
    const account = selectedAccountId;
    const generation = accountGenerationRef.current;
    setMappingPersistError(null);
    try {
      const updated = await mappingPersistence.current!.update(account, (mapping) =>
        withSavedMapping(mapping, ticker, identity),
      );
      if (!isCurrentAccount(account, generation)) return;
      setSavedMappings(readSavedMappings(updated));
      setRememberedCount(countSavedMappings(updated));
      setMappingDoc(updated);
    } catch {
      if (!isCurrentAccount(account, generation)) return;
      setMappingPersistError(
        'Wealthfolio could not save this mapping. You can retry the selection.',
      );
    }
  }

  async function handleForgetTicker(ticker: string, results: SymbolSearchResult[]): Promise<void> {
    if (!selectedAccountId) return;
    const account = selectedAccountId;
    const generation = accountGenerationRef.current;
    setMappingPersistError(null);
    try {
      const updated = await mappingPersistence.current!.update(account, (mapping) =>
        withoutSavedMapping(mapping, ticker),
      );
      if (!isCurrentAccount(account, generation)) return;
      setSavedMappings(readSavedMappings(updated));
      setRememberedCount(countSavedMappings(updated));
      setMappingDoc(updated);
      handleTickerResolutionSet(
        ticker,
        results.length > 0 ? { status: 'candidates', results } : { status: 'no-results' },
      );
    } catch {
      if (!isCurrentAccount(account, generation)) return;
      setMappingPersistError('Wealthfolio could not remove the remembered mapping. Try again.');
    }
  }

  async function handleTickerRetrySearch(ticker: string, query?: string): Promise<void> {
    const entry = state.tickers[ticker];
    if (!selectedAccountId || tickerSearching || !entry) return;
    const account = selectedAccountId;
    const generation = accountGenerationRef.current;
    setTickerSearchError(null);
    setTickerSearching(ticker);
    try {
      const custom = query?.trim();
      if (custom) {
        const previous = entry.resolution;
        const anchorName =
          previous.status === 'candidates' || previous.status === 'stale'
            ? previous.anchorName
            : undefined;
        const results = dedupeSearchResults(await searchTicker(api, custom));
        if (!isCurrentAccount(account, generation)) return;
        handleTickerResolutionSet(
          ticker,
          results.length === 0
            ? { status: 'no-results' }
            : { status: 'candidates', results, ...(anchorName ? { anchorName } : {}) },
        );
      } else {
        const found = await searchWithSaved(entry, savedMappings);
        if (!isCurrentAccount(account, generation)) return;
        applyTickerSearch(
          ticker,
          entry.resolution.status === 'resolved' && found.outcome.status === 'resolved'
            ? { ...found, outcome: { status: 'ambiguous', results: found.results } }
            : found,
        );
      }
    } catch {
      if (!isCurrentAccount(account, generation)) return;
      setTickerSearchError('Wealthfolio could not search this ticker. Try again before importing.');
    } finally {
      if (isCurrentAccount(account, generation)) setTickerSearching(null);
    }
  }

  async function handleAcceptSuggested(): Promise<void> {
    if (!selectedAccountId || accepting) return;
    const account = selectedAccountId;
    const generation = accountGenerationRef.current;
    setAccepting(true);
    setMappingPersistError(null);
    try {
      const accepted: [string, CanonicalIdentity][] = [];
      for (const entry of Object.values(state.tickers)) {
        if (entry.resolution.status !== 'candidates') continue;
        const suggested = suggestListing(rankTickerEntry(entry, preferredExchanges));
        if (!suggested) continue;
        const identity = resultToIdentity(suggested.candidate);
        dispatch({ type: 'TICKER_RESOLVED', ticker: entry.ticker, identity });
        accepted.push([entry.ticker, identity]);
      }
      if (accepted.length === 0) return;
      const updated = await mappingPersistence.current!.update(account, (mapping) =>
        accepted.reduce(
          (next, [ticker, identity]) => withSavedMapping(next, ticker, identity),
          mapping,
        ),
      );
      if (!isCurrentAccount(account, generation)) return;
      setSavedMappings(readSavedMappings(updated));
      setRememberedCount(countSavedMappings(updated));
      setMappingDoc(updated);
    } catch {
      if (!isCurrentAccount(account, generation)) return;
      setMappingPersistError(
        'Wealthfolio could not save these mappings. They apply to this import.',
      );
    } finally {
      setAccepting(false);
    }
  }

  // --- Always-available mappings & settings actions ------------------------

  const panelKeyFor = (source: string) => source.trim().toUpperCase();

  function clearPanelSearch(source: string) {
    const key = panelKeyFor(source);
    panelSearchSeq.current[key] = (panelSearchSeq.current[key] ?? 0) + 1;
    setPanelSearchBySource((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  async function runPanelSearch(source: string, customQuery?: string): Promise<void> {
    if (!selectedAccountId) return;
    const account = selectedAccountId;
    const generation = accountGenerationRef.current;
    const key = panelKeyFor(source);
    const seq = (panelSearchSeq.current[key] ?? 0) + 1;
    panelSearchSeq.current[key] = seq;
    const queryText = customQuery ?? '';
    // Clear stale results at the start of every search.
    setPanelSearchBySource((prev) => ({
      ...prev,
      [key]: { query: queryText, loading: true, error: null, results: [] },
    }));
    try {
      let results: SymbolSearchResult[] = [];
      let anchorName: string | undefined;
      if (queryText.trim() !== '') {
        // A custom query is a fresh search: never reuse the old anchor name.
        results = dedupeSearchResults(await searchTicker(api, queryText.trim()));
      } else {
        const saved = savedIdentityFor(savedMappings, source);
        let direct: SymbolSearchResult[] = [];
        let directError: unknown;
        if (saved) {
          try {
            direct = await searchTicker(api, saved.providerSymbol ?? saved.symbol);
          } catch (error) {
            directError = error;
          }
        }
        const entryKey = findWizardTickerKey(state.tickers, source);
        const entry = entryKey ? state.tickers[entryKey] : undefined;
        const tradedCurrency = entry?.tradedCurrency ?? saved?.quoteCcy;
        let broadError: unknown;
        const broad = await broadSearch(api, {
          ticker: source,
          ...(tradedCurrency ? { tradedCurrency } : {}),
          onSearchError: (error) => {
            if (broadError === undefined) broadError = error;
          },
        });
        results = dedupeSearchResults(direct, broad.results);
        anchorName = broad.anchorName;
        if (results.length === 0 && (broadError !== undefined || directError !== undefined)) {
          throw broadError ?? directError;
        }
      }
      if (!isCurrentAccount(account, generation) || panelSearchSeq.current[key] !== seq) return;
      setPanelSearchBySource((prev) => ({
        ...prev,
        [key]: {
          query: prev[key]?.query ?? queryText,
          loading: false,
          error: null,
          results,
          ...(anchorName ? { anchorName } : {}),
        },
      }));
    } catch {
      if (!isCurrentAccount(account, generation) || panelSearchSeq.current[key] !== seq) return;
      setPanelSearchBySource((prev) => ({
        ...prev,
        [key]: {
          query: prev[key]?.query ?? queryText,
          loading: false,
          error: 'Wealthfolio could not search this ticker. Try again before importing.',
          results: [],
        },
      }));
    }
  }

  function handleEditingSavedSourceChange(source: string | null): void {
    if (source === null) {
      if (editingSavedSource) clearPanelSearch(editingSavedSource);
      setEditingSavedSource(null);
      return;
    }
    if (!selectedAccountId || mutationsDisabled) return;
    if (editingSavedSource && panelKeyFor(editingSavedSource) !== panelKeyFor(source)) {
      clearPanelSearch(editingSavedSource);
    }
    setEditingSavedSource(source);
    void runPanelSearch(source, undefined);
  }

  function handlePanelQueryChange(source: string, query: string): void {
    const key = panelKeyFor(source);
    setPanelSearchBySource((prev) => {
      const existing = prev[key] ?? {
        query: '',
        loading: false,
        error: null,
        results: [],
      };
      return { ...prev, [key]: { ...existing, query } };
    });
  }

  function handlePanelSearch(source: string, query?: string): void {
    if (mutationsDisabled) return;
    void runPanelSearch(source, query);
  }

  async function handleSelectSavedMapping(
    source: string,
    identity: CanonicalIdentity,
  ): Promise<void> {
    if (!selectedAccountId || mutationsDisabled) return;
    const account = selectedAccountId;
    const generation = accountGenerationRef.current;
    const selectionKey = `${account}:${panelKeyFor(source)}`;
    if (selectingSourceRef.current.has(selectionKey)) return;
    selectingSourceRef.current.add(selectionKey);
    setMappingPersistError(null);
    try {
      const updated = await mappingPersistence.current!.update(account, (mapping) =>
        withSavedMapping(mapping, source, identity),
      );
      if (!isCurrentAccount(account, generation)) return;
      setSavedMappings(readSavedMappings(updated));
      setRememberedCount(countSavedMappings(updated));
      setMappingDoc(updated);
      const wizardKey = findWizardTickerKey(state.tickers, source);
      if (wizardKey) {
        dispatch({ type: 'TICKER_RESOLVED', ticker: wizardKey, identity });
      }
      setEditingSavedSource((current) =>
        current && panelKeyFor(current) === panelKeyFor(source) ? null : current,
      );
      clearPanelSearch(source);
    } catch {
      if (!isCurrentAccount(account, generation)) return;
      setMappingPersistError(
        'Wealthfolio could not save this mapping. The editor stays open so you can retry.',
      );
    } finally {
      selectingSourceRef.current.delete(selectionKey);
    }
  }

  async function handleRemoveSavedMapping(source: string): Promise<void> {
    if (!selectedAccountId || mutationsDisabled) return;
    const account = selectedAccountId;
    const generation = accountGenerationRef.current;
    setMappingPersistError(null);
    try {
      const updated = await mappingPersistence.current!.update(account, (mapping) =>
        withoutSavedMapping(mapping, source),
      );
      if (!isCurrentAccount(account, generation)) return;
      setSavedMappings(readSavedMappings(updated));
      setRememberedCount(countSavedMappings(updated));
      setMappingDoc(updated);
      const wizardKey = findWizardTickerKey(state.tickers, source);
      if (wizardKey) {
        dispatch({
          type: 'TICKER_RESOLUTION_SET',
          ticker: wizardKey,
          resolution: { status: 'pending' },
        });
      }
      if (editingSavedSource && panelKeyFor(editingSavedSource) === panelKeyFor(source)) {
        setEditingSavedSource(null);
        clearPanelSearch(source);
      }
    } catch {
      if (!isCurrentAccount(account, generation)) return;
      setMappingPersistError('Wealthfolio could not remove the remembered mapping. Try again.');
    }
  }

  async function handleForgetAllSavedMappings(): Promise<void> {
    if (!selectedAccountId || mutationsDisabled) return;
    const account = selectedAccountId;
    const generation = accountGenerationRef.current;
    setMappingPersistError(null);
    try {
      const verified = await mappingPersistence.current!.updateAndRead(
        account,
        withoutAllSavedMappings,
      );
      if (!isCurrentAccount(account, generation)) return;
      if (countSavedMappings(verified) !== 0) {
        setMappingPersistError(
          'Wealthfolio did not clear the remembered mappings. Nothing was reset.',
        );
        return;
      }
      setSavedMappings(new Map());
      setRememberedCount(0);
      setMappingDoc(verified);
      setEditingSavedSource(null);
      setPanelSearchBySource({});
      panelSearchSeq.current = {};
      for (const ticker of Object.keys(state.tickers)) {
        dispatch({
          type: 'TICKER_RESOLUTION_SET',
          ticker,
          resolution: { status: 'pending' },
        });
      }
    } catch {
      if (!isCurrentAccount(account, generation)) return;
      setMappingPersistError(
        'Wealthfolio could not clear the remembered mappings. Nothing was reset.',
      );
    }
  }

  async function handleSavePreferredExchanges(exchanges: string[]): Promise<void> {
    if (!selectedAccountId || mutationsDisabled) return;
    const next = exchanges.length > 0 ? exchanges : [...DEFAULT_PREFERRED_EXCHANGES];
    const account = selectedAccountId;
    const generation = accountGenerationRef.current;
    setMappingPersistError(null);
    try {
      const updated = await mappingPersistence.current!.update(account, (mapping) =>
        withPreferredExchanges(mapping, next),
      );
      if (!isCurrentAccount(account, generation)) return;
      setPreferredExchanges(readPreferredExchanges(updated) ?? next);
      setMappingDoc(updated);
    } catch {
      if (!isCurrentAccount(account, generation)) return;
      setMappingPersistError(
        'Wealthfolio could not save the preferred exchanges. Your change was not saved; retry.',
      );
    }
  }

  // --- Import ---------------------------------------------------------------

  const handleImport = useCallback(async () => {
    if (!canImport(state) || !state.batch || !state.accountId) return;
    dispatch({ type: 'IMPORT_STARTED' });
    try {
      const { drafts, fingerprints, sourceRowNumbers } = buildImportPayload(state.batch);

      // Build the asset resolver from resolved tickers.
      const tickerMap = new Map<string, CanonicalIdentity>();
      for (const entry of Object.values(state.tickers)) {
        if (entry.resolution.status === 'resolved') {
          tickerMap.set(entry.ticker, entry.resolution.identity);
        }
      }
      const resolveAsset = async (draft: ActivityDraft) => {
        if (!isAssetBackedActivityType(draft.activityType) || !draft.ticker) return undefined;
        const identity = tickerMap.get(draft.ticker);
        if (!identity) return { symbol: draft.ticker };
        return identityToAsset(identity);
      };

      const result = await runImport(
        ctx.api,
        state.accountId,
        drafts,
        [...fingerprints],
        sourceRowNumbers,
        resolveAsset,
      );

      dispatch({
        type: 'IMPORT_COMPLETE',
        summary: {
          attempted: result.attempted,
          created: result.created,
          skippedDuplicates: result.skippedDuplicates,
          alreadyInAccount: result.alreadyInAccount,
          alreadyInAccountUnlinked: result.alreadyInAccountUnlinked,
          assetsCreated: result.assetsCreated,
          blocked: result.blocked,
          failed: result.failedFingerprints.length,
          failures: result.failures,
          ...(result.fatal ? { fatal: result.fatal } : {}),
          chunkSize: result.chunkSize,
          chunks: result.chunks,
        },
      });
    } catch (err) {
      dispatch({
        type: 'IMPORT_FAILED',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, [ctx.api, state]);

  const handleReset = useCallback(() => {
    dispatch({ type: 'RESET' });
    setLoadedAccountId(null);
    setSavedMappings(new Map());
    setRememberedCount(0);
    setPreferredExchanges([...DEFAULT_PREFERRED_EXCHANGES]);
    setMappingsLoading(false);
    setMappingsReady(false);
    setMappingsLoadError(null);
    setMappingPersistError(null);
    setMappingDoc(undefined);
    setAccepting(false);
    setTickerSearching(null);
    setTickerSearchError(null);
    setEditingSavedSource(null);
    setPanelSearchBySource({});
    panelSearchSeq.current = {};
    selectingSourceRef.current.clear();
  }, []);

  const handleReviewMappings = useCallback(() => {
    if (!state.accountId) return;
    setLoadedAccountId(null);
    setMappingsLoading(true);
    setMappingsReady(false);
    setEditingSavedSource(null);
    setPanelSearchBySource({});
    panelSearchSeq.current = {};
    dispatch({ type: 'SELECT_ACCOUNT', accountId: state.accountId });
    dispatch({ type: 'GOTO', step: 'mapping' });
    setReloadNonce((nonce) => nonce + 1);
  }, [state.accountId]);

  function toggleMappingsSettings() {
    const next = !panelOpen;
    setPanelOpen(next);
    if (next) setPanelFocusNonce((nonce) => nonce + 1);
  }

  function openMappingsSettings() {
    setPanelOpen(true);
    setPanelFocusNonce((nonce) => nonce + 1);
  }

  // --- Render ----------------------------------------------------------------

  const stepIndex = useMemo(() => {
    const order: ImportState['step'][] = [
      'upload',
      'mapping',
      'review',
      'reconcile',
      'importing',
      'done',
    ];
    return order.indexOf(state.step);
  }, [state.step]);

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Revolut Importer</h1>
          <p className="text-muted-foreground text-sm">
            Import Revolut investment CSV statements with explicit symbol review, duplicate-safe
            imports, and full row-level reconciliation.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={toggleMappingsSettings}
          aria-expanded={panelOpen}
          aria-controls="revolut-mappings-settings-panel"
          data-testid="mappings-settings-toggle"
        >
          Mappings &amp; settings
        </Button>
      </div>

      <Stepper current={stepIndex} />

      {panelOpen && (
        <MappingsSettingsPanel
          accounts={state.accounts}
          accountId={state.accountId}
          accountsLoading={accountsLoading}
          accountsError={accountsError}
          onRetryAccounts={() => setAccountsReloadNonce((nonce) => nonce + 1)}
          onSelectAccount={handleSelectAccount}
          mappingsLoading={visibleMappingsLoading}
          mappingsLoadError={mappingsLoadError}
          onRetryMappingsLoad={() => setReloadNonce((nonce) => nonce + 1)}
          savedMappings={visibleSavedMappings}
          rememberedCount={visibleRememberedCount}
          preferredExchanges={visiblePreferredExchanges}
          onSavePreferred={handleSavePreferredExchanges}
          onForgetAll={handleForgetAllSavedMappings}
          mappingPersistError={mappingPersistError}
          mutationsDisabled={mutationsDisabled}
          focusNonce={panelFocusNonce}
          editingSource={editingSavedSource}
          searchBySource={panelSearchBySource}
          onEditingSourceChange={handleEditingSavedSourceChange}
          onQueryChange={handlePanelQueryChange}
          onSearch={handlePanelSearch}
          onSelectReplacement={handleSelectSavedMapping}
          onRemoveSavedMapping={handleRemoveSavedMapping}
        />
      )}

      {state.error && state.step !== 'reconcile' && (
        <Card>
          <CardContent className="p-4">
            <p className="text-destructive text-sm" role="alert">
              {state.error}
            </p>
            <Button variant="outline" size="sm" onClick={() => dispatch({ type: 'CLEAR_ERROR' })}>
              Dismiss
            </Button>
          </CardContent>
        </Card>
      )}

      {state.step === 'upload' && (
        <UploadStep
          onComplete={handleUploadComplete}
          onError={handleUploadError}
          summary={state.upload}
          error={state.error}
        />
      )}

      {state.step === 'mapping' && state.batch && state.upload && (
        <MappingStep
          uploadSummary={state.upload}
          accounts={state.accounts}
          accountId={state.accountId}
          accountsLoading={accountsLoading}
          accountsError={accountsError}
          onRetryAccounts={() => setAccountsReloadNonce((nonce) => nonce + 1)}
          onSelectAccount={handleSelectAccount}
          tickers={state.tickers}
          preferredExchanges={visiblePreferredExchanges}
          mappingsReady={mappingsReady}
          mappingsLoading={visibleMappingsLoading}
          mappingsLoadError={mappingsLoadError}
          rememberedCount={visibleRememberedCount}
          tickerSearching={tickerSearching}
          tickerSearchError={tickerSearchError}
          mappingPersistError={mappingPersistError}
          accepting={accepting}
          onOpenMappingsSettings={openMappingsSettings}
          onResolveTicker={handleResolveTicker}
          onForgetTicker={handleForgetTicker}
          onRetrySearch={handleTickerRetrySearch}
          onAcceptSuggested={handleAcceptSuggested}
          onBack={handleReset}
          onContinue={goToReview}
        />
      )}

      {state.step === 'review' && state.batch && (
        <ReviewStep
          state={state}
          onFilterChange={handleFilterChange}
          onOverrideChange={handleOverrideChange}
          onClearOverrides={handleClearOverrides}
          rebuilding={rebuilding}
          onContinue={goToReconcile}
          onBack={goBackToMapping}
        />
      )}

      {state.step === 'reconcile' && (
        <ReconciliationPanel
          state={state}
          onAcknowledge={handleAcknowledge}
          onImport={handleImport}
          onBack={goBackToReview}
        />
      )}

      {(state.step === 'importing' || state.step === 'done') && state.importSummary && (
        <ImportResult
          summary={state.importSummary}
          onReset={handleReset}
          onReviewMappings={handleReviewMappings}
        />
      )}

      {state.step === 'importing' && !state.importSummary && (
        <Card>
          <CardContent className="p-6">
            <p className="text-muted-foreground">Importing…</p>
          </CardContent>
        </Card>
      )}

      <p className="text-muted-foreground text-xs">Route: {location.pathname}</p>
    </div>
  );
}

function Stepper({ current }: { current: number }) {
  const steps = ['Upload', 'Mapping', 'Review', 'Reconcile', 'Import'];
  return (
    <div className="flex items-center gap-2 text-sm">
      {steps.map((label, i) => {
        const active = i === current;
        const done = i < current;
        return (
          <div key={label} className="flex items-center gap-2">
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                active
                  ? 'bg-primary text-primary-foreground'
                  : done
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-muted text-muted-foreground'
              }`}
            >
              {i + 1}. {label}
            </span>
            {i < steps.length - 1 && <span className="text-muted-foreground">→</span>}
          </div>
        );
      })}
    </div>
  );
}

export default ImporterPage;
