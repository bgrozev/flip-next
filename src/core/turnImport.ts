/**
 * Taking a turn out of a recorded jump.
 *
 * A FlySight file is a whole jump — climb, freefall, canopy flight, landing —
 * and FliP wants one turn out of it, in the shape `createManoeuvrePath`
 * hands back for a parametric one: landing first, altitude above the point
 * that counts as the landing, still air. This module is everything between
 * the two, kept pure so it can be tested without a file or a network:
 *
 * 1. `trackKinematics` — one sample per fix: height above the landing,
 *    horizontal and vertical speed, ground-track heading and the cumulative
 *    rotation since the start.
 * 2. `findTurnCandidates` — every sustained rotation of 80 degrees or more
 *    under canopy, with a suggested start (where the dive begins) and end
 *    (where the canopy is back in level flight).
 * 3. `extractTurn` — the chosen stretch as a `FlightPath`, with the wind it
 *    was flown in taken out and its altitudes re-based so its end is 0 ft.
 *
 * **Heading is the GROUND track's.** In a steep diving turn the horizontal
 * speed can fall to a couple of knots, and the ground-track direction swings
 * wildly through it (one real 270 drops to 2 kt at 600 ft). Rotation is
 * accumulated by the smallest step between consecutive fixes, which carries
 * that swing through as a short wobble rather than an extra half turn.
 */
import * as turf from '@turf/turf';

import { FlightPath, FlightPoint, GnssRow } from '../types';
import { addWind, mirror as mirrorPath } from './geometry';
import { ClimbWindRow, windFromClimb } from './climbWind';
import { trimToJump } from './flysight';
import { UNRELIABLE_HEADING_KTS, accumulateTurn, smallestStep } from './turnCount';
import { metersToFeet } from './units';
import { WindProfile, getWindAt } from './wind';

const MPS_TO_KTS = 1.943844;
const MPS_TO_MPH = 2.236936;
const DEG = Math.PI / 180;
const KTS_TO_MPS = 0.514444;

/** One fix, described the way a canopy pilot reads a track. */
export interface TrackSample {
  /** Seconds since the first fix. */
  t: number;
  /** Feet above the landing (the last fix of the jump). */
  altFt: number;
  /** Horizontal ground speed, knots. */
  hSpeedKts: number;
  /** Vertical speed, mph, positive DOWN (descent rate). */
  vSpeedMph: number;
  /** Ground-track heading, degrees true, 0..360. */
  headingDeg: number;
  /** Rotation since the first fix, degrees, positive clockwise (right). */
  turnDeg: number;
  /** Rotation rate, degrees per second, smoothed. */
  turnRateDps: number;
  /**
   * False when the rate was measured across a fix too slow to have a
   * heading (see `UNRELIABLE_HEADING_KTS`): its sign and size mean nothing.
   */
  rateReliable: boolean;
}

/** Ground speed below which a fix carries no meaningful heading. */
const STATIONARY_KTS = 1;
/** Stopped: on the ground, or at least not flying a canopy. */
const STOPPED_KTS = 6;
const STOPPED_VSPEED_MPH = 3;
const STOPPED_S = 3;

function velocity(rows: readonly GnssRow[], i: number): { n: number; e: number; d: number } {
  const row = rows[i];

  if (typeof row.velN === 'number' && typeof row.velE === 'number' && typeof row.velD === 'number') {
    return { n: row.velN, e: row.velE, d: row.velD };
  }

  // No velocity columns (an older export): difference the positions
  const a = rows[Math.max(0, i - 1)];
  const b = rows[Math.min(rows.length - 1, i + 1)];
  const dt = (b.time - a.time) / 1000;

  if (dt <= 0) {
    return { n: 0, e: 0, d: 0 };
  }

  const n = (b.lat - a.lat) * 111320;
  const e = (b.lon - a.lon) * 111320 * Math.cos(row.lat * DEG);

  return { n: n / dt, e: e / dt, d: -(b.hMSL - a.hMSL) / dt };
}


/** Half-width of the window the turn rate is differenced over, seconds. */
const RATE_HALF_WINDOW_S = 0.5;

/**
 * Index of touchdown: the first fix of `STOPPED_S` seconds spent slow and
 * barely descending, after canopy flight starts. By speed, not height — a
 * logger left running records the walk back, the drive home and the next
 * load, so its last fix says nothing about where the canopy landed. The
 * last fix when nothing qualifies (the recording stopped in the air).
 */
export function touchdownRowIndex(rows: readonly GnssRow[]): number {
  if (rows.length === 0) {
    return -1;
  }

  const speeds = rows.map((_, i) => velocity(rows, i));
  const slow = (i: number) =>
    Math.hypot(speeds[i].n, speeds[i].e) * MPS_TO_KTS < STOPPED_KTS &&
    Math.abs(speeds[i].d) * MPS_TO_MPH < STOPPED_VSPEED_MPH;

  // Skip the ground before take-off and the aircraft: start looking once the
  // jump has come down from its highest fix
  let highest = 0;

  rows.forEach((row, i) => {
    if (row.hMSL > rows[highest].hMSL) {
      highest = i;
    }
  });

  for (let i = highest; i < rows.length; i++) {
    if (!slow(i)) {
      continue;
    }

    let j = i;

    while (j + 1 < rows.length && slow(j + 1) && rows[j].time - rows[i].time < STOPPED_S * 1000) {
      j++;
    }

    if (rows[j].time - rows[i].time >= STOPPED_S * 1000) {
      return i;
    }
  }

  return rows.length - 1;
}

/**
 * The jump as samples, with altitudes above the touchdown fix (or the last
 * fix, if there is none).
 */
export function trackKinematics(rows: readonly GnssRow[]): TrackSample[] {
  if (rows.length === 0) {
    return [];
  }

  const groundM = rows[touchdownRowIndex(rows)].hMSL;
  const t0 = rows[0].time;
  const samples: TrackSample[] = [];
  let lastHeading: number | null = null;
  const velocities = rows.map((_, i) => velocity(rows, i));
  const speeds = velocities.map(v => Math.hypot(v.n, v.e) * MPS_TO_KTS);
  const headings = velocities.map(v => (Math.atan2(v.e, v.n) / DEG + 360) % 360);
  const turns = accumulateTurn(headings, speeds);

  rows.forEach((row, i) => {
    const v = velocities[i];
    const hSpeedKts = speeds[i];
    const headingDeg = headings[i];

    if (hSpeedKts >= STATIONARY_KTS) {
      lastHeading = headingDeg;
    }

    samples.push({
      t: (row.time - t0) / 1000,
      altFt: (row.hMSL - groundM) * metersToFeet,
      hSpeedKts,
      vSpeedMph: v.d * MPS_TO_MPH,
      headingDeg: lastHeading ?? headingDeg,
      turnDeg: turns[i],
      turnRateDps: 0,
      rateReliable: true
    });
  });

  // Central difference over a fixed time window, so the rate reads the same
  // at 1 Hz and at 5 Hz
  let lo = 0;
  let hi = 0;

  samples.forEach((s, i) => {
    while (samples[lo].t < s.t - RATE_HALF_WINDOW_S) {
      lo++;
    }
    while (hi < samples.length - 1 && samples[hi + 1].t <= s.t + RATE_HALF_WINDOW_S) {
      hi++;
    }

    const a = samples[Math.min(lo, i)];
    const b = samples[Math.max(hi, i)];

    s.turnRateDps = b.t > a.t ? (b.turnDeg - a.turnDeg) / (b.t - a.t) : 0;

    for (let k = Math.min(lo, i); k <= Math.max(hi, i); k++) {
      if (samples[k].hSpeedKts < UNRELIABLE_HEADING_KTS) {
        s.rateReliable = false;
        break;
      }
    }
  });

  return samples;
}

/** Mean seconds between fixes. A phone or watch logs at 1 Hz, FlySight at 5. */
export function sampleIntervalS(samples: readonly TrackSample[]): number {
  if (samples.length < 2) {
    return 0;
  }

  return (samples[samples.length - 1].t - samples[0].t) / (samples.length - 1);
}

/** Descent rate (mph) below which a canopy is flying rather than falling. */
const CANOPY_MAX_VSPEED_MPH = 45;
/** How long the descent has to stay that slow to count as an open canopy. */
const CANOPY_SETTLE_S = 4;

/**
 * Index of the first fix under an open canopy: the start of the first run of
 * `CANOPY_SETTLE_S` seconds below freefall speeds. A diving turn reaches
 * freefall speeds too, but only for a few seconds, and it comes after.
 * Zero for a track that starts under canopy (a high pull trimmed to its top).
 */
export function canopyStartIndex(samples: readonly TrackSample[]): number {
  let runStart = -1;

  for (let i = 0; i < samples.length; i++) {
    if (samples[i].vSpeedMph < CANOPY_MAX_VSPEED_MPH) {
      if (runStart === -1) {
        runStart = i;
      }
      if (samples[i].t - samples[runStart].t >= CANOPY_SETTLE_S) {
        return runStart;
      }
    } else {
      runStart = -1;
    }
  }

  return 0;
}

/** Height (ft) within which a slow fix counts as on the ground. */
const GROUND_BAND_FT = 15;

/** Index of touchdown in `samples` (see `touchdownRowIndex`): the ground. */
export function touchdownIndex(samples: readonly TrackSample[], from = 0): number {
  for (let i = from; i < samples.length; i++) {
    if (Math.abs(samples[i].altFt) < GROUND_BAND_FT && samples[i].hSpeedKts < STOPPED_KTS) {
      return i;
    }
  }

  return samples.length - 1;
}

export interface TurnCandidate {
  /** Suggested first fix of the turn: the bump if there is one, else the dive. */
  startIndex: number;
  /** Where descent rate starts to DROP before the dive (the bump), if it does. */
  bumpIndex: number | null;
  /** Where descent rate starts to rise into the dive. */
  diveIndex: number;
  /** Suggested last fix: back in level flight. */
  endIndex: number;
  /** Signed rotation over the suggestion, degrees; negative is LEFT. */
  rotationDeg: number;
  /** Where the heading starts and stops changing — cues for the chart. */
  rotationStartIndex: number;
  rotationEndIndex: number;
  /** Ends at (or within seconds of) touchdown. */
  landing: boolean;
}

/** Rotation rate that marks a turn, degrees per second. */
const TURN_ENTER_DPS = 20;
/** Rate below which the canopy is flying straight again. */
const TURN_EXIT_DPS = 6;
/** Pauses shorter than this inside one turn do not split it. */
const MERGE_GAP_S = 1.2;
const MIN_ROTATION_DEG = 80;
/** Share of the rotation after which the turn may be over (see below). */
const MOSTLY_TURNED = 0.85;
/** A turn ending lower than this is the landing turn. */
const LANDING_END_FT = 50;
/** How far before the heading change a bump or dive is looked for. */
const START_LOOKBACK_S = 5;
/**
 * How much further back than `START_LOOKBACK_S` the walk to a bump's onset
 * may go: the dip must be within the lookback, but a long bump followed by
 * a straight dive can have begun well before it (7 s before the heading
 * turned, in one real landing).
 */
const BUMP_ONSET_EXTRA_S = 4;
/** Slower than this, the descent rate is no longer dropping into a bump. */
const BUMP_ONSET_MPH_PER_S = 1;
/** A bump's drop, onset to bottom, is at least this quick on average. */
const BUMP_MIN_DROP_MPH_PER_S = 4;
/** Descent rate this far above straight flight is the dive. */
const DIVE_MARGIN_MPH = 3;
/** A dip this far below straight-flight descent rate is a bump. */
const BUMP_MARGIN_MPH = 3;
/** Pre-turn descent rate is measured over this window, seconds. */
const BASELINE_S = 3;
/** Back to level flight: descent rate within this much of the baseline. */
const LEVEL_MARGIN_MPH = 3;
/**
 * Back at the baseline but still falling at least this fast is the
 * plane-out, not level flight yet. Measured over `SETTLE_WINDOW` fixes.
 */
const SETTLE_MPH_PER_S = 3;
const SETTLE_WINDOW = 2;
/** The plane-out is waited for only below this height. */
const PLANE_OUT_FT = 100;
/** At or below this descent rate the canopy has levelled out, falling or not. */
const SETTLED_MPH = 2;
/** Give up looking for level flight this long after the rotation stops. */
const LEVEL_SEARCH_S = 10;

function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }

  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.floor(sorted.length / 2)];
}

/** Reliably rotating the other way. */
function turningAgainst(sample: TrackSample, sign: number): boolean {
  return sample.rateReliable && sample.turnRateDps * sign < -TURN_EXIT_DPS;
}

/** Descent rate in the seconds before `index`: what "flying straight" was. */
export function baselineDescentMph(samples: readonly TrackSample[], index: number): number {
  const t = samples[index].t;
  const values: number[] = [];

  for (let i = index - 1; i >= 0 && samples[i].t >= t - BASELINE_S; i--) {
    values.push(samples[i].vSpeedMph);
  }

  return values.length > 0 ? median(values) : samples[index].vSpeedMph;
}

/**
 * Where the turn should be said to START, given where the heading starts
 * changing. Two cues, either or both of which a turn may have:
 *
 * - **the dive** — descent rate rising past `DIVE_MARGIN_MPH` above what
 *   it was in straight flight, as the input pitches the canopy down.
 * - **the bump** — descent rate DROPPING first: a pilot can load the
 *   canopy briefly to induce a swing and reach a steeper pitch. Optional;
 *   a dip of `BUMP_MARGIN_MPH` below straight flight before the dive counts.
 *
 * The start is the bump's onset when there is one, else the dive's. Looked
 * for at most `START_LOOKBACK_S` back, and never into the previous turn or
 * into turning the other way. (A trained detector is planned to replace
 * this; the heuristic only has to give the handles a sensible first place.)
 */
export function turnStart(
  samples: readonly TrackSample[],
  rotationStart: number,
  floor = 0
): { start: number; dive: number; bump: number | null } {
  const t = samples[rotationStart].t;
  const sign = Math.sign(samples[rotationStart].turnRateDps);
  let lookback = rotationStart;

  while (
    lookback > floor &&
    samples[lookback - 1].t >= t - START_LOOKBACK_S &&
    !turningAgainst(samples[lookback - 1], sign)
  ) {
    lookback--;
  }

  // What the descent rate was in straight flight, before any of this
  const baseline = baselineDescentMph(samples, lookback);
  const v = (i: number) => samples[i].vSpeedMph;
  let dive = rotationStart;

  // Back to where the descent rate crossed the threshold on its way up
  while (dive > lookback && v(dive - 1) > baseline + DIVE_MARGIN_MPH) {
    dive--;
  }

  // How far back a bump's onset may be: further than the lookback, with
  // the same limits (the previous turn, turning the other way)
  let reach = lookback;

  while (
    reach > floor &&
    samples[reach - 1].t >= t - START_LOOKBACK_S - BUMP_ONSET_EXTRA_S &&
    !turningAgainst(samples[reach - 1], sign)
  ) {
    reach--;
  }

  // The bump: the lowest descent rate before the dive, if low enough
  let low = dive;

  for (let i = dive; i >= lookback; i--) {
    if (v(i) < v(low)) {
      low = i;
    }
  }

  if (v(low) > baseline - BUMP_MARGIN_MPH) {
    return { start: dive, dive, bump: null };
  }

  // Back through the dip, then up the drop to where it began, within the
  // lookback. This is the answer unless the drop clearly began earlier
  let bump = low;

  while (bump > lookback && v(bump - 1) < baseline - BUMP_MARGIN_MPH) {
    bump--;
  }
  while (bump > lookback && v(bump - 1) > v(bump) + 0.05 && v(bump - 1) <= baseline + DIVE_MARGIN_MPH) {
    bump--;
  }

  bump = earlierBumpOnset(samples, bump, low, reach) ?? bump;

  return { start: bump, dive, bump };
}

/**
 * Where a bump that the lookback cut short really began: walking on, past
 * `from`, across the bottom of the dip and up the drop, as far as `reach`, while it is still falling at least
 * `BUMP_ONSET_MPH_PER_S`. Only a clean onset counts: the walk has to stop
 * short of `reach`, and the drop from there to the bottom has to average
 * `BUMP_MIN_DROP_MPH_PER_S`. A slow drift down over several
 * seconds, or the end of a previous dive, has no such onset; null then.
 */
function earlierBumpOnset(samples: readonly TrackSample[], from: number, low: number, reach: number): number | null {
  const v = (i: number) => samples[i].vSpeedMph;
  const dropping = (i: number) =>
    v(i - 1) - v(i) >= BUMP_ONSET_MPH_PER_S * (samples[i].t - samples[i - 1].t);

  let onset = from;

  // The lookback may have cut into the bottom of the dip: back across it
  while (onset > reach && Math.abs(v(onset - 1) - v(low)) < BUMP_MARGIN_MPH) {
    onset--;
  }
  if (onset <= reach || !dropping(onset)) {
    return null;
  }
  while (onset > reach && dropping(onset)) {
    onset--;
  }

  const rate = (v(onset) - v(low)) / (samples[low].t - samples[onset].t);

  return onset > reach && rate >= BUMP_MIN_DROP_MPH_PER_S ? onset : null;
}

/**
 * Where the turn should be said to END: the first fix after the rotation
 * stops at which the descent rate is back to what it was before the turn —
 * level flight, the canopy no longer converting height into speed — and
 * has stopped falling. The second half matters when the canopy was coming
 * down fast before the turn (27 mph in one real landing): the plane-out
 * passes that rate on its way down to 2 or 3, and ending there cut the
 * recovery in half. Only near the ground (`PLANE_OUT_FT`). Capped at
 * touchdown.
 */
/** Descent rate still falling quickly over the next few fixes. */
function stillSettling(samples: readonly TrackSample[], i: number, touchdown: number): boolean {
  const ahead = Math.min(i + SETTLE_WINDOW, touchdown);

  // Down to nothing: whatever follows is the swing up, not the plane-out.
  // And only near the ground: up high the canopy swings through level
  // flight and carves on, and waiting for it to settle added rotation that
  // was not part of the turn (630s read as 720)
  if (ahead === i || samples[i].vSpeedMph <= SETTLED_MPH || samples[i].altFt > PLANE_OUT_FT) {
    return false;
  }

  const fall = samples[i].vSpeedMph - samples[ahead].vSpeedMph;

  return fall >= SETTLE_MPH_PER_S * (samples[ahead].t - samples[i].t);
}

export function levelFlightIndex(
  samples: readonly TrackSample[],
  rotationEnd: number,
  baselineMph: number,
  touchdown: number
): number {
  const limit = samples[rotationEnd].t + LEVEL_SEARCH_S;
  const sign = Math.sign(samples[rotationEnd].turnRateDps);

  for (let i = rotationEnd; i <= touchdown && samples[i].t <= limit; i++) {
    if (samples[i].vSpeedMph <= baselineMph + LEVEL_MARGIN_MPH && !stillSettling(samples, i, touchdown)) {
      return i;
    }

    // The next turn started before this one levelled out: stop where it does
    if (i > rotationEnd && turningAgainst(samples[i], sign)) {
      return i - 1;
    }
  }

  return Math.min(touchdown, rotationEnd);
}

/**
 * Every turn worth importing, in time order. A turn is a run of fixes
 * rotating one way at `TURN_ENTER_DPS` or more (short pauses bridged),
 * widened to where the rate drops below `TURN_EXIT_DPS`, rotating
 * `MIN_ROTATION_DEG` or more in total. Only canopy flight is searched.
 */
export function findTurnCandidates(samples: readonly TrackSample[]): TurnCandidate[] {
  if (samples.length < 3) {
    return [];
  }

  const first = canopyStartIndex(samples);
  const touchdown = touchdownIndex(samples, first);
  const runs: { from: number; to: number; sign: number }[] = [];

  for (let i = first; i <= touchdown; i++) {
    const rate = samples[i].turnRateDps;

    if (Math.abs(rate) < TURN_ENTER_DPS || !samples[i].rateReliable) {
      continue;
    }

    const sign = Math.sign(rate);
    const last = runs[runs.length - 1];

    if (last && last.sign === sign && samples[i].t - samples[last.to].t <= MERGE_GAP_S) {
      last.to = i;
    } else {
      runs.push({ from: i, to: i, sign });
    }
  }

  const candidates: TurnCandidate[] = [];

  runs.forEach(run => {
    let from = run.from;
    let to = run.to;

    const turning = (i: number) =>
      samples[i].turnRateDps * run.sign > TURN_EXIT_DPS || !samples[i].rateReliable;

    while (from > first && turning(from - 1)) {
      from--;
    }
    while (to < touchdown && turning(to + 1)) {
      to++;
    }

    // Widening can make neighbouring runs overlap; the earlier one wins
    const previous = candidates[candidates.length - 1];

    if (previous && from <= previous.endIndex) {
      return;
    }

    const rotation = samples[to].turnDeg - samples[from].turnDeg;

    if (Math.abs(rotation) < MIN_ROTATION_DEG) {
      return;
    }

    const { start: startIndex, dive, bump } = turnStart(samples, from, previous ? previous.endIndex + 1 : first);
    const baseline = baselineDescentMph(samples, startIndex);
    // Level flight is looked for once most of the rotation is done. Not
    // after ALL of it: a swoop keeps carving gently all the way down, long
    // after the dive is over. Not after only the fast part either: a flat
    // turn never leaves level flight at all.
    let mostlyTurned = run.to;

    while (
      mostlyTurned < to &&
      Math.abs(samples[mostlyTurned].turnDeg - samples[from].turnDeg) < MOSTLY_TURNED * Math.abs(rotation)
    ) {
      mostlyTurned++;
    }

    const endIndex = levelFlightIndex(samples, mostlyTurned, baseline, touchdown);

    candidates.push({
      startIndex,
      endIndex,
      rotationDeg: samples[endIndex].turnDeg - samples[startIndex].turnDeg,
      bumpIndex: bump,
      diveIndex: dive,
      rotationStartIndex: from,
      rotationEndIndex: to,
      landing: samples[endIndex].altFt < LANDING_END_FT
    });
  });

  return candidates;
}

/** "270 L", from a signed measured rotation: the nearest quarter turn. */
export function turnName(rotationDeg: number): string {
  const quarter = Math.max(1, Math.round(Math.abs(rotationDeg) / 90)) * 90;

  return `${quarter} ${rotationDeg < 0 ? 'L' : 'R'}`;
}

/** A wind profile with every direction reversed: `addWind` run backwards. */
export function reverseWind(wind: WindProfile): WindProfile {
  return {
    ...wind,
    winds: wind.winds.map(row => ({ ...row, direction: (row.direction + 180) % 360 }))
  };
}

/**
 * Takes the wind out of a ground track: the inverse of `addWind`, holding
 * the same point (index 0, the landing) fixed.
 *
 * `addWind` moves every earlier point UPWIND by the drift accumulated
 * between it and the landing, which is how a still-air plan becomes the
 * line flown over the ground. Running it with every direction reversed
 * moves them back downwind by the same amounts. Altitudes must be heights
 * above the GROUND, since that is what the profile is indexed by.
 */
export function removeWind(path: FlightPath, wind: WindProfile): FlightPath {
  return addWind(path, reverseWind(wind), true);
}

export interface ExtractTurnOptions {
  /** Take this wind out. Null keeps the ground track as flown. */
  wind: WindProfile | null;
  /** Make a left turn a right one (and vice versa). */
  mirror?: boolean;
}

/**
 * The chosen fixes as a manoeuvre path: landing (`end`) first, the last
 * point marked as the point of manoeuvre, altitude in feet above `end`.
 *
 * The wind is removed BEFORE the altitudes are re-based: the profile is
 * indexed by height above the ground, and a turn practised at 4,000 ft was
 * flown in the 4,000 ft wind even though it is replayed as if it ended on
 * the ground.
 */
export function extractTurn(
  rows: readonly GnssRow[],
  start: number,
  end: number,
  { wind, mirror = false }: ExtractTurnOptions
): FlightPath {
  if (rows.length === 0 || end <= start) {
    return [];
  }

  const groundM = rows[touchdownRowIndex(rows)].hMSL;
  let path: FlightPath = rows.slice(start, end + 1).map(row => turf.point([row.lon, row.lat], {
    time: row.time,
    pom: 0,
    alt: (row.hMSL - groundM) * metersToFeet
  }) as FlightPoint).reverse();

  if (wind && wind.winds.length > 0) {
    path = removeWind(path, wind);
  }

  const baseFt = path[0].properties.alt;

  path = path.map(point => turf.point(point.geometry.coordinates, {
    ...point.properties,
    alt: point.properties.alt - baseFt
  }) as FlightPoint);

  if (mirror) {
    path = mirrorPath(path);
  }

  path[path.length - 1].properties.pom = 1;

  return path;
}

/** Seconds of fixes kept before canopy flight starts and after touchdown. */
const KEEP_MARGIN_S = 5;

export interface PreparedImport {
  /**
   * The fixes worth keeping: canopy flight, a margin either side, and only
   * the columns turns are read from. What a saved track stores.
   */
  rows: GnssRow[];
  samples: TrackSample[];
  candidates: TurnCandidate[];
  /** Winds read off the climb, if the file has one. */
  climbWinds: ClimbWindRow[];
  /** Where and when it landed — what the archived forecast is asked for. */
  landing: { lat: number; lng: number; time: number; groundMsl: number };
}

function keepColumns(row: GnssRow): GnssRow {
  const kept: GnssRow = { time: row.time, lat: row.lat, lon: row.lon, hMSL: row.hMSL };

  (['velN', 'velE', 'velD'] as const).forEach(key => {
    if (typeof row[key] === 'number') {
      kept[key] = row[key];
    }
  });

  return kept;
}

/**
 * Everything the import screen needs from a parsed file. Works on a whole
 * session (climb included) and equally on the rows a saved track kept, which
 * is how a saved import is opened again.
 */
export function prepareImport(allRows: readonly GnssRow[]): PreparedImport {
  const jump = trimToJump(allRows);
  const exitIndex = allRows.length - jump.length;
  const jumpSamples = trackKinematics(jump);
  const touchdown = touchdownRowIndex(jump);
  const canopy = canopyStartIndex(jumpSamples);
  const t = (i: number) => jump[i].time;
  let from = canopy;
  let to = touchdown;

  while (from > 0 && t(canopy) - t(from - 1) <= KEEP_MARGIN_S * 1000) {
    from--;
  }
  while (to < jump.length - 1 && t(to + 1) - t(touchdown) <= KEEP_MARGIN_S * 1000) {
    to++;
  }

  const rows = jump.slice(from, to + 1).map(keepColumns);
  const samples = trackKinematics(rows);
  const landed = rows[touchdownRowIndex(rows)];
  const candidates = findTurnCandidates(samples);

  return {
    rows,
    samples,
    candidates,
    climbWinds: windFromClimb(allRows, exitIndex, landed.hMSL),
    landing: { lat: landed.lat, lng: landed.lon, time: landed.time, groundMsl: landed.hMSL }
  };
}

/**
 * Rotation of fixes `start`..`end` IN THE AIR: the canopy's own rotation,
 * with the wind at each fix's height taken off its velocity (heights from
 * `groundMsl`, metres).
 *
 * The wind changes how a turn's ends point (crab), not how many times the
 * canopy went round. So this is `groundTurnDeg`, the ground track's
 * rotation over the same fixes, corrected by how the crab (air heading
 * minus ground heading, at one fix) changed from entry to exit.
 * Accumulating the air headings fix by fix instead was fragile:
 * subtracting a forecast wind leaves the canopy slow in the air through
 * the bottom of a dive, where the air heading is mostly the forecast's
 * error; and comparing air headings at the two ends was thrown by a
 * velocity reversal at the end of a turn, which the crab cancels.
 */
export function airTurnDeg(
  rows: readonly GnssRow[],
  start: number,
  end: number,
  wind: WindProfile,
  groundMsl: number,
  groundTurnDeg: number
): number {
  const air = (i: number) => {
    const v = velocity(rows, i);
    const w = getWindAt(wind, (rows[i].hMSL - groundMsl) * metersToFeet, true);
    // A wind row says where it blows FROM
    const to = (w.direction + 180) * DEG;
    const e = v.e - w.speedKts * KTS_TO_MPS * Math.sin(to);
    const n = v.n - w.speedKts * KTS_TO_MPS * Math.cos(to);

    return {
      crab: smallestStep(Math.atan2(v.e, v.n) / DEG, Math.atan2(e, n) / DEG),
      // Both headings have to mean something
      ok: Math.hypot(e, n) * MPS_TO_KTS >= UNRELIABLE_HEADING_KTS &&
        Math.hypot(v.e, v.n) * MPS_TO_KTS >= UNRELIABLE_HEADING_KTS
    };
  };
  // The crab at the nearest fix to each end where it can be read
  const crabNear = (from: number, step: 1 | -1) => {
    for (let i = from; i >= start && i <= end; i += step) {
      const a = air(i);

      if (a.ok) {
        return a.crab;
      }
    }

    return 0;
  };

  return groundTurnDeg + crabNear(end, -1) - crabNear(start, 1);
}
