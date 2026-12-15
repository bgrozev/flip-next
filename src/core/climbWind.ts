/**
 * Winds measured on the ride up.
 *
 * The aircraft flies at a roughly constant airspeed, so its GROUND velocity
 * is that airspeed in whatever direction it is pointing, plus the wind.
 * Plotted east against north, the fixes of a climbing turn sit on a circle
 * whose CENTRE is the wind.
 *
 * A circle per altitude band needs the aircraft to turn through most of a
 * circle in that band, and real climbs do not: in a season of FlySight
 * files, a 1,000 ft band rarely spans more than 40-150° of heading. So the
 * radius is not fitted per band on its own. Every band is fitted at once,
 * each with its own airspeed but those airspeeds tied together: rising
 * with height as true airspeed does at a constant indicated airspeed
 * (`TAS_PER_KFT`), give or take a couple of knots. A band that circled sets
 * its own radius; one that only weaved borrows its neighbours', and with
 * the radius known, a few tens of degrees of turn pin the centre; a dead-straight band still cannot (the wind along the track trades
 * against airspeed, across it against crab), and is left out.
 *
 * Each band is kept or dropped on its own merits: the uncertainty of its
 * wind from the fit (`MAX_WIND_SD_KTS`) and how well its fixes sit on the
 * circle (`MAX_RESIDUAL_KTS`). Fixes are thinned to one a second first,
 * since the scatter of 5 Hz fixes is not independent and would make the
 * uncertainty look five times smaller than it is.
 *
 * (A canopy turn cannot be used the same way: its airspeed changes through
 * the dive, so its fixes do not sit on a circle.)
 */
import { GnssRow } from '../types';
import { metersToFeet } from './units';
import { WindRow, createWindRow } from './wind';

const MPS_TO_KTS = 1.943844;
/** Slower than this, the aircraft is on the ground. */
const AIRBORNE_KTS = 50;
/** Climbing at least this fast (m/s): leaves out the take-off roll and descents. */
const CLIMBING_MPS = 0.5;
/** Altitude band each wind is fitted over, feet. */
export const CLIMB_BAND_FT = 1000;
/** Fixes are thinned to one per this many seconds. */
const THIN_S = 1;
const MIN_FIXES = 15;
/** Bands whose ground track spans less than this are not fitted at all. */
const MIN_SPREAD_DEG = 30;
/** True airspeed gained per 1000 ft at constant indicated airspeed. */
const TAS_PER_KFT = 0.015;
/** How far the airspeed may stray from that, knots per 1000 ft (one sigma). */
const AIRSPEED_DRIFT_KTS = 2;
/** Typical scatter of a fix about the circle, knots: weighs the tie above. */
const FIX_NOISE_KTS = 1.5;
/** A band's wind must be known to within this (one sigma, knots). */
const MAX_WIND_SD_KTS = 1.8;
/** A band whose fixes scatter more than this (RMS, knots) is not trusted. */
const MAX_RESIDUAL_KTS = 5;
/** Plausible jump-aircraft airspeeds, knots. */
const AIRSPEED_RANGE_KTS: [number, number] = [55, 160];

export const SOURCE_CLIMB = 'climb';

interface Fix {
  /** Ground velocity east / north, knots. */
  x: number;
  y: number;
  /** Height above ground, thousands of feet. */
  kft: number;
}

interface Band {
  band: number;
  fixes: Fix[];
  spreadDeg: number;
}

/** Spread of headings: 360 minus the widest gap between them. */
function headingSpreadDeg(fixes: readonly Fix[]): number {
  const angles = fixes
    .map(f => ((Math.atan2(f.x, f.y) * 180) / Math.PI + 360) % 360)
    .sort((a, b) => a - b);

  if (angles.length < 2) {
    return 0;
  }

  let widestGap = 360 - angles[angles.length - 1] + angles[0];

  for (let i = 1; i < angles.length; i++) {
    widestGap = Math.max(widestGap, angles[i] - angles[i - 1]);
  }

  return 360 - widestGap;
}

/** Solves `a x = b` by Gaussian elimination with partial pivoting; null if singular. */
function solveLinear(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;

    for (let r = col + 1; r < n; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) {
        pivot = r;
      }
    }
    if (Math.abs(m[pivot][col]) < 1e-12) {
      return null;
    }
    [m[col], m[pivot]] = [m[pivot], m[col]];

    for (let r = col + 1; r < n; r++) {
      const f = m[r][col] / m[col][col];

      for (let c = col; c <= n; c++) {
        m[r][c] -= f * m[col][c];
      }
    }
  }

  const x = new Array<number>(n).fill(0);

  for (let r = n - 1; r >= 0; r--) {
    let sum = m[r][n];

    for (let c = r + 1; c < n; c++) {
      sum -= m[r][c] * x[c];
    }
    x[r] = sum / m[r][r];
  }

  return x;
}

interface JointFit {
  winds: { east: number; north: number; airspeedKts: number; sdKts: number; residualKts: number }[];
}

/**
 * Least squares over every band at once. Parameters per band: its airspeed
 * and its wind; each fix contributes |ground velocity - wind| - airspeed.
 *
 * The airspeeds are TIED: between neighbouring bands, a pseudo-observation
 * says the airspeed rose as true airspeed does at constant indicated
 * (`TAS_PER_KFT`), give or take `AIRSPEED_DRIFT_KTS` per 1000 ft. A band
 * that circled reads its own airspeed and overrides the tie; a band that
 * only weaved borrows its neighbours'. Levenberg-Marquardt.
 */
function fitJoint(bands: readonly Band[]): JointFit | null {
  // A band's airspeed is at its middle; within it, it rises with height too
  const fixes = bands.flatMap((b, bi) => b.fixes.map(f => ({
    ...f,
    bi,
    s: 1 + TAS_PER_KFT * (f.kft - ((b.band + 0.5) * CLIMB_BAND_FT) / 1000)
  })));
  const B = bands.length;
  const P = 3 * B;
  const N = fixes.length;

  if (N <= P) {
    return null;
  }

  // Index of band bi's airspeed / wind east / wind north
  const iAir = (bi: number) => 3 * bi;
  const iEast = (bi: number) => 3 * bi + 1;
  const iNorth = (bi: number) => 3 * bi + 2;
  const ties = bands.slice(1).map((band, k) => {
    const gap = band.band - bands[k].band;

    return {
      lo: k,
      hi: k + 1,
      ratio: 1 + TAS_PER_KFT * gap,
      weight: FIX_NOISE_KTS / (AIRSPEED_DRIFT_KTS * Math.sqrt(gap))
    };
  });

  let p = bands.flatMap(b => [b.fixes.reduce((sum, f) => sum + Math.hypot(f.x, f.y), 0) / b.fixes.length, 0, 0]);

  const evaluate = (params: number[]) => {
    const jtj = Array.from({ length: P }, () => new Array<number>(P).fill(0));
    const jtr = new Array<number>(P).fill(0);
    let cost = 0;
    let fixCost = 0;
    const bandCost = new Array<number>(B).fill(0);
    const add = (idx: number[], j: number[], r: number) => {
      for (let a = 0; a < idx.length; a++) {
        jtr[idx[a]] += j[a] * r;
        for (let b = 0; b < idx.length; b++) {
          jtj[idx[a]][idx[b]] += j[a] * j[b];
        }
      }
      cost += r * r;
    };

    fixes.forEach(f => {
      const dx = f.x - params[iEast(f.bi)];
      const dy = f.y - params[iNorth(f.bi)];
      const dist = Math.max(1e-6, Math.hypot(dx, dy));
      const r = dist - params[iAir(f.bi)] * f.s;

      add([iAir(f.bi), iEast(f.bi), iNorth(f.bi)], [-f.s, -dx / dist, -dy / dist], r);
      fixCost += r * r;
      bandCost[f.bi] += r * r;
    });
    ties.forEach(t => {
      add([iAir(t.hi), iAir(t.lo)], [t.weight, -t.weight * t.ratio], t.weight * (params[iAir(t.hi)] - t.ratio * params[iAir(t.lo)]));
    });

    return { jtj, jtr, cost, fixCost, bandCost };
  };

  let current = evaluate(p);
  let lambda = 1e-3;

  for (let iter = 0; iter < 100; iter++) {
    const damping = lambda;
    const damped = current.jtj.map((row, i) => row.map((x, j) => (i === j ? x * (1 + damping) + 1e-9 : x)));
    const step = solveLinear(damped, current.jtr.map(v => -v));

    if (!step) {
      return null;
    }

    const trial = p.map((x, i) => x + step[i]);
    const next = evaluate(trial);

    if (next.cost < current.cost) {
      const done = current.cost - next.cost < 1e-10 * Math.max(1, current.cost);

      p = trial;
      current = next;
      lambda = Math.max(1e-9, lambda / 10);
      if (done) {
        break;
      }
    } else {
      lambda *= 10;
      if (lambda > 1e9) {
        break;
      }
    }
  }

  // Parameter covariance: sigma^2 (J'J)^-1, the needed columns solved for
  const sigma2 = current.fixCost / (N - P);
  const column = (k: number) => solveLinear(current.jtj, current.jtj.map((_, i) => (i === k ? 1 : 0)));

  return {
    winds: bands.map((b, bi) => {
      const ce = column(iEast(bi));
      const cn = column(iNorth(bi));
      const variance = ce && cn ? sigma2 * (ce[iEast(bi)] + cn[iNorth(bi)]) : Infinity;

      return {
        east: p[iEast(bi)],
        north: p[iNorth(bi)],
        airspeedKts: p[iAir(bi)],
        sdKts: Math.sqrt(Math.max(0, variance)),
        residualKts: Math.sqrt(current.bandCost[bi] / b.fixes.length)
      };
    })
  };
}

export interface ClimbWindRow extends WindRow {
  /** Fit quality, for the panel to show. */
  coverageDeg: number;
  residualKts: number;
  /** One-sigma uncertainty of the wind, knots. */
  sdKts: number;
}

/**
 * Wind rows measured during the climb, one per `CLIMB_BAND_FT` band whose
 * wind the fit could pin down, at the band's middle, heights in feet above
 * `groundMsl` (metres). `rows` is the whole session; only the fixes before
 * `exitIndex` (the jump's highest) are read. Empty when the file starts at
 * exit, which is common: many loggers are switched on in the door.
 */
export function windFromClimb(
  rows: readonly GnssRow[],
  exitIndex: number,
  groundMsl: number
): ClimbWindRow[] {
  const byBand = new Map<number, Fix[]>();
  let lastTime = -Infinity;

  for (let i = 0; i < exitIndex && i < rows.length; i++) {
    const { velN, velE, velD, hMSL, time } = rows[i];

    if (typeof velN !== 'number' || typeof velE !== 'number' || time - lastTime < THIN_S * 1000) {
      continue;
    }

    const east = velE * MPS_TO_KTS;
    const north = velN * MPS_TO_KTS;

    if (Math.hypot(east, north) < AIRBORNE_KTS || (typeof velD === 'number' && velD > -CLIMBING_MPS)) {
      continue;
    }

    lastTime = time;

    const heightFt = (hMSL - groundMsl) * metersToFeet;
    const band = Math.floor(heightFt / CLIMB_BAND_FT);
    const list = byBand.get(band) ?? [];

    list.push({ x: east, y: north, kft: heightFt / 1000 });
    byBand.set(band, list);
  }

  let bands: Band[] = [...byBand.entries()]
    .sort(([a], [b]) => a - b)
    .map(([band, fixes]) => ({ band, fixes, spreadDeg: headingSpreadDeg(fixes) }))
    .filter(b => b.fixes.length >= MIN_FIXES && b.spreadDeg >= MIN_SPREAD_DEG);

  // Fit, drop the bands that sit badly on the circle (a level-off, a power
  // change) so they cannot drag the shared airspeed, and fit again
  let fit = bands.length > 0 ? fitJoint(bands) : null;

  if (fit) {
    const keep = fit.winds.map(w => w.residualKts <= MAX_RESIDUAL_KTS);

    if (keep.some(k => !k)) {
      bands = bands.filter((_, i) => keep[i]);
      fit = bands.length > 0 ? fitJoint(bands) : null;
    }
  }

  if (!fit) {
    return [];
  }

  const result: ClimbWindRow[] = [];

  bands.forEach((b, i) => {
    const w = fit!.winds[i];

    if (
      !(w.sdKts <= MAX_WIND_SD_KTS) ||
      w.residualKts > MAX_RESIDUAL_KTS ||
      w.airspeedKts < AIRSPEED_RANGE_KTS[0] ||
      w.airspeedKts > AIRSPEED_RANGE_KTS[1]
    ) {
      return;
    }

    const speed = Math.hypot(w.east, w.north);
    // The centre is where the wind blows TO; a wind row says where it is FROM
    const from = ((Math.atan2(-w.east, -w.north) * 180) / Math.PI + 360) % 360;

    result.push({
      ...createWindRow((b.band + 0.5) * CLIMB_BAND_FT, Math.round(from), Math.round(speed * 10) / 10, {
        source: SOURCE_CLIMB
      }),
      coverageDeg: Math.round(b.spreadDeg),
      residualKts: Math.round(w.residualKts * 10) / 10,
      sdKts: Math.round(w.sdKts * 10) / 10
    });
  });

  return result;
}

/**
 * The measured rows, with the forecast filling the heights they do not
 * cover: a forecast row is kept only if no measured band contains it. The
 * climb rarely gives every band (the aircraft has to turn in it), and a
 * turn flown between or above the measured bands should not have its wind
 * extrapolated from the nearest one when a forecast for that height exists.
 */
export function fillFromForecast(measured: readonly WindRow[], forecast: readonly WindRow[] | null): WindRow[] {
  if (!forecast || forecast.length === 0) {
    return [...measured];
  }

  const covered = (altFt: number) =>
    measured.some(m => altFt >= m.altFt - CLIMB_BAND_FT / 2 && altFt < m.altFt + CLIMB_BAND_FT / 2);

  return [...measured, ...forecast.filter(f => !covered(f.altFt))].sort((a, b) => a.altFt - b.altFt);
}
