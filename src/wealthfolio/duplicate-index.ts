/**
 * Duplicate detection via activity `metadata` fingerprints.
 *
 * Loads account activities with `activities.getAll(accountId)` and reads only
 * metadata entries whose `importerId` === this add-on's id. Compares
 * `sourceFingerprint` to detect exact duplicates and overlap. Never uses
 * exception-string matching or any destructive protocol.
 *
 * Void policy: metadata fingerprints on voided activities still participate so
 * a voided activity suppresses re-import instead of being resurrected. This
 * matches the content matcher (`existing-match.ts`), which also includes
 * voided activities for suppression but excludes them from extra-copy lists.
 */
import type { ActivityDetails } from '@wealthfolio/addon-sdk';

import { readOwnedMetadata } from './activity-metadata';

/** A set of fingerprints already imported by this add-on for one account. */
export interface DuplicateIndex {
  /** Fingerprints of activities this add-on has already imported. */
  importedFingerprints: Set<string>;
  /**
   * The subset not stored as income (`DIVIDEND`/`CREDIT`). Versions before 0.8.1
   * stored negative rows as income, so only these can be a copy of a charge.
   */
  nonIncomeFingerprints: Set<string>;
}

/**
 * Build a duplicate index from the activities already on the account.
 *
 * Only activities whose `metadata.importerId` === this add-on's id are
 * considered. Other importers' entries (e.g. `degiro-importer`) are ignored,
 * preserving add-on isolation.
 */
export function buildDuplicateIndex(activities: ActivityDetails[]): DuplicateIndex {
  const importedFingerprints = new Set<string>();
  const nonIncomeFingerprints = new Set<string>();
  for (const activity of activities) {
    const meta = readOwnedMetadata(activity);
    if (!meta) continue;
    const fp = meta.sourceFingerprint;
    if (typeof fp !== 'string' || fp.length === 0) continue;
    importedFingerprints.add(fp);
    if (activity.activityType !== 'DIVIDEND' && activity.activityType !== 'CREDIT') {
      nonIncomeFingerprints.add(fp);
    }
  }
  return { importedFingerprints, nonIncomeFingerprints };
}

/**
 * Partition prepared drafts into new rows and exact duplicates.
 *
 * A draft whose fingerprint is already in the index is an exact duplicate and
 * is skipped (zero `saveMany` creates for it on re-import).
 */
export function partitionDuplicates<T extends { fingerprint: string }>(
  drafts: T[],
  index: DuplicateIndex,
): { newDrafts: T[]; duplicateFingerprints: string[] } {
  const newDrafts: T[] = [];
  const duplicateFingerprints: string[] = [];
  for (const d of drafts) {
    if (index.importedFingerprints.has(d.fingerprint)) {
      duplicateFingerprints.push(d.fingerprint);
    } else {
      newDrafts.push(d);
    }
  }
  return { newDrafts, duplicateFingerprints };
}
