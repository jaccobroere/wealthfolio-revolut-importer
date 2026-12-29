# Changelog

Changes that affect users or maintainers are recorded here. Release-specific
notes live under [`docs/releases/`](docs/releases/).

## 0.8.1 — 2026-12-29

- Fixed: a negative `DIVIDEND`, `COMMISSION REFUND`, or `REWARD` no longer
  imports as positive income. It is recorded as a cash charge (`FEE`) with a note
  in the review step and its own total in the reconciliation.
- Fixed: a negative `SELL - MARKET` or `CASH TOP-UP` no longer imports as a
  positive amount. It blocks the import until it is corrected or ignored in the
  review step. Negative `CASH WITHDRAWAL` and `BUY - MARKET` rows import as
  before.
- Fixed: values beyond the eighth field of a line are no longer dropped silently,
  and a misplaced quote no longer hides the lines after it. Malformed lines are
  listed by their line number, counted as invalid, and can be corrected or
  ignored in the review step.

## 0.8.0 — 2026-12-22

- Changed: modernized the manifest and runtime contract for Wealthfolio 3.12.0.
  The manifest now targets `sdkVersion`/`minWealthfolioVersion` `3.12.0`, sets
  `enabled: true`, declares durable `contributes` route and sidebar link for
  `revolut-importer`, and uses the `/addons/revolut-importer` route namespace.
  Runtime sidebar and route registration is retained for host compatibility.
- Changed: removed the legacy baseline `ui` permission while preserving the
  `accounts`, `activities`, and `market-data` permissions and purposes.
- Changed: aligned `hostDependencies` and peer dependencies with SDK 3.12.0
  `HOST_DEPENDENCIES`, updated development dependencies to the 3.12 line, and
  pinned the disposable integration host to Wealthfolio 3.12.0.
- Unchanged: CSV parsing, validation, ticker mapping, reconciliation,
  duplicate protection, and import behavior.

## 0.7.0 — 2026-12-22

- Fixed: re-importing a full history no longer creates duplicates after a
  ticker's saved mapping changes to another listing. Existing activities are
  matched across mapped symbols when they share the same source ticker
  (from importer metadata, seeded sibling rows, or bounded historical mapping
  aliases), while conflicting source tickers and cash/credit ticker-only
  matches are rejected. Voided activities still suppress re-import but are
  not listed as extra copies.
- Fixed: ticker-bearing cash and credit rows (such as a `COMMISSION REFUND`
  with a ticker) are treated as cash: no mapping is required, no asset is
  resolved, the symbol is empty, and re-imports match as cash rather than as
  an unlinked asset activity. Asset-backed rows with a missing ticker are
  blocked with a safe validation reason.
- Added: an always-available **Mappings & settings** panel, reachable on every
  step including before upload. It shows and edits every remembered mapping
  for the selected account (broad search with ranked listings, custom query,
  individual removal, preferred exchanges, forget-all) and keeps the mapping
  step in sync. Mappings persist through one shared queue with account-switch
  guards and request sequencing.
- Changed: metadata `importerVersion` now records the actual package/manifest
  version instead of a hardcoded `0.2.0`.

## 0.6.1 — 2026-09-27

- Fixed: clearing remembered mappings now waits for every in-flight mapping
  update, verifies the saved account mapping document, and reports a failure
  instead of presenting a false successful reset.
- Fixed: import failures now identify safe host categories such as an
  unavailable destination account or validation field, without exposing
  statement values or retrying an ambiguous write.

## 0.6.0 — 2026-09-26

- Changed: security search is broad (ISIN/ticker, related tickers and names)
  and listings are ranked by instrument, then traded currency, then preferred
  exchanges. "Accept suggested listings" replaces the single-result bulk
  action and only takes a same-instrument listing in the traded currency that
  is strictly first on exchange preference.
- Added: a free-text search per security, richer result details (exchange,
  MIC, currency, name), and changing a confirmed mapping.
- Added: preferred exchanges, editable and saved per account.
- Added: "Forget remembered mappings" for the selected account.
- Fixed: remembered euro listings were reported as stale because they were
  re-verified against a search that only returns the primary listing.

## 0.5.0 — 2026-09-25

- Fixed: re-importing a full history re-added activities. Rows are now matched
  against the destination account on type, day, currency and value before
  writing; host-reported duplicates are still honored.
- Fixed: activities for a ticker Wealthfolio did not know yet were stored
  without a security (the 3.6.1 import endpoint never creates assets). The
  importer seeds the security through `activities.saveMany` and links the
  remaining activities to it. Adds the `activities.saveMany` permission.
- Fixed: identical same-day activities (e.g. equal top-ups, or equal
  commission refunds on different tickers) were collapsed by Wealthfolio's
  day-level duplicate key. Repeats now carry a numbered comment.
- Fixed: trades are sent with `Total Amount ÷ Quantity` as unit price, and the
  source `FX Rate` is no longer forwarded; both made Wealthfolio's cash totals
  drift from the statement.
- Added: an _Already in Wealthfolio_ section in the reconcile step, a security
  column in the review table, and mapped tickers in the net-position table.

## 0.4.0 — 2026-09-15

- Added: fix problem rows in the review step instead of editing the CSV. Any
  row expands into per-row controls to edit its source values (with a live
  preview of how the corrected row validates) or ignore it. Ignored rows become
  a new `ignored` outcome with its own review category, so every row still
  produces exactly one outcome; edited rows are flagged in the review table and
  the reconcile step summarizes every change before acknowledgement. Overrides
  are never written back to the source file.
- Fixed: an edit that turned an invalid row into a valid trade could introduce a
  ticker the mapping step never saw, and Import would write it against an
  unverified symbol. Ticker entries are re-derived after every rebuild; new
  tickers block until confirmed, confirmed ones keep their resolution.
- Fixed: drafts, fingerprints, and source row numbers are now derived from one
  filtered list (`buildImportPayload`). They are zipped positionally, so
  excluding any row previously desynchronized them — failing the length guard,
  and mispairing idempotency keys had that guard not been there.
- Fixed: Import is blocked when the batch would write nothing, and when
  re-running validation after a reviewer decision fails (previously silent).
- Fixed: the reconciliation report is computed by an effect whenever the
  reconcile step lacks one, replacing a `queueMicrotask` ordering hack that
  could leave Import permanently blocked when a rebuild landed just after
  Continue was clicked.

## 0.3.0 — 2026-08-03

- Chunked the host `activities.import` call into fixed-size batches (default
  100 per chunk, configurable via `RunImportOptions.chunkSize`). Large
  Revolut statements no longer fail at the final submit step, and a single
  bad row or per-chunk host error no longer takes down a 200+ row batch.
  Only a complete host outage (every chunk throwing) is fatal; per-chunk
  failures are surfaced as per-row failures with sanitized messages.
- Dodged the Wealthfolio 3.6.1 host sandbox's `es-module-lexer` rewriter
  by dispatching `activities.import` through `Reflect.get`, so the
  `import` identifier is never in the call position of the minified
  bundle. The 3.6.1 host image SHA is recorded in `src/wealthfolio/api.ts`.
- Bumped the metadata `IMPORTER_VERSION` to `0.2.0` so the new release
  is forward-distinguishable from prior 0.1.x metadata on the host.

## 0.2.7

- Added a strongly masked, instrument-bearing account-statement fixture and
  disposable-host E2E proof for mapping, `activities.import`, persistence, and
  duplicate re-import.
- CI now builds the current declared add-on archive and runs the browser E2E
  suite against the pinned Wealthfolio 3.6.1 host.

## 0.2.4

- Made stale remembered ticker mappings visible, replaceable, and safely
  removable within the selected account.
- Added mapping search/retry and start-over recovery actions, plus a safe
  return-to-mapping path after a host-level bulk-write rejection.

## 0.2.3

- Added native drag-and-drop CSV upload feedback and corrected account-scoped
  activity conversion and mapping persistence.
- Removed the release self-attestation artifact; release publication now relies
  on reproducible public validation and package checks.

## 0.2.2

- Restored the runtime sidebar entry and `/addon/revolut-importer` route
  required by the Wealthfolio 3.6.1 host. This makes the importer visible and
  reachable after installation.

## 0.2.1

- Same as 0.2.0 (the v0.2.0 tag was burned: its release workflow failed on an
  attestation-version mismatch before any artifact was published).

## 0.2.0

- Manifest-declared sidebar navigation (`contributes.links.sidebar`); runtime
  registers only the route renderer whose id matches the manifest route id.
- Host dependencies derived from the SDK `HOST_DEPENDENCIES` map (single source
  of truth across Vite externals, manifest, and peer dependencies).
- Source-level sandbox-contract scan rejecting browser storage and direct
  networking APIs.
- `@wealthfolio/addon-sdk` dev dependency pinned to `~3.6.1`.
- Standardized to a named `enable` export (was a default export).
- No change to import parsing semantics.

## 0.1.0

- Wealthfolio 3.6.1 addon for Revolut investment CSV imports.
- Explicit ticker mapping with account-scoped persistence.
- Strict currency, amount, quantity, FX, duplicate, overlap, and reconciliation
  validation.
- Deterministic versioned ZIP packaging, checksums, privacy scanning, and
  tag-based release validation.
