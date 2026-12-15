import * as turf from '@turf/turf';
import { describe, expect, it } from 'vitest';

import { describeManoeuvrePath } from './manoeuvre';
import {
  airTurnDeg,
  canopyStartIndex,
  extractTurn,
  findTurnCandidates,
  prepareImport,
  removeWind,
  touchdownRowIndex,
  trackKinematics,
  turnName
} from './turnImport';
import { addWind } from './geometry';
import { WindProfile, createWindRow } from './wind';
import { FlightPath, FlightPoint, GnssRow } from '../types';
import { divingTurn, landing270, straight, synthTrack } from './turnImport.fixtures';

describe('trackKinematics', () => {
  it('accumulates rotation through a 270 left', () => {
    const samples = trackKinematics(landing270());
    const last = samples[samples.length - 1];

    // Rows after touchdown are stopped and carry no heading
    // (the synthetic turn overshoots by a step or two)
    expect(Math.abs(last.turnDeg + 270)).toBeLessThan(10);
  });

  it('measures altitude above touchdown, not above the last fix', () => {
    const rows = landing270();
    const landedAt = touchdownRowIndex(rows);

    // Then drives off, downhill
    for (let i = 0; i < 300; i++) {
      const prev = rows[rows.length - 1];

      rows.push({ ...prev, time: prev.time + 200, lat: prev.lat + 0.0001, hMSL: prev.hMSL - 0.5, velN: 11, velE: 0, velD: 2.5 });
    }

    expect(touchdownRowIndex(rows)).toBe(landedAt);
    expect(trackKinematics(rows)[landedAt].altFt).toBeCloseTo(0, 5);
  });

  it('finds where the canopy opened', () => {
    const rows = synthTrack([
      { seconds: 30, speedKts: 0, descentMph: 120 },
      straight(30)
    ], { startFt: 6000 });
    const samples = trackKinematics(rows);

    expect(samples[canopyStartIndex(samples)].t).toBeCloseTo(30, 0);
  });
});

/**
 * Rows for a left turn at 100°/s and 40 kt, except for the fixes listed in
 * `slow`, which crawl at 4 kt with these (meaningless) headings — the bottom
 * of a steep diving turn, where the ground track says nothing.
 */
function turnWithSlowBottom(slow: Record<number, number>): GnssRow[] {
  const rows: GnssRow[] = [];

  for (let i = 0; i < 40; i++) {
    const heading = slow[i] ?? 360 - 20 * i;
    const kts = i in slow ? 4 : 40;
    const rad = (heading * Math.PI) / 180;

    rows.push({
      time: i * 200,
      lat: 28,
      lon: -82,
      hMSL: 500 - i,
      velN: kts * 0.514444 * Math.cos(rad),
      velE: kts * 0.514444 * Math.sin(rad),
      velD: 20
    });
  }

  return rows;
}

describe('turn accumulation through a slow bottom', () => {
  it('carries a turn across fixes too slow to have a heading, the way it was going', () => {
    // True heading at fix 20 is 360 - 400 = -40 (320). Fixes 16-19 are noise
    // whose smallest steps happen to wind the wrong way
    const rows = turnWithSlowBottom({ 16: 60, 17: 200, 18: 10, 19: 150 });
    const samples = trackKinematics(rows);

    expect(samples[24].turnDeg - samples[10].turnDeg).toBeCloseTo(-280, 0);
  });

  it('does not count a reversal through zero speed as rotation', () => {
    // Turns left 340° and stops turning, slows through zero going 180°, then
    // comes out the other way: still 340° of rotation, not 160 or 520
    const rows: GnssRow[] = [];
    const push = (heading: number, kts: number) => {
      const rad = (heading * Math.PI) / 180;
      const i = rows.length;

      rows.push({
        time: i * 200, lat: 28, lon: -82, hMSL: 500 - i,
        velN: kts * 0.514444 * Math.cos(rad), velE: kts * 0.514444 * Math.sin(rad), velD: 20
      });
    };

    for (let i = 0; i <= 17; i++) push(360 - 20 * i, 40); // 360 -> 20, i.e. -340
    for (let i = 0; i < 5; i++) push(20, 40 - 8 * i);     // straight, slowing
    push(120, 3);                                          // through zero
    for (let i = 1; i <= 5; i++) push(200, 8 * i);         // out the other way

    const samples = trackKinematics(rows);

    expect(samples[samples.length - 1].turnDeg).toBeCloseTo(-340, 0);
  });

  it('measures the rotation in the air, with the wind taken off each fix', () => {
    // The same turn flown in a wind: its ground track is distorted, its
    // air track is not
    const wind: WindProfile = {
      winds: [createWindRow(0, 90, 15), createWindRow(2000, 90, 15)],
      groundSource: 'manual',
      aloftSource: 'manual'
    };
    const calm = turnWithSlowBottom({});
    const windy = calm.map(r => ({ ...r, velE: r.velE! - 15 * 0.514444 }));

    const ground = trackKinematics(windy);
    const groundTurn = ground[30].turnDeg - ground[0].turnDeg;

    // Over the ground the ends crab, so the rotation reads differently...
    expect(Math.abs(groundTurn + 600)).toBeGreaterThan(5);
    // ...in the air it is the turn that was flown
    expect(airTurnDeg(windy, 0, 30, wind, 500, groundTurn)).toBeCloseTo(-600, 0);
  });
});

describe('findTurnCandidates', () => {
  it('finds the landing turn', () => {
    const samples = trackKinematics(landing270());
    const candidates = findTurnCandidates(samples);

    expect(candidates).toHaveLength(1);
    expect(turnName(candidates[0].rotationDeg)).toBe('270 L');
    expect(candidates[0].landing).toBe(true);
  });

  it('starts the turn at the dive, before the heading changes', () => {
    const samples = trackKinematics(landing270());
    const [turn] = findTurnCandidates(samples);

    // Straight for 20 s, dive for 1 s, then rotation
    expect(samples[turn.startIndex].t).toBeCloseTo(20, 0);
    expect(samples[turn.rotationStartIndex].t).toBeGreaterThan(20.5);
  });

  it('starts the turn at the bump, when there is one', () => {
    // Straight for 20 s, then the descent rate DROPS for 1.5 s (the bump),
    // then the dive and the turn
    const rows = synthTrack([
      straight(20),
      { seconds: 1.5, speedKts: 38, descentMph: 4 },
      ...divingTurn(-270),
      { seconds: 4, speedKts: 55, descentMph: 6 }
    ], { startFt: 1300 });
    const samples = trackKinematics(rows);
    const [turn] = findTurnCandidates(samples);

    expect(turn.bumpIndex).not.toBeNull();
    expect(samples[turn.startIndex].t).toBeCloseTo(20, 0);
    expect(samples[turn.diveIndex].t).toBeCloseTo(21.5, 0);
  });

  it('finds the start of a long bump, well before the heading turns', () => {
    // A 2.5 s bump and a 3 s straight dive: the heading starts to turn 5.5 s
    // after the descent rate started to drop, past where the cues are
    // looked for — the start must still be at the onset of the drop
    const rows = synthTrack([
      straight(20),
      { seconds: 2.5, speedKts: 38, descentMph: 0 },
      { seconds: 3, speedKts: 40, descentMph: 35 },
      ...divingTurn(-270),
      { seconds: 4, speedKts: 55, descentMph: 6 }
    ], { startFt: 1300 });
    const samples = trackKinematics(rows);
    const [turn] = findTurnCandidates(samples);

    expect(samples[turn.rotationStartIndex].t).toBeGreaterThan(25);
    expect(turn.bumpIndex).not.toBeNull();
    expect(samples[turn.startIndex].t).toBeCloseTo(20, 0);
  });

  it('has no bump when the descent rate never drops', () => {
    const samples = trackKinematics(landing270());
    const [turn] = findTurnCandidates(samples);

    expect(turn.bumpIndex).toBeNull();
    expect(turn.startIndex).toBe(turn.diveIndex);
  });

  it('ends the turn when the descent rate is back to level flight', () => {
    const samples = trackKinematics(landing270());
    const [turn] = findTurnCandidates(samples);

    // Rotation stops at 25.5 s, the 30 mph recovery lasts 3 s
    expect(samples[turn.endIndex].t).toBeCloseTo(28.5, 0);
  });

  it('does not end the turn while the descent rate is still falling fast', () => {
    // Straight flight at 27 mph descent, a dive, then a plane-out that eases
    // from 30 mph down to 2 over 2.4 s: passing 27 on the way is not level
    // flight, the bottom of the plane-out is
    const recovery = [30, 24, 20, 16, 13, 10, 8, 6, 4.5, 3.5, 2.5, 2, 2]
      .map(descentMph => ({ seconds: 0.2, speedKts: 55, descentMph }));
    const rows = synthTrack([
      { seconds: 20, speedKts: 45, descentMph: 27 },
      { seconds: 1, speedKts: 45, descentMph: 30 },
      { seconds: 4.5, speedKts: 60, rateDps: -60, descentMph: 60 },
      ...recovery,
      { seconds: 4, speedKts: 50, descentMph: 2 }
    ], { startFt: 1500 });
    const samples = trackKinematics(rows);
    const [turn] = findTurnCandidates(samples);

    expect(samples[turn.endIndex].vSpeedMph).toBeLessThan(5);
  });

  it('finds a practice turn up high, and the landing turn, separately', () => {
    const rows = synthTrack([
      straight(15),
      ...divingTurn(450),
      straight(60),
      ...divingTurn(-270),
      { seconds: 4, speedKts: 55, descentMph: 6 }
    ], { startFt: 2800 });
    const candidates = findTurnCandidates(trackKinematics(rows));

    expect(candidates.map(c => turnName(c.rotationDeg))).toEqual(['450 R', '270 L']);
    expect(candidates.map(c => c.landing)).toEqual([false, true]);
  });

  it('ignores gentle course corrections', () => {
    const rows = synthTrack([
      straight(10),
      { seconds: 6, speedKts: 40, rateDps: 10, descentMph: 12 },
      straight(30)
    ], { startFt: 600 });

    expect(findTurnCandidates(trackKinematics(rows))).toEqual([]);
  });
});

describe('extractTurn', () => {
  const offsetFromEnd = (path: FlightPath, i: number) => {
    const d = turf.distance(path[0], path[i], { units: 'feet' });
    const b = turf.bearing(path[0], path[i]) * Math.PI / 180;

    return { x: d * Math.sin(b), y: d * Math.cos(b) };
  };

  it('is landing first, ends at 0 ft and marks the start', () => {
    const rows = landing270();
    const [turn] = findTurnCandidates(trackKinematics(rows));
    const path = extractTurn(rows, turn.startIndex, turn.endIndex, { wind: null });

    expect(path[0].properties.alt).toBe(0);
    expect(path[path.length - 1].properties.alt).toBeGreaterThan(300);
    expect(path[path.length - 1].properties.pom).toBe(1);
    expect(path[0].properties.time).toBeGreaterThan(path[1].properties.time);
  });

  it('re-bases a high turn so its end counts as the ground', () => {
    const rows = synthTrack([straight(15), ...divingTurn(450), straight(60)], { startFt: 4000 });
    const [turn] = findTurnCandidates(trackKinematics(rows));
    const path = extractTurn(rows, turn.startIndex, turn.endIndex, { wind: null });

    expect(path[0].properties.alt).toBe(0);
    expect(path[path.length - 1].properties.alt).toBeLessThan(1000);
  });

  it('takes the wind out: the same turn flown in wind and in still air', () => {
    const wind: WindProfile = {
      winds: [createWindRow(0, 240, 12), createWindRow(3000, 240, 12)],
      groundSource: 'manual',
      aloftSource: 'manual'
    };
    const calm = landing270();
    const windy = landing270({ wind: { from: 240, kts: 12 } });
    const [a] = findTurnCandidates(trackKinematics(calm));
    const still = extractTurn(calm, a.startIndex, a.endIndex, { wind: null });
    const corrected = extractTurn(windy, a.startIndex, a.endIndex, { wind });
    const asFlown = extractTurn(windy, a.startIndex, a.endIndex, { wind: null });
    const last = still.length - 1;
    const want = offsetFromEnd(still, last);
    const got = offsetFromEnd(corrected, last);
    const raw = offsetFromEnd(asFlown, last);

    // ~9 s at 12 kt is ~180 ft of drift; corrected lands within a few feet
    expect(Math.hypot(raw.x - want.x, raw.y - want.y)).toBeGreaterThan(100);
    expect(Math.hypot(got.x - want.x, got.y - want.y)).toBeLessThan(5);
  });

  it('mirrors a left turn into a right one', () => {
    const rows = landing270();
    const [turn] = findTurnCandidates(trackKinematics(rows));
    const left = describeManoeuvrePath(extractTurn(rows, turn.startIndex, turn.endIndex, { wind: null }));
    const right = describeManoeuvrePath(
      extractTurn(rows, turn.startIndex, turn.endIndex, { wind: null, mirror: true })
    );

    expect(Math.sign(left!.rotationDeg)).toBe(-Math.sign(right!.rotationDeg));
    expect(Math.abs(right!.rotationDeg)).toBeCloseTo(Math.abs(left!.rotationDeg), 0);
  });
});

describe('removeWind', () => {
  it('undoes addWind', () => {
    const wind: WindProfile = {
      winds: [createWindRow(0, 90, 8), createWindRow(1000, 120, 15)],
      groundSource: 'manual',
      aloftSource: 'manual'
    };
    const path: FlightPath = [0, 1, 2, 3, 4].map(i => turf.point([-82 + i * 0.001, 28], {
      time: 10000 - i * 1000,
      alt: i * 200,
      pom: 0
    }) as FlightPoint);
    const back = removeWind(addWind(path, wind, true), wind);

    back.forEach((point, i) => {
      expect(turf.distance(point, path[i], { units: 'feet' })).toBeLessThan(0.5);
    });
  });
});

describe('prepareImport', () => {
  it('keeps canopy flight and a margin, and finds the turn in it', () => {
    const rows = synthTrack([
      { seconds: 40, speedKts: 0, descentMph: 120 },
      straight(20),
      ...divingTurn(-270),
      { seconds: 4, speedKts: 55, descentMph: 6 }
    ], { startFt: 5000 });
    // Then a minute on the ground
    for (let i = 0; i < 300; i++) {
      rows.push({ ...rows[rows.length - 1], time: rows[rows.length - 1].time + 200 });
    }

    const prepared = prepareImport(rows);

    expect(prepared.rows.length).toBeLessThan(rows.length / 2);
    expect((prepared.rows[0].time - rows[0].time) / 1000).toBeCloseTo(35, 0);
    expect(prepared.rows[0]).not.toHaveProperty('vAcc');
    expect(prepared.candidates.map(c => turnName(c.rotationDeg))).toEqual(['270 L']);
    expect(prepared.landing.groundMsl).toBe(100);
  });
});
