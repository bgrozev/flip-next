import { describe, expect, it } from 'vitest';

import { chevronsAlong, fitZoom } from './TrackFlightMap';

// ~111 m per 0.001 deg of latitude
const north = [{ lat: 0, lng: 0 }, { lat: 0.001, lng: 0 }];
const east = [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.001 }];

describe('chevronsAlong', () => {
  it('spaces them evenly, starting half a spacing in', () => {
    const marks = chevronsAlong(north, 20);

    expect(marks).toHaveLength(6); // 10, 30, ... 110 m
    expect(marks[0].position.lat * 111320).toBeCloseTo(10, 0);
    expect((marks[1].position.lat - marks[0].position.lat) * 111320).toBeCloseTo(20, 0);
  });

  it('points them the way the path goes', () => {
    expect(chevronsAlong(north, 20)[0].bearingDeg).toBeCloseTo(0);
    expect(chevronsAlong(east, 20)[0].bearingDeg).toBeCloseTo(90);
    expect(chevronsAlong([...north].reverse(), 20)[0].bearingDeg).toBeCloseTo(180);
    expect(chevronsAlong([...east].reverse(), 20)[0].bearingDeg).toBeCloseTo(-90);
  });

  it('carries the spacing across vertices and skips repeated fixes', () => {
    const path = [{ lat: 0, lng: 0 }, { lat: 0.0005, lng: 0 }, { lat: 0.0005, lng: 0 }, { lat: 0.001, lng: 0 }];

    expect(chevronsAlong(path, 20)).toHaveLength(6);
  });

  it('draws none on a path shorter than half a spacing', () => {
    expect(chevronsAlong([{ lat: 0, lng: 0 }, { lat: 0.00001, lng: 0 }], 20)).toEqual([]);
  });
});

describe('fitZoom', () => {
  it('zooms out for a wider box', () => {
    const small = fitZoom([{ lat: 0, lng: 0 }, { lat: 0.001, lng: 0.001 }], 400, 400);
    const big = fitZoom([{ lat: 0, lng: 0 }, { lat: 0.01, lng: 0.01 }], 400, 400);

    expect(big).toBeLessThan(small);
  });
});
