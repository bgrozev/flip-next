import * as turf from '@turf/turf';
import { describe, expect, it } from 'vitest';

import { FlightPath } from '../../types';

import { entryHeading } from './TurnPlanView';

/** Landing-first path from start-first [east ft, north ft] offsets. */
function path(points: [number, number][]): FlightPath {
  const origin = turf.point([0, 0]);

  return points
    .map(([e, n], i) => {
      const moved = turf.destination(origin, Math.hypot(e, n), (Math.atan2(e, n) * 180) / Math.PI, { units: 'feet' });

      return turf.point(moved.geometry.coordinates, { alt: 100 - i, time: i, pom: 0 });
    })
    .reverse() as FlightPath;
}

describe('entryHeading', () => {
  it('is the direction of travel as the turn begins', () => {
    // East for 60 ft, then a turn north
    const p = path([[0, 0], [20, 0], [40, 0], [60, 0], [70, 10], [70, 30], [70, 60]]);

    expect(entryHeading(p)).toBeCloseTo(90, 0);
  });

  it('is not swung by one noisy fix at the start', () => {
    const p = path([[0, 0], [5, 4], [20, 0], [40, 0], [60, 0], [60, 40]]);

    expect(Math.abs(entryHeading(p) - 90)).toBeLessThan(3);
  });
});
