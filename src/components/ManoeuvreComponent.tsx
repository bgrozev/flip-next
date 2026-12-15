import { Box, Divider, ToggleButton, ToggleButtonGroup } from '@mui/material';
import React, { useState } from 'react';

import { useStoredTracks } from '../hooks/useStoredTracks';
import { ManoeuvreConfig, StoredTrack } from '../types';

import ManoeuvreParametersComponent, { DEFAULT_MANOEUVRE_PARAMS } from './ManoeuvreParametersComponent';
import ManoeuvreRecordedComponent, { firstExample } from './ManoeuvreRecordedComponent';
import TrackImportDialog, { TrackImportInput } from './trackImport/TrackImportDialog';

interface ManoeuvreComponentProps {
  manoeuvreConfig: ManoeuvreConfig;
  onConfigChange: (config: ManoeuvreConfig) => void;
}

type View = 'numbers' | 'recorded';

/**
 * The turn onto final, two ways: described by numbers, or one that was
 * flown — the pilot's own, imported from a GPS track, or a built-in
 * example. The stored config still says `track` or `samples`; the panel
 * only stopped making the pilot choose between them first.
 */
export default function ManoeuvreComponent({
  manoeuvreConfig,
  onConfigChange
}: ManoeuvreComponentProps) {
  const { tracks, store } = useStoredTracks();
  const [importing, setImporting] = useState<TrackImportInput | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const view: View = manoeuvreConfig.type === 'parameters' ? 'numbers' : 'recorded';

  const handleViewChange = (_event: React.MouseEvent<HTMLElement>, next: View | null) => {
    if (next === null || next === view) {
      return;
    }
    if (next === 'numbers') {
      onConfigChange({ ...manoeuvreConfig, type: 'parameters', params: manoeuvreConfig.params ?? DEFAULT_MANOEUVRE_PARAMS });

      return;
    }

    // Back to the recorded turn last used: one of the pilot's own if there
    // is one to go back to, else an example
    const own = manoeuvreConfig.trackName && tracks.find(t => t.name === manoeuvreConfig.trackName);

    if (own) {
      onConfigChange({ ...manoeuvreConfig, type: 'track', trackData: manoeuvreConfig.trackData ?? own.track });
    } else if (typeof manoeuvreConfig.sampleIndex === 'number') {
      onConfigChange({ ...manoeuvreConfig, type: 'samples' });
    } else {
      onConfigChange(firstExample(manoeuvreConfig));
    }
  };

  const saveImported = (track: StoredTrack, previousName?: string): boolean => {
    if (!store([...tracks.filter(t => t.name !== track.name && t.name !== previousName), track])) {
      return false;
    }
    onConfigChange({
      ...manoeuvreConfig,
      type: 'track',
      trackName: track.name,
      trackData: track.track,
      initiationAltitudeOffset: 0
    });
    setImporting(null);

    return true;
  };

  return (
    <Box
      display="flex"
      flexDirection="column"
      gap={2}
      // A GPS track dropped anywhere on the panel is imported, whichever
      // view is showing
      onDragOver={e => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={e => {
        const file = e.dataTransfer.files?.[0];

        setDragOver(false);
        if (file) {
          e.preventDefault();
          setImporting({ kind: 'file', file });
        }
      }}
      sx={{
        outline: dragOver ? '2px dashed' : 'none',
        outlineColor: 'primary.main',
        outlineOffset: 4,
        borderRadius: 1
      }}
    >
      <ToggleButtonGroup
        value={view}
        exclusive
        onChange={handleViewChange}
        fullWidth
        color="primary"
      >
        <ToggleButton value="numbers">Parameters</ToggleButton>
        <ToggleButton value="recorded">GPS track</ToggleButton>
      </ToggleButtonGroup>

      <Divider />

      {view === 'numbers' && (
        <ManoeuvreParametersComponent
          params={manoeuvreConfig.params ?? DEFAULT_MANOEUVRE_PARAMS}
          onParamsChange={params => onConfigChange({ ...manoeuvreConfig, params })}
        />
      )}

      {view === 'recorded' && (
        <ManoeuvreRecordedComponent
          config={manoeuvreConfig}
          onConfigChange={onConfigChange}
          onImport={setImporting}
        />
      )}

      <TrackImportDialog input={importing} onClose={() => setImporting(null)} onSave={saveImported} />
    </Box>
  );
}
