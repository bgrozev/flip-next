import { describe, expect, it } from 'vitest';

import { GnssRow } from '../types';
import { fillFromForecast, windFromClimb } from './climbWind';
import { createWindRow } from './wind';

const KT = 0.514444;

/**
 * A climb at `airspeedKts`, turning `rateDps`, in a wind from `from` at
 * `windKts`, climbing 1000 fpm from the ground (100 m MSL).
 */
function climb(
  seconds: number,
  {
    airspeedKts = 90,
    rateDps = 3,
    from = 270,
    windKts = 15,
    /** Instead of circling: weave this far either side of 40°, once a minute. */
    weaveDeg = 0,
    /** True airspeed rising with height, per 1000 ft, as at constant IAS. */
    tasPerKft = 0,
    /** Airspeed wander, knots, from a fixed pseudo-random sequence. */
    noiseKts = 0
  } = {}
): GnssRow[] {
  const rows: GnssRow[] = [];
  const windE = -windKts * Math.sin(from * Math.PI / 180);
  const windN = -windKts * Math.cos(from * Math.PI / 180);

  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;

    return seed / 2147483647 - 0.5;
  };

  for (let t = 0; t < seconds; t += 1) {
    const heading = weaveDeg
      ? ((40 + weaveDeg * Math.sin((2 * Math.PI * t) / 60)) * Math.PI) / 180
      : (t * rateDps * Math.PI) / 180;
    const heightKft = (t * 1000) / 60 / 1000;
    const tas = airspeedKts * (1 + tasPerKft * heightKft) + noiseKts * 2 * random();

    rows.push({
      time: t * 1000,
      lat: 28,
      lon: -82,
      hMSL: 100 + (t * 1000) / 60 * 0.3048,
      velN: (tas * Math.cos(heading) + windN) * KT,
      velE: (tas * Math.sin(heading) + windE) * KT,
      velD: -5
    });
  }

  return rows;
}

describe('windFromClimb', () => {
  it('reads the wind off a circling climb, band by band', () => {
    const rows = climb(600, { tasPerKft: 0.015 });
    const winds = windFromClimb(rows, rows.length, 100);

    expect(winds.length).toBeGreaterThanOrEqual(9);
    winds.forEach(row => {
      expect(row.direction).toBeCloseTo(270, 0);
      expect(row.speedKts).toBeCloseTo(15, 0);
    });
    expect(winds[0].altFt).toBe(500);
  });

  it('is not thrown far by an airspeed that does not rise with height', () => {
    const winds = windFromClimb(climb(600), 600, 100);

    expect(winds.length).toBeGreaterThanOrEqual(9);
    winds.forEach(row => {
      expect(Math.abs(row.direction - 270)).toBeLessThan(4);
      expect(Math.abs(row.speedKts - 15)).toBeLessThan(1.5);
    });
  });

  it('reads the wind off gentle weaves, sharing one airspeed between bands', () => {
    // 60° of heading per band is far too little arc for a circle of its own,
    // but with the airspeed known from the whole climb it pins the wind
    const rows = climb(600, { weaveDeg: 30, tasPerKft: 0.015 });
    const winds = windFromClimb(rows, rows.length, 100);

    expect(winds.length).toBeGreaterThanOrEqual(8);
    winds.forEach(row => {
      expect(Math.abs(row.direction - 270)).toBeLessThan(3);
      expect(Math.abs(row.speedKts - 15)).toBeLessThan(1);
    });
  });

  it('tolerates a wandering airspeed', () => {
    const rows = climb(600, { weaveDeg: 45, tasPerKft: 0.015, noiseKts: 2 });
    const winds = windFromClimb(rows, rows.length, 100);

    expect(winds.length).toBeGreaterThanOrEqual(5);
    winds.forEach(row => {
      expect(Math.abs(row.direction - 270)).toBeLessThan(15);
      expect(Math.abs(row.speedKts - 15)).toBeLessThan(4);
    });
  });

  it('leaves out what it cannot pin down rather than guess', () => {
    // Barely weaving, airspeed wandering: anything it does report is right
    const rows = climb(600, { weaveDeg: 12, tasPerKft: 0.015, noiseKts: 3 });

    windFromClimb(rows, rows.length, 100).forEach(row => {
      expect(Math.abs(row.speedKts - 15)).toBeLessThan(4);
    });
  });

  it('skips bands where the aircraft flew straight', () => {
    const rows = climb(600, { rateDps: 0 });

    expect(windFromClimb(rows, rows.length, 100)).toEqual([]);
  });

  it('reads nothing after exit', () => {
    const rows = climb(600);

    expect(windFromClimb(rows, 0, 100)).toEqual([]);
  });
});

describe('fillFromForecast', () => {
  const measured = [createWindRow(1500, 90, 10), createWindRow(2500, 95, 11), createWindRow(5500, 100, 12)];
  const forecast = [0, 1000, 1800, 3000, 4000, 5200, 6000, 8000].map(alt => createWindRow(alt, 200, 5));

  it('keeps every measured row and fills the heights they leave out', () => {
    const merged = fillFromForecast(measured, forecast);

    expect(merged.map(r => r.altFt)).toEqual([0, 1500, 2500, 3000, 4000, 5500, 6000, 8000]);
    expect(merged.filter(r => r.direction !== 200)).toHaveLength(3);
  });

  it('is just the measured rows with no forecast', () => {
    expect(fillFromForecast(measured, null)).toEqual(measured);
  });
});
