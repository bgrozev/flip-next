import { useCallback, useMemo } from 'react';

import { SCHEMA_VERSION } from '../core/model';
import { ModeId } from '../modes';
import { createVersionedCodec } from '../util/storage';

/**
 * The map zoom, remembered per mode.
 *
 * A mode's `defaultZoom` says how wide its picture is — flocking spans miles
 * of jumprun, a landing pattern spans hundreds of feet — but it is a STARTING
 * point, not a preference: a flocker who zooms in to read the spot against the
 * ground should find that zoom again after a trip through another mode, rather
 * than being pulled back out to the default every time.
 *
 * Same shape as the other per-mode records (`flip.pattern.byMode`): the mode's
 * own default applies until the user has zoomed in that mode, and each mode's
 * value is independent, since the zoom describes the picture and the picture
 * is what the mode changes.
 */

/** Loose bounds — the point is to reject junk, not to police the map. */
const MIN_ZOOM = 1;
const MAX_ZOOM = 24;

export function migrateZoomByMode(doc: unknown): Record<string, number> {
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return {};
  }

  const out: Record<string, number> = {};

  for (const [modeId, zoom] of Object.entries(doc as Record<string, unknown>)) {
    if (typeof zoom === 'number' && Number.isFinite(zoom) && zoom >= MIN_ZOOM && zoom <= MAX_ZOOM) {
      out[modeId] = zoom;
    }
  }

  return out;
}

export interface UseModeZoomResult {
  /**
   * What the map should open at: what the user last left this mode on, else
   * the mode's own default. Undefined means the map's own default applies.
   */
  zoom: number | undefined;
  /** Record where the user settled, for the mode they are in now. */
  recordZoom: (zoom: number) => void;
}

const KEY = 'flip.map.zoomByMode';
const codec = createVersionedCodec(SCHEMA_VERSION, migrateZoomByMode);

function readZoomByMode(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(KEY);

    return raw === null ? {} : codec.parse(raw);
  } catch {
    return {};
  }
}

/**
 * Deliberately NOT React state. The zoom is recorded every time the map
 * settles, and as state each record re-rendered the whole app — every
 * panel and every map layer — once per zoom step, which is what made
 * zooming stall. Nothing on screen needs it: the map already shows the zoom
 * it just reported. It only matters the next time a mode opens, so it is
 * read then.
 */
export function useModeZoom(modeId: ModeId, defaultZoom?: number): UseModeZoomResult {
  const zoom = useMemo(() => readZoomByMode()[modeId] ?? defaultZoom, [modeId, defaultZoom]);

  const recordZoom = useCallback(
    (next: number) => {
      const zoomByMode = readZoomByMode();

      // The map reports its zoom on load as well as after a gesture, so this
      // arrives with an unchanged value on every mode switch.
      if (zoomByMode[modeId] === next) {
        return;
      }

      try {
        window.localStorage.setItem(KEY, codec.stringify({ ...zoomByMode, [modeId]: next }));
      } catch {
        // Storage full or blocked: the zoom just is not remembered.
      }
    },
    [modeId]
  );

  return { zoom, recordZoom };
}
