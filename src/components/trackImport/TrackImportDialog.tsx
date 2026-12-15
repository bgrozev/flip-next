import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
  useMediaQuery,
  useTheme
} from '@mui/material';
import React, { ReactNode, useEffect, useMemo, useState } from 'react';

import { parseFlySight } from '../../core/flysight';
import { SOURCE_CLIMB, fillFromForecast } from '../../core/climbWind';
import {
  PreparedImport,
  airTurnDeg,
  extractTurn,
  prepareImport,
  sampleIntervalS,
  turnName
} from '../../core/turnImport';
import { metersToFeet } from '../../core/units';
import { SOURCE_MANUAL, WindProfile, createWindRow, getWindAt } from '../../core/wind';
import { fetchOpenMeteoAt } from '../../data/wind/openmeteo';
import { useAppState, useUnits } from '../../hooks';
import { FlightPath, IWindRow, StoredTrack, TrackImportSource, TrackWindKind } from '../../types';
import { SectionHeading } from '../PanelSection';

import InfoTip from './InfoTip';
import ManualWindTable from './ManualWindTable';
import TrackFlightMap from './TrackFlightMap';
import TurnPlanView from './TurnPlanView';
import TurnTrimChart, { SERIES_COLORS } from './TurnTrimChart';

/**
 * Importing a turn from a recorded jump, in one screen read top to bottom:
 * which turn, where exactly it starts and ends, what wind to take out of it,
 * and what to call it. Each step arrives with an answer already filled in.
 *
 * Opened either on a FILE (a fresh import) or on a saved track's SOURCE (to
 * re-trim it or change the wind later).
 */

export type TrackImportInput =
  | { kind: 'file'; file: File }
  | { kind: 'saved'; track: StoredTrack & { source: TrackImportSource } };

/** Shown when a save did not make it into browser storage. */
export const STORAGE_FULL_MESSAGE =
  "Not saved: this browser's storage for FliP is full. Delete a track you no longer need, then save again.";

interface TrackImportDialogProps {
  input: TrackImportInput | null;
  onClose: () => void;
  /** `previousName` is set when an existing track was edited. */
  /** Store the track; false if it could not be (browser storage full). */
  onSave: (track: StoredTrack, previousName?: string) => boolean;
}

/** Seconds shown either side of the turn on the chart. */
const VIEW_MARGIN_S = 8;
/** Below this sample rate (seconds between fixes) the shape is rough. */
const COARSE_INTERVAL_S = 0.5;

type ArchiveState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; profile: WindProfile }
  | { status: 'error'; message: string };

function profileOf(rows: IWindRow[], source: string): WindProfile {
  return {
    winds: [...rows].sort((a, b) => a.altFt - b.altFt).map(r => createWindRow(r.altFt, r.direction, r.speedKts, { source })),
    groundSource: SOURCE_MANUAL,
    aloftSource: SOURCE_MANUAL
  };
}

/** Rows rounded the way the table shows them, for a starting point. */
function roundRows(rows: readonly IWindRow[]): IWindRow[] {
  return rows.map(r => ({ altFt: Math.round(r.altFt), direction: Math.round(r.direction), speedKts: Math.round(r.speedKts) }));
}

function defaultName(rotationDeg: number, time: number): string {
  const date = new Date(time).toISOString().slice(0, 10);

  return `${turnName(rotationDeg)} · ${date}`;
}

export default function TrackImportDialog({ input, onClose, onSave }: TrackImportDialogProps) {
  const { settings } = useAppState();
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'));
  const { formatAltitude, formatWindSpeed } = useUnits();

  const [prepared, setPrepared] = useState<PreparedImport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<number>(-1);
  const [range, setRange] = useState<[number, number]>([0, 1]);
  // Looking at the whole flight rather than one turn (the first chip)
  const [wholeFlight, setWholeFlight] = useState(false);
  // The chart's window, in sample indices. Held rather than derived from the
  // handles, so the axes stay put while a handle is dragged; panned and
  // zoomed from the chart itself
  const [view, setView] = useState<[number, number]>([0, 1]);
  // What the map frames. Set when a turn (or the whole flight) is picked,
  // not on every drag of a handle, so the camera does not chase the pointer
  const [mapFrame, setMapFrame] = useState<[number, number]>([0, 1]);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [windKind, setWindKind] = useState<TrackWindKind>('archive');
  const [archive, setArchive] = useState<ArchiveState>({ status: 'idle' });
  const [archiveAttempt, setArchiveAttempt] = useState(0);
  const [savedWind, setSavedWind] = useState<TrackImportSource['wind'] | null>(null);
  // The typed-in wind by height; null until "Enter it" is first chosen,
  // when it is seeded from the best wind there is
  const [manualRows, setManualRows] = useState<IWindRow[] | null>(null);
  const [mirror, setMirror] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [description, setDescription] = useState('');

  // Read the file, or open the saved source
  useEffect(() => {
    setPrepared(null);
    setError(null);
    setArchive({ status: 'idle' });
    setArchiveAttempt(0);
    setSavedWind(null);
    setManualRows(null);
    setWholeFlight(false);
    setHoverIndex(null);

    if (!input) {
      return;
    }

    let cancelled = false;

    const open = (rowsSource: Promise<Parameters<typeof prepareImport>[0]>) => {
      rowsSource.then(rows => {
        if (cancelled) {
          return;
        }

        const result = prepareImport(rows);

        setPrepared(result);

        if (input.kind === 'saved') {
          const { source } = input.track;

          setCandidate(result.candidates.findIndex(c => c.startIndex === source.startIndex && c.endIndex === source.endIndex));
          setRange([source.startIndex, source.endIndex]);
          setView(turnView(result.samples, source.startIndex, source.endIndex));
          setMapFrame([source.startIndex, source.endIndex]);
          setMirror(source.mirror);
          setWindKind(source.wind.kind);
          setSavedWind(source.wind);
          if (source.wind.kind === 'manual' && source.wind.rows.length > 0) {
            setManualRows(source.wind.rows);
          }
          setName(input.track.name);
          setNameTouched(true);
          setDescription(input.track.description);
        } else {
          // The landing turn if there is one, else the last turn found
          const landing = result.candidates.findIndex(c => c.landing);
          const pick = landing !== -1 ? landing : result.candidates.length - 1;

          const initial: [number, number] = pick === -1
            ? [Math.max(0, result.rows.length - 60), result.rows.length - 1]
            : [result.candidates[pick].startIndex, result.candidates[pick].endIndex];

          setCandidate(pick);
          setRange(initial);
          setView(turnView(result.samples, initial[0], initial[1]));
          setMapFrame(pick === -1 ? [0, result.rows.length - 1] : initial);
          setMirror(false);
          // Measured on the ride up beats a model, when the file has a climb
          setWindKind(result.climbWinds.length > 0 ? 'climb' : 'archive');
          setName('');
          setNameTouched(false);
          setDescription('');
        }
      }).catch(e => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      });
    };

    if (input.kind === 'file') {
      open(input.file.text().then(text => parseFlySight(text).rows));
    } else {
      open(Promise.resolve(input.track.source.rows));
    }

    return () => {
      cancelled = true;
    };
  }, [input]);

  // The archived forecast for where and when it landed
  const landing = prepared?.landing;

  // Fetched whatever source is selected: it is the default, and the numbers
  // under the other sources read better with it to compare against
  useEffect(() => {
    if (!landing) {
      return;
    }

    // A saved archive wind is reused as saved: the archive does not change
    if (savedWind?.kind === 'archive' && savedWind.rows.length > 0 && archiveAttempt === 0) {
      setArchive({ status: 'ok', profile: profileOf(savedWind.rows, 'open-meteo') });

      return;
    }

    const controller = new AbortController();

    setArchive({ status: 'loading' });
    fetchOpenMeteoAt({ lat: landing.lat, lng: landing.lng }, new Date(landing.time), {
      model: settings.windModel,
      elevationFt: landing.groundMsl * metersToFeet,
      signal: controller.signal
    }).then(
      profile => setArchive({ status: 'ok', profile }),
      e => {
        if (!controller.signal.aborted) {
          setArchive({ status: 'error', message: e instanceof Error ? e.message : String(e) });
        }
      }
    );

    return () => controller.abort();
  }, [landing, archiveAttempt, savedWind, settings.windModel]);

  // Measured heights, with the forecast filling the ones the climb missed
  const climbProfile: WindProfile | null = useMemo(() => {
    if (prepared && prepared.climbWinds.length > 0) {
      const forecast = archive.status === 'ok' ? archive.profile.winds : null;

      return {
        winds: fillFromForecast(prepared.climbWinds, forecast),
        groundSource: SOURCE_MANUAL,
        aloftSource: SOURCE_MANUAL
      };
    }
    if (savedWind?.kind === 'climb' && savedWind.rows.length > 0) {
      return profileOf(savedWind.rows, SOURCE_CLIMB);
    }

    return null;
  }, [prepared, savedWind, archive]);

  /** What "Enter it" starts from: the best wind there is, up to the flight's top. */
  const detectedRows = (): IWindRow[] => {
    const best = climbProfile ?? (archive.status === 'ok' ? archive.profile : null);
    const topFt = Math.max(0, ...(prepared?.samples ?? []).map(x => x.altFt));

    if (!best || best.winds.length === 0) {
      return [{ altFt: 0, direction: 0, speedKts: 0 }];
    }

    const below = best.winds.filter(r => r.altFt <= topFt);
    const above = best.winds.find(r => r.altFt > topFt);

    return roundRows([...below, ...(above ? [above] : [])]);
  };

  const chooseWind = (kind: TrackWindKind) => {
    if (kind === 'manual' && manualRows === null) {
      setManualRows(detectedRows());
    }
    setWindKind(kind);
  };

  const wind: WindProfile | null = useMemo(() => {
    switch (windKind) {
      case 'archive':
        return archive.status === 'ok' ? archive.profile : null;
      case 'climb':
        return climbProfile;
      case 'manual':
        return manualRows && manualRows.length > 0 ? profileOf(manualRows, SOURCE_MANUAL) : null;
      default:
        return null;
    }
  }, [windKind, archive, climbProfile, manualRows]);

  const [start, end] = range;

  const focus = (s: number, e: number) => {
    setRange([s, e]);
    setWholeFlight(false);
    setMapFrame([s, e]);
    if (prepared) {
      setView(turnView(prepared.samples, s, e));
    }
  };

  const showWholeFlight = () => {
    if (prepared) {
      setWholeFlight(true);
      setView([0, prepared.samples.length - 1]);
      setMapFrame([0, prepared.rows.length - 1]);
    }
  };

  const paths = useMemo(() => {
    if (!prepared || end <= start) {
      return null;
    }

    const asFlown = extractTurn(prepared.rows, start, end, { wind: null, mirror });
    const stillAir = wind ? extractTurn(prepared.rows, start, end, { wind, mirror }) : null;

    return { asFlown, stillAir };
  }, [prepared, start, end, wind, mirror]);

  const result: FlightPath | null = paths ? (paths.stillAir ?? paths.asFlown) : null;
  // As flown: the ground track's rotation, fix by fix. In still air: that,
  // corrected for how the crab changed between entry and exit
  const rotation = useMemo(() => {
    if (!prepared || end <= start) {
      return { asFlown: null, stillAir: null };
    }

    const sign = mirror ? -1 : 1;
    const ground = prepared.samples[end].turnDeg - prepared.samples[start].turnDeg;

    return {
      asFlown: ground * sign,
      stillAir: wind ? airTurnDeg(prepared.rows, start, end, wind, prepared.landing.groundMsl, ground) * sign : null
    };
  }, [prepared, start, end, wind, mirror]);
  const rotationDeg = rotation.asFlown;

  // Keep the suggested name in step until the pilot types their own
  useEffect(() => {
    if (!nameTouched && rotationDeg !== null && prepared) {
      setName(defaultName(rotationDeg, prepared.landing.time));
    }
  }, [nameTouched, rotationDeg, prepared]);

  if (!input) {
    return null;
  }

  const samples = prepared?.samples ?? [];
  const suggestion = prepared && candidate >= 0 ? prepared.candidates[candidate] : null;
  const [viewFrom, viewTo] = view;
  const coarse = prepared ? sampleIntervalS(samples) > COARSE_INTERVAL_S : false;
  const windReady = windKind === 'none' || wind !== null;
  const turnBand = prepared ? { top: samples[start].altFt, bottom: samples[end].altFt } : null;

  const save = () => {
    if (!prepared || !result) {
      return;
    }

    const source: TrackImportSource = {
      ...(input.kind === 'file' ? { fileName: input.file.name } : { fileName: input.track.source.fileName }),
      importedAt: Date.now(),
      rows: prepared.rows,
      startIndex: start,
      endIndex: end,
      mirror,
      wind: {
        kind: windKind,
        rows: (wind?.winds ?? []).map(r => ({ altFt: r.altFt, direction: r.direction, speedKts: r.speedKts })),
        ...(windKind === 'archive' && wind?.validTime ? { validTime: wind.validTime.getTime() } : {}),
        ...(windKind === 'archive' && wind?.meta?.model ? { model: wind.meta.model } : {})
      }
    };

    // Not stored: stay open, so the trim and wind are not lost
    setSaveFailed(!onSave(
      { name: name.trim(), description, track: result, source },
      input.kind === 'saved' ? input.track.name : undefined
    ));
  };

  const fmtAlt = (ft: number) => {
    const f = formatAltitude(ft);

    return `${Math.round(f.value).toLocaleString()} ${f.label}`;
  };
  const fmtWind = (row: IWindRow) => {
    const f = formatWindSpeed(row.speedKts);

    return `${Math.round(f.value)} ${f.label} from ${Math.round(row.direction)}°`;
  };

  return (
    <Dialog open onClose={onClose} maxWidth="lg" fullWidth fullScreen={phone}>
      <DialogTitle>{input.kind === 'saved' ? `Edit ${input.track.name}` : 'Import a turn'}</DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error">{error}</Alert>}
        {!error && !prepared && (
          <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={18} /><span>Reading the track…</span></Stack>
        )}
        {prepared && (
          <Stack spacing={4} divider={<Divider flexItem />}>
            <Typography variant="body2" color="text.secondary">
              {input.kind === 'file' ? input.file.name : input.track.source.fileName ?? 'Saved track'}
              {' · landed '}{landedAt(prepared.landing.time)}
            </Typography>
            {coarse && (
              <Alert severity="warning">
                This track has one fix every {sampleIntervalS(samples).toFixed(1)} s. A turn lasts a few
                seconds, so its shape will be rough. Five fixes a second or more is best.
              </Alert>
            )}

            <Stack direction={{ xs: 'column', md: 'row' }} spacing={4} alignItems="flex-start">
              <Stack spacing={4} sx={{ flex: 1, minWidth: 0, width: '100%' }}>
                <Box>
                  <SectionHeading>
                    1 · Pick the turn
                    <InfoTip label="About picking the turn">
                      Every turn of 90° or more flown under canopy, with the altitude it started from. The
                      landing turn is picked to begin with. Whole flight shows the lot, to trim a turn by hand.
                    </InfoTip>
                  </SectionHeading>
                  <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', gap: 1, mt: 1 }}>
                    <Chip
                      label="Whole flight"
                      color={wholeFlight ? 'primary' : 'default'}
                      variant={wholeFlight ? 'filled' : 'outlined'}
                      onClick={showWholeFlight}
                    />
                    {prepared.candidates.map((c, i) => {
                      const on = !wholeFlight && i === candidate;

                      return (
                        <Chip
                          key={c.startIndex}
                          label={`${turnName(c.rotationDeg)} from ${fmtAlt(samples[c.startIndex].altFt)}${c.landing ? ' · landing' : ''}`}
                          color={on ? 'primary' : 'default'}
                          variant={on ? 'filled' : 'outlined'}
                          onClick={() => {
                            setCandidate(i);
                            focus(c.startIndex, c.endIndex);
                          }}
                        />
                      );
                    })}
                  </Stack>
                  {prepared.candidates.length === 0 && (
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                      No turn of 90° or more found under canopy. Drag the handles to choose one by hand.
                    </Typography>
                  )}
                </Box>

                <Box sx={{ display: { md: 'none' } }}>
                  <TrackFlightMap rows={prepared.rows} start={start} end={end} frame={mapFrame}
                    hoverIndex={hoverIndex} height={240} />
                  <MapLegend />
                </Box>

                <Box>
                  <SectionHeading>
                    2 · Trim it
                    <InfoTip label="How to trim">
                      <b>Start</b> where the turn begins: at the <b>bump</b> if you use one (vertical speed
                      dropping as you load the canopy to set up the swing), or else where the <b>dive</b> starts
                      and vertical speed climbs.<br /><br />
                      <b>End</b> back in level flight, vertical speed down to what it was before the turn. That
                      end counts as the landing, so a turn flown up high is replayed as if it finished on the
                      ground.<br /><br />
                      Drag the blue handles. Scroll to zoom, drag elsewhere to pan, hover to read values.
                    </InfoTip>
                  </SectionHeading>
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 1.5 }}>
                    Start at the bump or the dive, end back in level flight.
                  </Typography>
                  <TurnTrimChart
                    samples={samples}
                    startIndex={start}
                    endIndex={end}
                    suggestion={suggestion}
                    viewFrom={viewFrom}
                    viewTo={viewTo}
                    onChange={(s, e) => setRange([s, e])}
                    onViewChange={(from, to) => setView([from, to])}
                    onHover={setHoverIndex}
                  />
                  {suggestion && !wholeFlight && (start !== suggestion.startIndex || end !== suggestion.endIndex) && (
                    <Button size="small" sx={{ mt: 1 }} onClick={() => focus(suggestion.startIndex, suggestion.endIndex)}>
                      Back to the suggestion
                    </Button>
                  )}
                  {rotationDeg !== null && turnBand && (
                    <Stack direction="row" spacing={4} sx={{ mt: 2, flexWrap: 'wrap', rowGap: 1.5 }}>
                      <Stat label="Rotation as flown" value={rotationLabel(rotationDeg)} />
                      <Stat
                        label="In still air"
                        value={rotation.stillAir !== null ? rotationLabel(rotation.stillAir) : '—'}
                      />
                      <Stat label="Duration" value={`${(samples[end].t - samples[start].t).toFixed(1)} s`} />
                      <Stat label="Altitude lost" value={fmtAlt(turnBand.top - turnBand.bottom)} />
                      <Stat label="Flown from" value={`${fmtAlt(turnBand.top)} to ${fmtAlt(turnBand.bottom)}`} />
                    </Stack>
                  )}
                </Box>
              </Stack>
              {/* Not sticky: a map sliding along while the dialog scrolls is distracting */}
              <Box sx={{ display: { xs: 'none', md: 'block' }, width: 360, flexShrink: 0 }}>
                <TrackFlightMap rows={prepared.rows} start={start} end={end} frame={mapFrame}
                  hoverIndex={hoverIndex} height={420} />
                <MapLegend />
              </Box>
            </Stack>

            <Stack direction={{ xs: 'column', md: 'row' }} spacing={4}>
              <Box sx={{ flex: 1 }}>
                <SectionHeading>
                  3 · Take out the wind
                  <InfoTip label="Why take out the wind">
                    The track is what the wind did to your turn. FliP adds the wind of the day it plans for,
                    so the wind you flew in has to come out first.<br /><br />
                    The picture shows the turn from above, the direction you started in pointing up: as flown
                    (dashed), in still air (blue), and the drift taken out (yellow).
                  </InfoTip>
                </SectionHeading>
                <RadioGroup sx={{ mt: 1 }} value={windKind} onChange={e => chooseWind(e.target.value as TrackWindKind)}>
                  <FormControlLabel value="archive" control={<Radio size="small" />} label={(
                    <WindOption
                      title="Forecast for that hour"
                      detail={archive.status === 'loading' ? 'Fetching…'
                        : archive.status === 'error' ? `Unavailable: ${archive.message}`
                          : archive.status === 'ok' ? `Open-Meteo${archive.profile.meta?.model ? ` (${archive.profile.meta.model})` : ''}, ${archive.profile.validTime?.toLocaleString() ?? ''}`
                            : 'Open-Meteo, the model run for the jump\'s hour'}
                    />
                  )} />
                  {archive.status === 'error' && windKind === 'archive' && (
                    <Button size="small" sx={{ alignSelf: 'flex-start', ml: 4 }} onClick={() => setArchiveAttempt(a => a + 1)}>Retry</Button>
                  )}
                  <FormControlLabel value="climb" disabled={!climbProfile} control={<Radio size="small" />} label={(
                    <WindOption
                      title="Measured on the ride up"
                      detail={prepared.climbWinds.length > 0
                        ? `${prepared.climbWinds.length} ${prepared.climbWinds.length === 1 ? 'height' : 'heights'} measured${archive.status === 'ok' ? ', the rest from the forecast' : ''}`
                        : climbProfile ? 'As saved' : 'No climb in this file'}
                      info="Fitted from the aircraft's ground speed as it turns on the ride up. Needs the logger switched on before exit."
                    />
                  )} />
                  <FormControlLabel value="manual" control={<Radio size="small" />} label={<WindOption title="Enter it" info="Starts from the wind detected above; change any height." />} />
                  <FormControlLabel value="none" control={<Radio size="small" />} label={<WindOption title="No wind correction" info="Keep the track as flown." />} />
                </RadioGroup>
                {windKind === 'manual' && manualRows && (
                  <ManualWindTable
                    rows={manualRows}
                    onChange={setManualRows}
                    onReset={() => setManualRows(detectedRows())}
                  />
                )}
                {wind && turnBand && (
                  <Typography variant="body2" sx={{ mt: 2 }}>
                    During the turn: {fmtWind(getWindAt(wind, turnBand.top, true))} at the start,{' '}
                    {fmtWind(getWindAt(wind, turnBand.bottom, true))} at the end.
                  </Typography>
                )}
              </Box>
              <Box sx={{ width: { md: 300 } }}>
                {paths && <TurnPlanView asFlown={paths.asFlown} stillAir={paths.stillAir} />}
              </Box>
            </Stack>

            <Box>
              <SectionHeading>4 · Save it</SectionHeading>
              <Stack spacing={2} sx={{ mt: 1.5, maxWidth: 520 }}>
                <FormControlLabel
                  control={<Checkbox checked={mirror} onChange={() => setMirror(!mirror)} />}
                  label={(
                    <>
                      Mirror
                      <InfoTip label="About mirroring">Save a left turn as a right one, or the other way.</InfoTip>
                    </>
                  )}
                />
                <TextField label="Name" value={name} required fullWidth size="small"
                  onChange={e => {
                    setName(e.target.value);
                    setNameTouched(true);
                  }} />
                <TextField label="Description" value={description} fullWidth size="small"
                  onChange={e => setDescription(e.target.value)} />
              </Stack>
            </Box>
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        {saveFailed && <Alert severity="error" sx={{ flex: 1, mr: 1 }}>{STORAGE_FULL_MESSAGE}</Alert>}
        <Button size="small" onClick={onClose}>Cancel</Button>
        <Button
          size="small"
          variant="contained"
          disabled={!result || !windReady || name.trim() === ''}
          onClick={save}
        >
          {input.kind === 'saved' ? 'Save changes' : 'Save to My tracks'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The chart window for a turn: the turn and a few seconds either side. */
function turnView(samples: readonly { t: number }[], start: number, end: number): [number, number] {
  return [
    indexAtTime(samples, samples[start].t - VIEW_MARGIN_S, 'down'),
    indexAtTime(samples, samples[end].t + VIEW_MARGIN_S, 'up')
  ];
}

function indexAtTime(samples: readonly { t: number }[], t: number, round: 'up' | 'down'): number {
  if (round === 'down') {
    let i = 0;

    while (i < samples.length - 1 && samples[i + 1].t <= t) {
      i++;
    }

    return i;
  }

  let i = samples.length - 1;

  while (i > 0 && samples[i - 1].t >= t) {
    i--;
  }

  return i;
}

/** "281° left". */
function rotationLabel(deg: number): string {
  return `${Math.abs(Math.round(deg))}° ${deg < 0 ? 'left' : 'right'}`;
}

/**
 * When it landed, in the viewer's time zone (named, since it may not be the
 * drop zone's) and in UTC, which is what the logger recorded.
 */
function landedAt(time: number): string {
  const date = new Date(time);
  const local = date.toLocaleString(undefined, {
    // dateStyle/timeStyle cannot be combined with timeZoneName
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short'
  });
  const utc = date.toISOString().slice(11, 19);

  return `${local} (${utc} UTC)`;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Typography variant="body2">{value}</Typography>
    </Box>
  );
}

function WindOption({ title, detail, info }: { title: string; detail?: string; info?: string }) {
  return (
    <Box sx={{ py: 0.5 }}>
      <Typography variant="body2" component="div">
        {title}
        {info && <InfoTip label="More on this wind source">{info}</InfoTip>}
      </Typography>
      {detail && <Typography variant="caption" color="text.secondary">{detail}</Typography>}
    </Box>
  );
}

/** What the map's lines and dots are. */
function MapLegend() {
  const item = (swatch: ReactNode, label: string) => (
    <Stack direction="row" spacing={0.75} alignItems="center">
      {swatch}
      <Typography variant="caption" color="text.secondary">{label}</Typography>
    </Stack>
  );
  const line = (color: string) => <Box sx={{ width: 14, height: 3, bgcolor: color, borderRadius: 1 }} />;
  const dot = (color: string) => (
    <Box sx={{ width: 9, height: 9, borderRadius: '50%', bgcolor: color, border: '1.5px solid #fff' }} />
  );

  return (
    <Stack direction="row" spacing={1.5} sx={{ mt: 0.75, flexWrap: 'wrap', rowGap: 0.5 }}>
      {item(line('#bdbdbd'), 'flight')}
      {item(line(SERIES_COLORS.turn), 'turn')}
      {item(dot('#ff5a4a'), 'start')}
      {item(dot('#2b6fff'), 'landing')}
    </Stack>
  );
}
