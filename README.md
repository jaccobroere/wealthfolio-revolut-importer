# Revolut Investment Importer for Wealthfolio

Import a Revolut investment CSV into Wealthfolio with strict validation,
explicit ticker review, reconciliation diagnostics, and duplicate-safe writes.

This addon is designed for Wealthfolio 3.12.0+. It reads the exported file
locally; it does not connect to Revolut and does not send your statement to a
service.

[Install](docs/INSTALL.md) · [Input format](docs/FORMAT.md) · [Privacy](docs/PRIVACY.md) · [Contributing](CONTRIBUTING.md)

## Compatibility

- Wealthfolio: >= 3.12.0
- Add-on SDK: 3.12.x (built against 3.12.0)

| Component     | Supported version or format                  |
| ------------- | -------------------------------------------- |
| Wealthfolio   | >= 3.12.0                                    |
| Addon package | `wealthfolio-revolut-importer-<version>.zip` |
| Source file   | Revolut investment CSV schema v1             |
| License       | MIT; see [LICENSE](LICENSE)                  |

## Install a release

1. Download the addon ZIP and `SHA256SUMS` from a GitHub Release.
2. Verify the download:

   ```sh
   shasum -a 256 -c SHA256SUMS
   ```

3. Install the verified ZIP from Wealthfolio's addon settings.
4. Open the Revolut importer and follow the review steps before importing.

See the complete [installation guide](docs/INSTALL.md).

## Import workflow

1. Export the investment CSV from Revolut.
2. Select the file and the Wealthfolio account that should receive the data.
3. Review every ticker and confirm the listing you hold. Listings are ranked by instrument, then
   the currency you traded in, then your preferred exchanges (editable, saved per account). You
   can search any other ticker or name, and accept all suggested listings in one click.
4. Inspect validation, duplicate, rounding, and reconciliation messages.
5. Import only after the review is complete.

Mappings are scoped to the selected Wealthfolio account. The **Mappings &
settings** panel is available from the page header on every step, including
before uploading a file: choose the destination account, review every
remembered mapping (symbol, exchange MIC, quote currency, instrument type and
provider symbol), search and replace a mapping, remove one, edit preferred
exchanges, or forget all mappings for that account. Mappings persist through
one shared queue and stay in sync with the mapping step for the current
statement.

Repeating the same import, or importing overlapping date ranges, is protected
by stable row fingerprints and content checks. If a ticker's saved mapping
changed to another listing, existing activities are still recognized through
their shared source ticker (from importer metadata, seeded sibling rows, or
bounded historical mapping aliases), so a full-history re-import does not
duplicate them. Ticker-bearing cash/credit rows (for example a commission
refund) are treated as cash and need no mapping. Changing the account or a
mapping requires a new reconciliation acknowledgement. If Wealthfolio rejects
a draft, the importer shows safe row-level diagnostics without exposing
statement data. If Wealthfolio no longer recognizes a remembered mapping, the
mapping step shows its current choices so you can replace or remove the stale
mapping; it never leaves the import blocked without a recovery action.
"Forget remembered mappings" clears every mapping and alias history this
importer saved for the selected account while preserving preferred exchanges
and other importers' data.

## Supported CSV content

The importer accepts the eight-column Revolut investment schema. Column order
may vary, but names must match exactly and there must be no missing, extra, or
duplicate columns.

Supported source types are:

- `BUY - MARKET` and `SELL - MARKET`;
- `CASH TOP-UP` and `CASH WITHDRAWAL`;
- `DIVIDEND`;
- `COMMISSION REFUND` and `REWARD` credits.

Currency values, signed amounts, quantities, prices, and FX rates are validated
strictly. Displayed-price rounding differences are reported as diagnostics;
they do not silently change the source totals.

A negative dividend, commission refund, or reward is imported as a cash charge,
with a note in the review. A negative sale or top-up, an invalid or unsupported
row, and a line with missing or extra fields block the import until you correct
or ignore them in the review step. You do not need to edit the CSV.

See [the input-format reference](docs/FORMAT.md) for the exact columns and
validation rules.

## Safety and privacy

- The addon processes the selected CSV locally inside Wealthfolio.
- Tickers are reviewed explicitly; the addon does not guess silently.
- Duplicate and overlapping imports are checked before writes.
- Every row is accounted for as imported, duplicate, invalid, unsupported, or
  otherwise intentionally handled.
- This public repository contains synthetic fixtures only. Real statements and
  local acceptance baselines are never committed or published.

Read the [privacy policy](docs/PRIVACY.md) for the repository and release
guarantees.

## Limitations

- Only the documented Revolut investment CSV schema is supported; other Revolut
  exports are not interchangeable.
- Instrument mapping requires user review and a Wealthfolio market-data match.
- Wealthfolio stores amounts without a sign, so a negative dividend is recorded
  as a cash charge. This keeps your cash right, but dividend income stays gross.
- Activities imported by older versions are not rewritten. See the
  [0.8.1 release notes](docs/releases/0.8.1.md) if an earlier statement contained
  negative amounts.
- The addon does not provide investment, tax, or accounting advice.
- A release ZIP is an addon package, not a standalone broker client.

## Development

```sh
pnpm install
pnpm check
```

Public verification uses synthetic fixtures. Real-statement acceptance is a
separate local-only release gate. See [CONTRIBUTING.md](CONTRIBUTING.md) and the
[development guide](docs/DEVELOPMENT.md).
