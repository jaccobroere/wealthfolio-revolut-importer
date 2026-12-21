/**
 * Public surface of the Revolut Wealthfolio adapter layer.
 *
 * The conversion boundary (`convert-activity.ts`) is the only module that
 * imports `@wealthfolio/addon-sdk` activity types at runtime; the other
 * modules import SDK *types* for signatures only.
 */
export type {
  ActivityMetadataV1,
  ImportChunkResult,
  ImportFlowResult,
  PreparedDraft,
} from './types';
export { IMPORTER_ID, IMPORTER_VERSION, SOURCE_SCHEMA_VERSION, SOURCE_TYPE } from './types';
export {
  buildMetadata,
  toActivityCreate,
  toActivityImport,
  toSdkActivityType,
  toSdkSubtype,
} from './convert-activity';
export {
  getAllAccounts,
  getActivities,
  checkImport,
  importCheckedActivities,
  saveCreates,
  getImportMapping,
  saveImportMapping,
  searchTicker,
} from './api';
export type { ActivityCreate } from './api';
export { buildDuplicateIndex, partitionDuplicates } from './duplicate-index';
export type { DuplicateIndex } from './duplicate-index';
export {
  countSavedMappings,
  identityToAsset,
  inferSourceTickerFromAliases,
  inferSourceTickerFromMapping,
  readMappingAliases,
  readPreferredExchanges,
  readSavedMappings,
  resolveSymbol,
  resultToIdentity,
  withPreferredExchanges,
  withSavedMapping,
  withoutAllSavedMappings,
  withoutSavedMapping,
} from './symbol-mappings';
export type { CanonicalIdentity, ResolutionOutcome } from './symbol-mappings';
export {
  readActivityMetadata,
  readOwnedMetadata,
  readOwnedSourceTicker,
} from './activity-metadata';
export { prepareDrafts, runImport, DEFAULT_IMPORT_CHUNK_SIZE } from './import';
export type { RunImportOptions } from './import';
