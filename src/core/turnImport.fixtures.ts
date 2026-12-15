/**
 * Synthetic FlySight tracks for tests: a canopy flown phase by phase at
 * 5 Hz, with wind, then a stop on the ground. Real tracks carry people's
 * locations, so none are committed.
 */
import { GnssRow } from '../types';

const FT = 0.3048;
const KT = 0.514444;
const MPH = 0.44704;
const DT = 0.2;

export interface Phase {
  seconds: number;
  /** Airspeed, knots, and heading rate, deg/s (negative = left). */
  speedKts: number;
  rateDps?: number;
  /** Descent rate, mph. */
  descentMph: number;
}

/**
 * A synthetic jump at 5 Hz: phases flown in turn from `startFt`, then a
 * stop on the ground. `wind` (from-direction, knots) drifts every fix the
 * way it drifts a real canopy, ground velocity included.
 */
export function synthTrack(
  phases: Phase[],
  { startFt = 3000, headingDeg = 0, wind = { from: 0, kts: 0 }, groundMsl = 100 } = {}
): GnssRow[] {
  const rows: GnssRow[] = [];
  const windE = -wind.kts * KT * Math.sin(wind.from * Math.PI / 180);
  const windN = -wind.kts * KT * Math.cos(wind.from * Math.PI / 180);
  let n = 0;
  let e = 0;
  let h = startFt * FT + groundMsl;
  let heading = headingDeg;
  let time = Date.UTC(2026, 2, 11, 22, 0, 0);

  const push = (velN: number, velE: number, velD: number) => rows.push({
    time,
    lat: 28 + n / 111320,
    lon: -82 + e / (111320 * Math.cos(28 * Math.PI / 180)),
    hMSL: h,
    velN,
    velE,
    velD,
    vAcc: 2
  });

  phases.forEach(phase => {
    for (let s = 0; s < phase.seconds; s += DT) {
      const air = phase.speedKts * KT;
      const velN = air * Math.cos(heading * Math.PI / 180) + windN;
      const velE = air * Math.sin(heading * Math.PI / 180) + windE;
      const velD = phase.descentMph * MPH;

      push(velN, velE, velD);
      n += velN * DT;
      e += velE * DT;
      h = Math.max(groundMsl, h - velD * DT);
      heading += (phase.rateDps ?? 0) * DT;
      time += DT * 1000;
    }
  });

  // Ten seconds stopped on the ground
  for (let s = 0; s < 10; s += DT) {
    push(0, 0, 0);
    time += DT * 1000;
  }

  return rows;
}

export const straight = (seconds: number): Phase => ({ seconds, speedKts: 40, descentMph: 12 });
/** A diving turn: the dive builds a second before the rotation does. */
export const divingTurn = (rotationDeg: number): Phase[] => {
  const seconds = Math.abs(rotationDeg) / 60;

  return [
    { seconds: 1, speedKts: 45, descentMph: 30 },
    { seconds, speedKts: 60, rateDps: Math.sign(rotationDeg) * 60, descentMph: 60 },
    { seconds: 3, speedKts: 60, descentMph: 30 }
  ];
};

/** A 270 left onto final, starting about 800 ft up, landing. */
export const landing270 = (opts = {}) => synthTrack(
  [straight(20), ...divingTurn(-270), { seconds: 4, speedKts: 55, descentMph: 6 }],
  { startFt: 1300, ...opts }
);


/** The rows as a FlySight 2 file. */
export function toFlySight2(rows: readonly GnssRow[]): string {
  const lines = [
    '$FLYS,1',
    '$COL,GNSS,time,lat,lon,hMSL,velN,velE,velD,hAcc,vAcc,sAcc,numSV',
    '$UNIT,GNSS,,deg,deg,m,m/s,m/s,m/s,m,m,m/s,',
    '$DATA',
    ...rows.map(r => ['$GNSS', new Date(r.time).toISOString(), r.lat.toFixed(7), r.lon.toFixed(7),
      r.hMSL.toFixed(3), r.velN?.toFixed(2), r.velE?.toFixed(2), r.velD?.toFixed(2), '1.0', '2.0', '0.3', '20'].join(','))
  ];

  return lines.join('\n');
}
