import { useLocalStorageState } from '@toolpad/core/useLocalStorageState';
import { useCallback } from 'react';

import { SCHEMA_VERSION, migrateStoredTracks } from '../core/model';
import { StoredTrack } from '../types';
import { createVersionedCodec } from '../util/storage';

const TRACKS_KEY = 'flip.manoeuvre.track.tracks';
const codec = createVersionedCodec(SCHEMA_VERSION, migrateStoredTracks);

/**
 * Writes the track list, reporting whether it was stored. The storage hook
 * swallows a full-storage error, which made a save look done until the next
 * reload: an imported track keeps its raw fixes (about 100 KB), so a few
 * dozen fill the browser's few megabytes. Written here first so a refusal
 * is seen; the hook's own write after it stores the same text.
 */
function storeTracks(tracks: StoredTrack[]): boolean {
  try {
    localStorage.setItem(TRACKS_KEY, codec.stringify(tracks));

    return true;
  } catch {
    return false;
  }
}

/**
 * The pilot's own turns ("My turns"). Every component that uses this sees
 * the same list: the storage hook keeps instances on one key in step.
 */
export function useStoredTracks() {
  const [stored, setTracks] = useLocalStorageState<StoredTrack[]>(TRACKS_KEY, [], { codec });
  const tracks = stored ?? [];

  /** Replace the list; false, and nothing changed, if it could not be stored. */
  const store = useCallback((next: StoredTrack[]): boolean => {
    if (!storeTracks(next)) {
      return false;
    }
    setTracks(next);

    return true;
  }, [setTracks]);

  return { tracks, setTracks, store };
}
