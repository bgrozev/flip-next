/**
 * Reading a FlySight track.
 *
 * `util/csv.extractPathFromCsv` already reads one, and cannot be reused: it
 * keeps lat/lon/time/hMSL and throws the velocity columns away. Those columns
 * — `velN`, `velE`, `velD` — are exactly what maximum vertical speed, speed
 * through a speed course and glide ratio are computed from, so a track
 * imported for ANALYSIS has to be parsed differently from one imported to be
 * a manoeuvre shape.
 *
 * Two formats, told apart by their first bytes:
 *
 * - **FlySight 2** starts `$FLYS`. Records are typed (`$GNSS`, `$IMU`,
 *   `$BARO`, ...) and `$COL,GNSS,...` declares the column order, which is
 *   read rather than assumed. The non-GNSS records are where a raw session
 *   file's tens of megabytes live, and they are skipped without being parsed.
 * - **FlySight 1** is plain CSV: a header row of column names, then a row of
 *   units, then data.
 *
 * Everything here is pure and synchronous. Chunking a large file so the UI
 * survives it is `util/flysightImport`'s job — keeping that out of here is
 * what makes the parsing testable without a DOM or a clock.
 */
import { GnssRow } from '../types';

/** The columns we keep, in FlySight's own names. */
const NUMERIC_COLUMNS = [
  'lat', 'lon', 'hMSL', 'velN', 'velE', 'velD', 'hAcc', 'vAcc', 'sAcc', 'numSV'
] as const;

type NumericColumn = typeof NUMERIC_COLUMNS[number];

export interface ParsedTrack {
  rows: GnssRow[];
  /** 'flysight2' | 'flysight1', for a message that can say what it read. */
  format: 'flysight2' | 'flysight1';
  /** Lines that looked like data and could not be read. Usually zero. */
  skipped: number;
}

export class FlySightParseError extends Error {}

/** Splits a CSV line. FlySight quotes nothing, so this is a plain split. */
function fields(line: string): string[] {
  return line.split(',');
}

/**
 * One data row, given where each column sits. Returns null when the fix is
 * unusable: time and position are COORDINATES, so a bad one drops the row
 * rather than being defaulted to somewhere on the equator — the same rule
 * the wind rows follow for altitude.
 */
function toRow(
  values: readonly string[],
  timeIndex: number,
  numericIndex: Partial<Record<NumericColumn, number>>
): GnssRow | null {
  const rawTime = values[timeIndex];

  if (rawTime === undefined) {
    return null;
  }

  const time = Date.parse(rawTime.trim());

  if (Number.isNaN(time)) {
    return null;
  }

  const read = (column: NumericColumn): number | undefined => {
    const index = numericIndex[column];

    if (index === undefined) {
      return undefined;
    }

    const raw = values[index];

    if (raw === undefined || raw.trim() === '') {
      return undefined;
    }

    const value = Number(raw);

    return Number.isFinite(value) ? value : undefined;
  };

  const lat = read('lat');
  const lon = read('lon');
  const hMSL = read('hMSL');

  if (lat === undefined || lon === undefined || hMSL === undefined) {
    return null;
  }

  const row: GnssRow = { time, lat, lon, hMSL };

  (['velN', 'velE', 'velD', 'hAcc', 'vAcc', 'sAcc', 'numSV'] as const).forEach(column => {
    const value = read(column);

    if (value !== undefined) {
      row[column] = value;
    }
  });

  return row;
}

/** Maps FlySight's column names to where they sit in a row. */
function indexColumns(names: readonly string[]): {
  timeIndex: number;
  numericIndex: Partial<Record<NumericColumn, number>>;
} {
  const trimmed = names.map(n => n.trim());
  const numericIndex: Partial<Record<NumericColumn, number>> = {};

  NUMERIC_COLUMNS.forEach(column => {
    const index = trimmed.indexOf(column);

    if (index !== -1) {
      numericIndex[column] = index;
    }
  });

  return { timeIndex: trimmed.indexOf('time'), numericIndex };
}

/**
 * An INCREMENTAL parser: lines go in a chunk at a time, fixes come out at the
 * end. Incremental because a raw session file is tens of megabytes, and the
 * caller has to be able to yield to the browser between chunks — parsing it
 * in one pass locks the UI for long enough to look broken.
 *
 * A state machine rather than a closure over the whole text, so nothing here
 * ever holds more than the chunk it was handed plus the fixes it has kept.
 */
export interface FlySightParser {
  /** Feed the next lines, in file order. */
  push(lines: readonly string[]): void;
  /** What was read. Safe to call once. */
  finish(): ParsedTrack;
}

export function createFlySightParser(): FlySightParser {
  let format: ParsedTrack['format'] | null = null;
  let timeIndex = -1;
  let numericIndex: Partial<Record<NumericColumn, number>> = {};
  let unreadable = 0;
  const rows: GnssRow[] = [];

  /** FlySight 1's units row is one unreadable line; that is not damage. */
  let unitsRowAllowance = 0;

  const line = (raw: string): void => {
    if (format === null) {
      if (raw.trim() === '') {
        return;
      }

      if (raw.trimStart().startsWith('$FLYS')) {
        format = 'flysight2';

        return;
      }

      // FlySight 1: the first non-empty line IS the header, and a units row
      // follows it.
      format = 'flysight1';
      ({ timeIndex, numericIndex } = indexColumns(fields(raw)));
      unitsRowAllowance = 1;

      return;
    }

    if (format === 'flysight2') {
      if (raw.startsWith('$COL,GNSS,')) {
        // Drop `$COL` and `GNSS`; what is left is the column names, in
        // order, aligned with a `$GNSS` record's fields after its own tag.
        ({ timeIndex, numericIndex } = indexColumns(fields(raw).slice(2)));

        return;
      }

      // Everything that is not a GNSS record is skipped WITHOUT being split.
      // That is what keeps a session file's $IMU records from costing
      // anything: they are the bulk of the file and never become arrays.
      if (!raw.startsWith('$GNSS,')) {
        return;
      }

      if (timeIndex === -1) {
        unreadable += 1;

        return;
      }

      const row = toRow(fields(raw).slice(1), timeIndex, numericIndex);

      if (row) {
        rows.push(row);
      } else {
        unreadable += 1;
      }

      return;
    }

    if (raw.trim() === '') {
      return;
    }

    const row = timeIndex === -1 ? null : toRow(fields(raw), timeIndex, numericIndex);

    if (row) {
      rows.push(row);
    } else if (unitsRowAllowance > 0) {
      unitsRowAllowance -= 1;
    } else {
      unreadable += 1;
    }
  };

  return {
    push(lines) {
      lines.forEach(line);
    },
    finish() {
      if (format === 'flysight1' && timeIndex === -1) {
        throw new FlySightParseError(
          'That does not look like a FlySight track — it has no "time" column.'
        );
      }

      if (rows.length === 0) {
        throw new FlySightParseError(
          'No usable GPS fixes in that file. Is it a FlySight track?'
        );
      }

      return { rows, format: format ?? 'flysight1', skipped: unreadable };
    }
  };
}

/** The whole file at once. A wrapper over the incremental parser. */
export function parseFlySight(text: string): ParsedTrack {
  const parser = createFlySightParser();

  parser.push(text.split(/\r?\n/));

  return parser.finish();
}

/** Below this, a track is too short for trimming to mean anything. */
const MIN_JUMP_ROWS = 10;

/**
 * Vertical accuracy (m) beyond which a fix cannot be trusted to say how high
 * it is.
 *
 * A receiver coming out of cold start reports altitudes that are hundreds of
 * metres out and says so: one real file opens with `vAcc` at 1739 m on four
 * satellites, drops through 875, 534, 185 and settles near 2 m once it has a
 * proper fix. Deliberately loose — this is not a quality filter, it is the
 * line past which "highest" is meaningless.
 */
const MAX_TRUSTED_VACC_M = 50;

/** Whether a fix's altitude is good enough to be compared with another's. */
function altitudeIsTrustworthy(row: GnssRow): boolean {
  return typeof row.vAcc !== 'number' || row.vAcc <= MAX_TRUSTED_VACC_M;
}

/**
 * The jump, out of a session that also holds the climb.
 *
 * A FlySight 2 session usually starts on the ground and stops after landing,
 * so a raw file is mostly aeroplane — which would swamp the map and make
 * every statistic meaningless. The heuristic is deliberately the simplest one
 * that is explainable: **everything from the highest fix onwards**. For one
 * jump per session, that is exit to landing.
 *
 * **Fixes the receiver does not believe are not eligible to be the highest.**
 * That is the whole of the second rule, and it exists because a real file
 * broke the first: a logger switched on in the aircraft spends its first
 * second or two in cold start and reports 3300 m — a kilometre above anywhere
 * the aeroplane went — with `vAcc` at 1739 m. The maximum landed on that,
 * nothing was trimmed, and the map drew the entire climb. `vAcc` is the
 * receiver's own opinion of the number, so this asks it rather than guessing.
 *
 * What it does NOT handle, stated so nobody assumes otherwise: a file holding
 * two jumps (it keeps only the second), or a climb that tops out after exit
 * — which does not happen. A file already trimmed to a jump is unaffected,
 * because its highest fix is its first.
 */
export function trimToJump(rows: readonly GnssRow[]): GnssRow[] {
  if (rows.length < MIN_JUMP_ROWS) {
    return [...rows];
  }

  // A file whose every fix is doubtful (or which carries no `vAcc` at all)
  // still gets an answer: then the rule is the old one, over everything.
  const eligible = rows.some(altitudeIsTrustworthy) ? altitudeIsTrustworthy : () => true;
  let highest = rows.findIndex(eligible);

  rows.forEach((row, index) => {
    if (eligible(row) && row.hMSL > rows[highest].hMSL) {
      highest = index;
    }
  });

  const trimmed = rows.slice(highest);

  // Refuse to trim down to nothing: a track that descends from its first fix
  // is already a jump, and one whose maximum is near the end is not something
  // this heuristic understands.
  return trimmed.length >= MIN_JUMP_ROWS ? trimmed : [...rows];
}
