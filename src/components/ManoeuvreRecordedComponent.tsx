import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import {
  Box,
  Button,
  FormControl,
  IconButton,
  InputLabel,
  ListSubheader,
  MenuItem,
  Select,
  SelectChangeEvent,
  Stack,
  Tooltip,
  Typography
} from '@mui/material';
import React, { useEffect, useMemo } from 'react';

import { mirror } from '../core/geometry';
import { describeManoeuvrePath, mirrorManoeuvre } from '../core/manoeuvre';
import { useStoredTracks } from '../hooks/useStoredTracks';
import { samples } from '../samples';
import { FlightPath, ManoeuvreConfig, StoredTrack, TrackImportSource } from '../types';

import DirectionSwitch from './DirectionSwitch';
import ManoeuvreAltitudeControl from './ManoeuvreAltitudeControl';
import { TrackImportInput } from './trackImport/TrackImportDialog';

/** The turn the config points at, as a value of the turn menu. */
function selectionOf(config: ManoeuvreConfig): string {
  if (config.type === 'track' && config.trackName) {
    return `track:${config.trackName}`;
  }
  if (config.type === 'samples') {
    return `sample:${config.sampleIndex ?? 0}`;
  }

  return '';
}

/** The recorded path as flown on the map, whichever kind it is. */
function recordedPath(config: ManoeuvreConfig): FlightPath {
  if (config.type === 'track') {
    return config.trackData ?? [];
  }

  const path = samples[config.sampleIndex ?? 0]?.getPath() ?? [];

  return config.sampleLeft === false ? mirror(path) : path;
}

/** The first example, as a selection: where a pilot with no turns of their own starts. */
export function firstExample(config: ManoeuvreConfig): ManoeuvreConfig {
  return { ...config, type: 'samples', sampleIndex: 0, sampleLeft: true, initiationAltitudeOffset: 0 };
}

interface ManoeuvreRecordedComponentProps {
  config: ManoeuvreConfig;
  onConfigChange: (config: ManoeuvreConfig) => void;
  /** Open the import dialog: a new file, or a saved turn to re-trim. */
  onImport: (input: TrackImportInput) => void;
}

/**
 * A turn that was flown: one of the pilot's own ("My turns", imported from a
 * GPS track) or one of the built-in examples. They used to be two tabs with
 * different controls; they are the same kind of thing, so they share one
 * list, one direction toggle and one altitude field.
 */
export default function ManoeuvreRecordedComponent({
  config,
  onConfigChange,
  onImport
}: ManoeuvreRecordedComponentProps) {
  const { tracks, setTracks } = useStoredTracks();

  // A setup loaded with a turn that is not in the list: add it
  useEffect(() => {
    if (config.type === 'track' && config.trackName && config.trackData && config.trackData.length > 0) {
      if (!tracks.some(t => t.name === config.trackName)) {
        setTracks(prev => [
          ...(prev ?? []),
          { name: config.trackName!, description: 'Restored from a setup', track: config.trackData! }
        ]);
      }
    }
  }, [config.trackName, config.trackData]); // eslint-disable-line react-hooks/exhaustive-deps

  const path = recordedPath(config);
  const right = useMemo(() => (describeManoeuvrePath(path)?.rotationDeg ?? 0) > 0, [path]);
  const selectedTrack = config.type === 'track' ? tracks.find(t => t.name === config.trackName) : undefined;

  const select = (value: string) => {
    const [kind, key] = value.split(/:(.*)/);

    if (kind === 'track') {
      const track = tracks.find(t => t.name === key);

      if (track) {
        onConfigChange({ ...config, type: 'track', trackName: track.name, trackData: track.track, initiationAltitudeOffset: 0 });
      }
    } else if (kind === 'sample') {
      onConfigChange({ ...config, type: 'samples', sampleIndex: Number(key), initiationAltitudeOffset: 0 });
    }
  };

  const remove = (track: StoredTrack) => {
    setTracks(tracks.filter(t => t.name !== track.name));
    if (config.type === 'track' && config.trackName === track.name) {
      onConfigChange(firstExample(config));
    }
  };

  const edit = (track: StoredTrack) => {
    if (track.source) {
      onImport({ kind: 'saved', track: track as StoredTrack & { source: TrackImportSource } });
    }
  };

  const nameOf = (value: string) => {
    const [kind, key] = value.split(/:(.*)/);

    return kind === 'sample' ? samples[Number(key)]?.name ?? '' : key ?? '';
  };

  return (
    <Stack spacing={2}>
      <FormControl fullWidth>
        <InputLabel id="recorded-turn-label">Turn</InputLabel>
        <Select
          labelId="recorded-turn-label"
          label="Turn"
          value={selectionOf(config)}
          onChange={(e: SelectChangeEvent) => select(e.target.value)}
          renderValue={nameOf}
        >
          <ListSubheader disableSticky>My turns</ListSubheader>
          {tracks.length === 0 && (
            <MenuItem disabled>
              <Typography variant="body2" color="text.secondary">None yet: import a GPS track below</Typography>
            </MenuItem>
          )}
          {tracks.map(track => (
            <MenuItem key={`track:${track.name}`} value={`track:${track.name}`}>
              <Box sx={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                <Tooltip title={track.description || ''} arrow>
                  <span>{track.name}</span>
                </Tooltip>
                <Box sx={{ flex: 1 }} />
                {track.source && (
                  <Tooltip title="Re-trim it or change the wind taken out">
                    <IconButton
                      size="small"
                      aria-label={`Edit ${track.name}`}
                      onClick={e => {
                        e.stopPropagation();
                        edit(track);
                      }}
                    >
                      <EditIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                )}
                <IconButton
                  size="small"
                  aria-label={`Delete ${track.name}`}
                  onClick={e => {
                    e.stopPropagation();
                    remove(track);
                  }}
                >
                  <DeleteIcon fontSize="small" />
                </IconButton>
              </Box>
            </MenuItem>
          ))}
          <ListSubheader disableSticky>Examples</ListSubheader>
          {samples.map((sample, index) => (
            <MenuItem key={`sample:${index}`} value={`sample:${index}`}>
              <Tooltip title={sample.description} arrow placement="right">
                <span>{sample.name}</span>
              </Tooltip>
            </MenuItem>
          ))}
        </Select>
      </FormControl>

      {selectedTrack?.source && (
        <Box>
          <Button variant="outlined" size="small" startIcon={<EditIcon />} onClick={() => edit(selectedTrack)}>
            Edit
          </Button>
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
            Imported from {selectedTrack.source.fileName ?? 'a GPS track'}; re-trimming saves over it.
          </Typography>
        </Box>
      )}
      {config.type === 'samples' && (
        <Typography variant="caption" color="text.secondary">
          {samples[config.sampleIndex ?? 0]?.description}
        </Typography>
      )}

      {path.length > 0 && (
        <DirectionSwitch
          title="Which way the turn goes. Switching it mirrors the turn."
          value={right}
          onChange={wantRight => {
            if (wantRight !== right) {
              onConfigChange(mirrorManoeuvre(config));
            }
          }}
        />
      )}

      <ManoeuvreAltitudeControl
        config={config}
        onChange={offset => onConfigChange({ ...config, initiationAltitudeOffset: offset })}
      />

      <Box sx={{ pt: 1 }}>
        <Button variant="outlined" size="small" component="label" startIcon={<FileUploadIcon />}>
          Import a GPS track
          <input
            type="file"
            hidden
            accept=".csv,.CSV,text/csv"
            onChange={e => {
              const file = e.target.files?.[0];

              if (file) {
                onImport({ kind: 'file', file });
              }
              e.target.value = '';
            }}
          />
        </Button>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
          Or drop it anywhere on this panel. The whole jump is fine: you pick the turn, at any altitude, and the
          wind is taken out.
        </Typography>
      </Box>
    </Stack>
  );
}
