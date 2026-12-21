/**
 * Safe parsing of activity metadata stored on host activities.
 *
 * The host may store metadata as a JSON string or a structured object. Only
 * metadata owned by this importer (`importerId === IMPORTER_ID`) is trusted;
 * foreign importers' entries are ignored.
 */
import type { ActivityDetails } from '@wealthfolio/addon-sdk';

import { IMPORTER_ID } from './types';

/** Read an activity's metadata as a plain object, or undefined when absent/malformed. */
export function readActivityMetadata(
  activity: Pick<ActivityDetails, 'metadata'>,
): Record<string, unknown> | undefined {
  const meta = activity.metadata as unknown;
  if (meta == null) return undefined;
  if (typeof meta === 'string') {
    try {
      const parsed: unknown = JSON.parse(meta);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }
  if (typeof meta === 'object' && !Array.isArray(meta)) return meta as Record<string, unknown>;
  return undefined;
}

/** Read an activity's metadata only when it belongs to this importer. */
export function readOwnedMetadata(
  activity: Pick<ActivityDetails, 'metadata'>,
): Record<string, unknown> | undefined {
  const meta = readActivityMetadata(activity);
  return meta && meta.importerId === IMPORTER_ID ? meta : undefined;
}

/** Read this importer's non-empty `sourceTicker` from owned metadata. */
export function readOwnedSourceTicker(
  activity: Pick<ActivityDetails, 'metadata'>,
): string | undefined {
  const meta = readOwnedMetadata(activity);
  const ticker = meta?.sourceTicker;
  return typeof ticker === 'string' && ticker.trim() !== '' ? ticker.trim() : undefined;
}
