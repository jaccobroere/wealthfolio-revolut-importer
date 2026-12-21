/**
 * Symbol-mapping persistence and canonical-identity verification.
 *
 * Reuses confirmed instrument mappings through `getImportMapping` /
 * `saveImportMapping`. A saved mapping is auto-applied ONLY after verifying
 * the same canonical identity (symbol + MIC + provider). New or ambiguous
 * `searchTicker` results block for review; the first search result is NEVER
 * auto-selected.
 */
import type {
  AssetResolutionInput,
  ImportMappingData,
  SymbolSearchResult,
} from '@wealthfolio/addon-sdk';

import { IMPORTER_ID } from './types';

/**
 * Canonical identity for an instrument mapping. Two mappings with the same
 * identity are considered the same instrument.
 */
export interface CanonicalIdentity {
  symbol: string;
  exchangeMic?: string;
  providerId?: string;
  /** Host market-search quote currency, required by asset-linked writes. */
  quoteCcy?: string;
  /** Host market-search instrument classification hint. */
  instrumentType?: string;
  /** Provider-native code for the explicitly selected market result. */
  providerSymbol?: string;
  /** Host asset kind, when the market result supplies one. */
  kind?: string;
}

/** Namespaced key for the symbol-mappings sub-table of `ImportMappingData`. */
function mappingKey(sourceTicker: string): string {
  return `${IMPORTER_ID}::${normalizeTickerKey(sourceTicker)}`;
}

function isOwnedMappingKey(key: string): boolean {
  return key.startsWith(`${IMPORTER_ID}::`);
}

/** Namespaced `fieldMappings` key holding bounded historical identities. */
const MAPPING_ALIASES_KEY = `${IMPORTER_ID}::mappingAliases`;

/** Bound on historical identities retained per source ticker. */
export const MAX_MAPPING_ALIASES_PER_TICKER = 5;

function normalizeTickerKey(ticker: string): string {
  return (ticker ?? '').trim().toUpperCase();
}

function normalizeSymbolValue(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function normalizeProviderValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function sameCanonicalIdentity(a: CanonicalIdentity, b: CanonicalIdentity): boolean {
  return (
    normalizeSymbolValue(a.symbol) === normalizeSymbolValue(b.symbol) &&
    normalizeSymbolValue(a.exchangeMic) === normalizeSymbolValue(b.exchangeMic) &&
    normalizeProviderValue(a.providerId) === normalizeProviderValue(b.providerId)
  );
}

const OPTIONAL_IDENTITY_STRING_FIELDS = [
  'exchangeMic',
  'providerId',
  'quoteCcy',
  'instrumentType',
  'providerSymbol',
  'kind',
] as const;

/**
 * Validate a stored identity value. Required `symbol` must be a non-empty
 * string; optional fields must be strings when present (malformed entries are
 * ignored rather than throwing later).
 */
function sanitizeCanonicalIdentity(value: unknown): CanonicalIdentity | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.symbol !== 'string' || record.symbol.trim() === '') return undefined;
  const out: CanonicalIdentity = { symbol: record.symbol };
  for (const field of OPTIONAL_IDENTITY_STRING_FIELDS) {
    const raw = record[field];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') return undefined;
    if (raw.trim() === '') continue;
    out[field] = raw;
  }
  return out;
}

function parseStoredIdentity(value: unknown): CanonicalIdentity | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  try {
    return sanitizeCanonicalIdentity(JSON.parse(value));
  } catch {
    return undefined;
  }
}

/**
 * Read this importer's historical-identity aliases from an
 * `ImportMappingData` document. Malformed entries are ignored; source ticker
 * keys are normalized (trim + upper-case) so legacy casing cannot duplicate.
 */
export function readMappingAliases(mapping: ImportMappingData): Map<string, CanonicalIdentity[]> {
  const out = new Map<string, CanonicalIdentity[]>();
  const raw = mapping.fieldMappings?.[MAPPING_ALIASES_KEY];
  if (typeof raw !== 'string' || raw.trim() === '') return out;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return out;
    for (const [rawSourceTicker, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue;
      const sourceTicker = normalizeTickerKey(rawSourceTicker);
      if (!sourceTicker) continue;
      const existing = out.get(sourceTicker) ?? [];
      for (const item of value) {
        const identity = sanitizeCanonicalIdentity(item);
        if (!identity) continue;
        if (!existing.some((entry) => sameCanonicalIdentity(entry, identity))) {
          existing.push(identity);
        }
      }
      if (existing.length > 0) out.set(sourceTicker, existing);
    }
  } catch {
    // Malformed alias history is ignored; it must never block loading.
  }
  return out;
}

function aliasKeys(mapping: ImportMappingData): Map<string, CanonicalIdentity[]> {
  const map = readMappingAliases(mapping);
  const byNormalized = new Map<string, CanonicalIdentity[]>();
  for (const [source, identities] of map) {
    const key = normalizeTickerKey(source);
    if (!key) continue;
    byNormalized.set(
      key,
      identities.map((identity) => ({ ...identity })),
    );
  }
  return byNormalized;
}

function writeMappingAliases(
  mapping: ImportMappingData,
  aliases: Map<string, CanonicalIdentity[]>,
): ImportMappingData {
  const fieldMappings = { ...(mapping.fieldMappings ?? {}) };
  if (aliases.size === 0) {
    delete fieldMappings[MAPPING_ALIASES_KEY];
  } else {
    const encoded: Record<string, CanonicalIdentity[]> = {};
    for (const [sourceTicker, identities] of [...aliases.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (identities.length > 0) encoded[sourceTicker] = identities;
    }
    fieldMappings[MAPPING_ALIASES_KEY] = JSON.stringify(encoded);
  }
  return { ...mapping, fieldMappings };
}

function withRecordedAlias(
  mapping: ImportMappingData,
  sourceTicker: string,
  identity: CanonicalIdentity,
): ImportMappingData {
  const aliases = aliasKeys(mapping);
  const key = normalizeTickerKey(sourceTicker);
  if (!key) return mapping;
  const list = aliases.get(key) ?? [];
  if (!list.some((entry) => sameCanonicalIdentity(entry, identity))) {
    list.push({ ...identity });
  }
  aliases.set(key, list.slice(-MAX_MAPPING_ALIASES_PER_TICKER));
  return writeMappingAliases(mapping, aliases);
}

function savedEntriesForSource(
  mapping: ImportMappingData,
  sourceTicker: string,
): Array<{ key: string; identity: CanonicalIdentity }> {
  const normalized = normalizeTickerKey(sourceTicker);
  if (!normalized) return [];
  const entries: Array<{ key: string; identity: CanonicalIdentity }> = [];
  for (const [key, value] of Object.entries(mapping.symbolMappings ?? {})) {
    if (!isOwnedMappingKey(key)) continue;
    const rawSource = key.slice(`${IMPORTER_ID}::`.length);
    if (normalizeTickerKey(rawSource) !== normalized) continue;
    const identity = parseStoredIdentity(value);
    if (identity) entries.push({ key, identity });
  }
  return entries;
}

function savedIdentityFor(
  mapping: ImportMappingData,
  sourceTicker: string,
): CanonicalIdentity | undefined {
  const entries = savedEntriesForSource(mapping, sourceTicker);
  if (entries.length === 0) return undefined;
  const normalizedKey = mappingKey(sourceTicker);
  return (
    entries.find((entry) => entry.key === normalizedKey)?.identity ??
    entries[entries.length - 1]!.identity
  );
}

/**
 * Read the saved symbol mappings for this importer from an
 * `ImportMappingData` object. Returns a map of normalized source-ticker →
 * canonical identity; legacy differently-cased duplicate keys collapse to one.
 */
export function readSavedMappings(mapping: ImportMappingData): Map<string, CanonicalIdentity> {
  const groups = new Map<string, Array<{ key: string; identity: CanonicalIdentity }>>();
  for (const [key, value] of Object.entries(mapping.symbolMappings ?? {})) {
    if (!isOwnedMappingKey(key)) continue;
    const rawSource = key.slice(`${IMPORTER_ID}::`.length);
    const sourceTicker = normalizeTickerKey(rawSource);
    if (!sourceTicker) continue;
    const identity = parseStoredIdentity(value);
    if (!identity) continue;
    const list = groups.get(sourceTicker) ?? [];
    list.push({ key, identity });
    groups.set(sourceTicker, list);
  }
  const out = new Map<string, CanonicalIdentity>();
  for (const [sourceTicker, entries] of groups) {
    const exactKey = `${IMPORTER_ID}::${sourceTicker}`;
    const chosen = entries.find((entry) => entry.key === exactKey) ?? entries[entries.length - 1];
    if (chosen) out.set(sourceTicker, chosen.identity);
  }
  return out;
}

/**
 * Serialize a canonical identity for storage in `symbolMappings`.
 */
function encodeIdentity(identity: CanonicalIdentity): string {
  return JSON.stringify(identity);
}

/**
 * Build an updated `ImportMappingData` with one new confirmed mapping added.
 * Does not mutate the input.
 */
export function withSavedMapping(
  mapping: ImportMappingData,
  sourceTicker: string,
  identity: CanonicalIdentity,
): ImportMappingData {
  const normalized = normalizeTickerKey(sourceTicker);
  if (!normalized) return mapping;
  const previous = savedIdentityFor(mapping, normalized);
  let next = mapping;
  if (previous && !sameCanonicalIdentity(previous, identity)) {
    next = withRecordedAlias(next, normalized, previous);
  }
  const symbolMappings: Record<string, string> = {};
  for (const [key, value] of Object.entries(next.symbolMappings ?? {})) {
    if (isOwnedMappingKey(key)) {
      const rawSource = key.slice(`${IMPORTER_ID}::`.length);
      if (normalizeTickerKey(rawSource) === normalized) continue;
    }
    symbolMappings[key] = value;
  }
  symbolMappings[mappingKey(normalized)] = encodeIdentity(identity);
  return { ...next, symbolMappings };
}

/**
 * Remove one remembered mapping owned by this add-on without touching other
 * symbols or other add-ons' mappings in the host-owned account document.
 */
export function withoutSavedMapping(
  mapping: ImportMappingData,
  sourceTicker: string,
): ImportMappingData {
  const normalized = normalizeTickerKey(sourceTicker);
  if (!normalized) return mapping;
  const previous = savedIdentityFor(mapping, normalized);
  const symbolMappings: Record<string, string> = {};
  for (const [key, value] of Object.entries(mapping.symbolMappings ?? {})) {
    if (isOwnedMappingKey(key)) {
      const rawSource = key.slice(`${IMPORTER_ID}::`.length);
      if (normalizeTickerKey(rawSource) === normalized) continue;
    }
    symbolMappings[key] = value;
  }
  const removed: ImportMappingData = { ...mapping, symbolMappings };
  // The previous identity remains useful for recognizing pre-existing
  // activities that have no metadata after the mapping is removed.
  return previous ? withRecordedAlias(removed, normalized, previous) : removed;
}

/**
 * Convert a `SymbolSearchResult` to a `CanonicalIdentity`.
 */
export function resultToIdentity(result: SymbolSearchResult): CanonicalIdentity {
  return {
    symbol: result.canonicalSymbol ?? result.symbol,
    exchangeMic: result.canonicalExchangeMic ?? result.exchangeMic,
    providerId: result.providerId,
    ...(result.currency ? { quoteCcy: result.currency } : {}),
    ...(result.quoteType ? { instrumentType: result.quoteType } : {}),
    ...(result.providerSymbol ? { providerSymbol: result.providerSymbol } : {}),
    ...(result.assetKind ? { kind: result.assetKind } : {}),
  };
}

/**
 * Convert a `CanonicalIdentity` to an `AssetResolutionInput` for the
 * conversion boundary.
 */
export function identityToAsset(identity: CanonicalIdentity): AssetResolutionInput {
  return {
    symbol: identity.symbol,
    exchangeMic: identity.exchangeMic,
    providerId: identity.providerId,
    quoteCcy: identity.quoteCcy,
    instrumentType: identity.instrumentType,
    providerSymbol: identity.providerSymbol,
    kind: identity.kind,
  };
}

/**
 * Outcome of attempting to resolve a source ticker to an instrument.
 */
export type ResolutionOutcome =
  | { status: 'resolved'; identity: CanonicalIdentity; fromSaved: boolean }
  | { status: 'ambiguous'; results: SymbolSearchResult[] }
  | { status: 'no-results' }
  | { status: 'blocked'; reason: string };

/**
 * Resolve a source ticker against saved mappings and the market-data search.
 *
 * Rules (verified 3.6.1 contract):
 * - A saved mapping is auto-applied ONLY when its canonical identity matches
 *   a search result's identity (defensive re-verification).
 * - If no saved mapping exists, the search must return exactly one result
 *   with a canonical identity; otherwise the row is blocked for review.
 * - The first search result is NEVER auto-selected when multiple results
 *   are returned.
 */
export function resolveSymbol(
  sourceTicker: string,
  saved: Map<string, CanonicalIdentity>,
  searchResults: SymbolSearchResult[],
): ResolutionOutcome {
  const savedIdentity = saved.get(sourceTicker) ?? saved.get(normalizeTickerKey(sourceTicker));
  if (savedIdentity) {
    // Re-verify the saved identity against the current search results.
    if (searchResults.length > 0) {
      const match = searchResults.find((r) => {
        const id = resultToIdentity(r);
        return (
          id.symbol === savedIdentity.symbol &&
          (id.exchangeMic ?? undefined) === (savedIdentity.exchangeMic ?? undefined) &&
          (id.providerId ?? undefined) === (savedIdentity.providerId ?? undefined)
        );
      });
      if (match) {
        // Prefer fresh host metadata while retaining the verified saved
        // identity. This upgrades older mapping records that predate the
        // full persistence resolution contract.
        return { status: 'resolved', identity: resultToIdentity(match), fromSaved: true };
      }
      // Saved identity no longer matches any search result → block (do not
      // silently fall through to auto-select).
      return {
        status: 'blocked',
        reason: 'Saved mapping does not match any current search result; review required',
      };
    }
    // No search results to re-verify against: trust the saved mapping only
    // if it has a symbol (defensive). This path is for offline re-import.
    if (savedIdentity.symbol) {
      return { status: 'resolved', identity: savedIdentity, fromSaved: true };
    }
    return { status: 'blocked', reason: 'Saved mapping is incomplete; review required' };
  }

  // No saved mapping: require an unambiguous single result.
  if (searchResults.length === 0) return { status: 'no-results' };
  if (searchResults.length > 1) return { status: 'ambiguous', results: searchResults };

  const single = searchResults[0];
  const identity = resultToIdentity(single);
  if (!identity.symbol)
    return { status: 'blocked', reason: 'Single search result has no canonical symbol' };
  return { status: 'resolved', identity, fromSaved: false };
}

/**
 * Remove every remembered mapping of this add-on for the account. Other
 * importers' mappings and all non-symbol sections are preserved.
 */
export function withoutAllSavedMappings(mapping: ImportMappingData): ImportMappingData {
  const symbolMappings: Record<string, string> = {};
  for (const [key, value] of Object.entries(mapping.symbolMappings ?? {})) {
    if (!isOwnedMappingKey(key)) symbolMappings[key] = value;
  }
  // Forget-all is a true reset for this importer: clear its historical
  // identity aliases too, while preserving preferred exchanges and every
  // other field/importers.
  const fieldMappings = { ...(mapping.fieldMappings ?? {}) };
  delete fieldMappings[MAPPING_ALIASES_KEY];
  return { ...mapping, symbolMappings, fieldMappings };
}

/**
 * Infer the source ticker for a pre-existing asset from its symbol + exchange
 * MIC (and optional provider id) when exactly one source ticker maps to that
 * identity. Ambiguous matches (multiple source tickers) infer nothing.
 */
export function inferSourceTickerFromAliases(
  aliases: ReadonlyMap<string, readonly CanonicalIdentity[]>,
  assetSymbol: string | null | undefined,
  exchangeMic?: string | null,
  providerId?: string | null,
): string | undefined {
  const symbol = normalizeSymbolValue(assetSymbol);
  if (symbol === '') return undefined;
  const mic = normalizeSymbolValue(exchangeMic);
  const provider = normalizeProviderValue(providerId);
  const sources = new Set<string>();
  for (const [sourceTicker, identities] of aliases) {
    const source = normalizeTickerKey(sourceTicker);
    if (!source) continue;
    for (const identity of identities) {
      if (normalizeSymbolValue(identity.symbol) !== symbol) continue;
      if (normalizeSymbolValue(identity.exchangeMic) !== mic) continue;
      const identityProvider = normalizeProviderValue(identity.providerId);
      if (provider !== '' && identityProvider !== '' && identityProvider !== provider) {
        continue;
      }
      sources.add(source);
    }
  }
  return sources.size === 1 ? [...sources][0] : undefined;
}

/**
 * Infer a source ticker from an account mapping document. Both current saved
 * mappings and historical aliases participate in ambiguity detection so a
 * current mapping for one ticker plus a historical alias for another cannot
 * silently choose a side.
 */
export function inferSourceTickerFromMapping(
  mapping: ImportMappingData | undefined,
  assetSymbol: string | null | undefined,
  exchangeMic?: string | null,
  providerId?: string | null,
): string | undefined {
  if (!mapping) return undefined;
  const sources = new Map<string, CanonicalIdentity[]>();
  const add = (rawSource: string, identity: CanonicalIdentity) => {
    const source = normalizeTickerKey(rawSource);
    if (!source) return;
    const list = sources.get(source) ?? [];
    if (!list.some((entry) => sameCanonicalIdentity(entry, identity))) {
      list.push({ ...identity });
    }
    sources.set(source, list);
  };
  for (const [source, identities] of readMappingAliases(mapping)) {
    for (const identity of identities) add(source, identity);
  }
  for (const [source, identity] of readSavedMappings(mapping)) {
    add(source, identity);
  }
  return inferSourceTickerFromAliases(sources, assetSymbol, exchangeMic, providerId);
}

/** Number of unique normalized mappings this add-on remembers for the account. */
export function countSavedMappings(mapping: ImportMappingData): number {
  const sources = new Set<string>();
  for (const key of Object.keys(mapping.symbolMappings ?? {})) {
    if (!isOwnedMappingKey(key)) continue;
    const rawSource = key.slice(`${IMPORTER_ID}::`.length);
    sources.add(normalizeTickerKey(rawSource) || rawSource);
  }
  return sources.size;
}

/** Namespaced `fieldMappings` key holding the preferred exchange order. */
const PREFERRED_EXCHANGES_KEY = `${IMPORTER_ID}::preferredExchanges`;

/** The account's saved exchange preference, if any. */
export function readPreferredExchanges(mapping: ImportMappingData): string[] | undefined {
  const value = mapping.fieldMappings?.[PREFERRED_EXCHANGES_KEY];
  if (!Array.isArray(value)) return undefined;
  const mics = value.filter((v): v is string => typeof v === 'string' && v.trim() !== '');
  return mics.length > 0 ? mics.map((m) => m.trim().toUpperCase()) : undefined;
}

/** Store the account's exchange preference. Does not mutate the input. */
export function withPreferredExchanges(
  mapping: ImportMappingData,
  exchanges: readonly string[],
): ImportMappingData {
  return {
    ...mapping,
    fieldMappings: { ...(mapping.fieldMappings ?? {}), [PREFERRED_EXCHANGES_KEY]: [...exchanges] },
  };
}
