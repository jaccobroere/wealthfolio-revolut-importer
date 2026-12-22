# Wealthfolio integration contract

This addon targets Wealthfolio 3.12.0 and the 3.12.x addon SDK contract.

## Host capabilities used

- declarative manifest contributions: the durable route `revolut-importer`
  (root path omitted under the host-owned `/addons/<addon-id>` mount) and the
  sidebar link `Revolut Import` (icon `files`, order 101);
- runtime compatibility registration of the same sidebar item and route via
  `ctx.sidebar.addItem(...)` and `ctx.router.add({ id, path, render })` at
  `/addons/revolut-importer`; Wealthfolio 3.12 deduplicates a runtime sidebar
  entry that matches the manifest link;
- route rendering through the `render` callback model supported by 3.12, with
  cleanup of the React root and runtime navigation item on disable;
- account enumeration for destination selection;
- activity lookup and import checks for duplicate safety;
- account-scoped import mapping persistence;
- market-data search for user-reviewed instrument identities;
- reviewed activity import through `activities.import` after validation and
  reconciliation;
- bulk activity writes (`activities.saveMany`) only to create a security the
  host does not know yet: the import endpoint stores such activities without a
  security, so one activity per new security is written through the bulk path,
  which creates the asset.

The manifest sets `sdkVersion` and `minWealthfolioVersion` to `3.12.0` and
`enabled` to `true`. It declares the `accounts`, `activities`, and
`market-data` permissions and the purpose of each one. The legacy baseline
`ui` permission is not declared; in 3.12, `ui` is an implicit baseline
capability and requires no manifest entry. Host dependencies are externalized
according to `manifest.json` and match the SDK's exported
`HOST_DEPENDENCIES`; parser dependencies are bundled into the release runtime
closure.

## Compatibility policy

The supported host baseline is Wealthfolio 3.12.0. Its sandboxed SDK supports
the `render` callback route model used here as well as the host-managed
`component` model; this addon keeps the `render` model, and route model changes
require an explicit compatibility review. Navigation is declared durably in
`manifest.json` (`contributes`) with runtime registration retained for
compatibility. A change to addon routes, permission names, activity payloads,
or host dependency behavior requires an explicit compatibility review and
release-note entry.

This file describes the integration boundary for contributors. It is not a
replacement for Wealthfolio's official addon documentation.
