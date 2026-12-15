import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import {
  Alert,
  Box,
  Button,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  SelectChangeEvent,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { useLocalStorageState } from '@toolpad/core/useLocalStorageState';
import React, { useEffect, useState } from 'react';

import { FlightPath, StoredTrack, TrackImportSource } from '../types';
import { SCHEMA_VERSION, migrateStoredTracks } from '../core/model';
import { createVersionedCodec } from '../util/storage';

import { SectionHeading } from './PanelSection';
import TrackImportDialog, { STORAGE_FULL_MESSAGE, TrackImportInput } from './trackImport/TrackImportDialog';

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

interface ManoeuvreTrackComponentProps {
  manoeuvreToSave: FlightPath;
  selectedTrackName?: string;
  selectedTrackData?: FlightPath;
  onTrackChange: (trackName: string | null, trackData: FlightPath) => void;
}

export default function ManoeuvreTrackComponent({
  manoeuvreToSave,
  selectedTrackName,
  selectedTrackData,
  onTrackChange
}: ManoeuvreTrackComponentProps) {
  const [storedTracks, setTracks] = useLocalStorageState<StoredTrack[]>(
    TRACKS_KEY,
    [],
    { codec }
  );
  const tracks = storedTracks ?? [];
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [importing, setImporting] = useState<TrackImportInput | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  // When a preset is loaded with a track that isn't in the library, add it.
  useEffect(() => {
    if (selectedTrackName && selectedTrackData && selectedTrackData.length > 0) {
      const exists = (storedTracks ?? []).some(t => t.name === selectedTrackName);
      if (!exists) {
        setTracks(prev => [
          ...(prev ?? []),
          { name: selectedTrackName, description: 'Restored from preset', track: selectedTrackData }
        ]);
      }
    }
  }, [selectedTrackName, selectedTrackData]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveImported = (track: StoredTrack, previousName?: string): boolean => {
    const next = [...tracks.filter(t => t.name !== track.name && t.name !== previousName), track];

    if (!storeTracks(next)) {
      return false;
    }
    setTracks(next);
    onTrackChange(track.name, track.track);
    setImporting(null);

    return true;
  };

  const editImport = (track: StoredTrack) => {
    if (track.source) {
      setImporting({ kind: 'saved', track: track as StoredTrack & { source: TrackImportSource } });
    }
  };

  const selectedImport = tracks.find(t => t.name === selectedTrackName);

  const save = (ev: React.FormEvent) => {
    ev.preventDefault();

    const newTrack: StoredTrack = { name, description, track: manoeuvreToSave };
    const next = [...tracks.filter(t => t.name !== name), newTrack];
    const stored = storeTracks(next);

    setSaveFailed(!stored);
    if (stored) {
      setTracks(next);
    }
  };

  const remove = (n: string) => {
    setTracks(tracks.filter(t => t.name !== n));

    if (selectedTrackName === n) {
      onTrackChange(null, []);
    }
  };

  const handleSelected = (selectedName: string) => {
    const track = tracks.find(t => t.name === selectedName);
    if (track) {
      onTrackChange(selectedName, track.track);
    }
  };

  return (
    <Stack spacing={3}>
      <SectionHeading>My tracks</SectionHeading>
      <FormControl fullWidth sx={{ mt: 2 }}>
        <InputLabel>Select track</InputLabel>
        <Select
          value={selectedTrackName ?? ''}
          label="Select track"
          onChange={(e: SelectChangeEvent) => handleSelected(e.target.value)}
          renderValue={value => value || ''}
        >
          {tracks.map(opt => (
            <MenuItem key={opt.name} value={opt.name}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
                <Tooltip title={opt.description || ''} arrow>
                  <span>{opt.name}</span>
                </Tooltip>
                <Box sx={{ flex: 1 }} />
                {opt.source && (
                  <Tooltip title="Re-trim it or change the wind taken out">
                    <IconButton
                      size="small"
                      aria-label={`Edit ${opt.name}`}
                      onClick={e => {
                        e.stopPropagation();
                        editImport(opt);
                      }}
                    >
                      <EditIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                )}
                <IconButton
                  size="small"
                  onClick={e => {
                    e.stopPropagation();
                    remove(opt.name);
                  }}
                >
                  <DeleteIcon fontSize="small" />
                </IconButton>
              </Box>
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      {selectedImport?.source && (
        <Box sx={{ mt: '8px !important' }}>
          <Button
            variant="outlined"
            size="small"
            startIcon={<EditIcon />}
            onClick={() => editImport(selectedImport)}
          >
            Edit
          </Button>
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
            Imported from {selectedImport.source.fileName ?? 'a FlySight track'}; re-trimming saves over it.
          </Typography>
        </Box>
      )}

      <Box mt={4} component="form" onSubmit={save}>
        <TextField
          label="Name"
          value={name}
          onChange={ev => setName(ev.target.value)}
          required
          fullWidth
          sx={{ mb: 2 }}
        />
        <TextField
          label="Description"
          value={description}
          onChange={ev => setDescription(ev.target.value)}
          fullWidth
          sx={{ mb: 2 }}
        />
        <Tooltip title="Save the current manoeuvre, with wind correction applied. It will be added to the list above." describeChild>
          <Button variant="outlined" size="small" type="submit">
            Save current manoeuvre
          </Button>
        </Tooltip>
        {saveFailed && <Alert severity="error" sx={{ mt: 2 }}>{STORAGE_FULL_MESSAGE}</Alert>}
      </Box>

      <Divider sx={{ mt: 3, mb: 1 }} />
      <SectionHeading>Import</SectionHeading>
      <Box
        onDragOver={e => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={e => {
          e.preventDefault();
          setDragOver(false);
          const file = e.dataTransfer.files?.[0];

          if (file) {
            setImporting({ kind: 'file', file });
          }
        }}
        sx={{
          border: '2px dashed',
          borderColor: dragOver ? 'primary.main' : 'divider',
          borderRadius: 1,
          p: 2,
          textAlign: 'center'
        }}
      >
        <Typography variant="body2">Drop a FlySight track here</Typography>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>
          The whole jump is fine: you pick the turn, at any altitude, and the wind is taken out.
        </Typography>
        <Button variant="outlined" size="small" component="label">
          Choose file
          <input
            type="file"
            hidden
            accept=".csv,.CSV,text/csv"
            onChange={e => {
              const file = e.target.files?.[0];

              if (file) {
                setImporting({ kind: 'file', file });
              }
              e.target.value = '';
            }}
          />
        </Button>
      </Box>
      <TrackImportDialog input={importing} onClose={() => setImporting(null)} onSave={saveImported} />
    </Stack>
  );
}
