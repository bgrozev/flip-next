import { describe, expect, it } from 'vitest';

import {
  FlySightParseError,
  createFlySightParser,
  parseFlySight,
  trimToJump
} from './flysight';
import { GnssRow } from '../types';

/** A FlySight 2 session: sensor records included, as a real file has them. */
const FLYSIGHT_2 = [
  '$FLYS,1',
  '$VAR,FIRMWARE_VER,v2024.05.25',
  '$COL,GNSS,time,lat,lon,hMSL,velN,velE,velD,hAcc,vAcc,sAcc,numSV',
  '$UNIT,GNSS,,deg,deg,m,m/s,m/s,m/s,m,m,m/s,',
  '$COL,IMU,time,wx,wy,wz,ax,ay,az',
  '$DATA',
  '$IMU,0.000,0.1,0.2,0.3,0.0,0.0,1.0',
  '$GNSS,2026-09-08T14:32:00.000Z,28.20000,-82.15000,1200.0,3.1,-1.2,15.5,1.2,1.8,0.3,11',
  '$IMU,0.005,0.1,0.2,0.3,0.0,0.0,1.0',
  '$GNSS,2026-09-08T14:32:01.000Z,28.20010,-82.15010,1180.0,3.0,-1.1,16.0,1.2,1.8,0.3,11',
  '$BARO,0.010,101325,15.0',
  '$GNSS,2026-09-08T14:32:02.000Z,28.20020,-82.15020,1150.0,2.9,-1.0,17.2,1.2,1.8,0.3,12'
].join('\n');

/** FlySight 1: header, units row, data. */
const FLYSIGHT_1 = [
  'time,lat,lon,hMSL,velN,velE,velD,hAcc,vAcc,sAcc,heading,cAcc,gpsFix,numSV',
  ',(deg),(deg),(m),(m/s),(m/s),(m/s),(m),(m),(m/s),(deg),(deg),,',
  '2026-09-08T14:32:00.00Z,28.2,-82.15,1200.0,3.1,-1.2,15.5,1.2,1.8,0.3,120.0,5.0,3,11',
  '2026-09-08T14:32:00.20Z,28.2001,-82.1501,1197.0,3.0,-1.1,16.0,1.2,1.8,0.3,121.0,5.0,3,11'
].join('\n');

describe('parseFlySight — FlySight 2', () => {
  it('keeps every GNSS column, including the velocities', () => {
    // The whole reason this parser exists: util/csv throws these away, and
    // they are what vertical speed and glide are computed from.
    const { rows, format } = parseFlySight(FLYSIGHT_2);

    expect(format).toBe('flysight2');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      lat: 28.2,
      lon: -82.15,
      hMSL: 1200,
      velN: 3.1,
      velE: -1.2,
      velD: 15.5,
      hAcc: 1.2,
      vAcc: 1.8,
      sAcc: 0.3,
      numSV: 11
    });
    expect(rows[0].time).toBe(Date.parse('2026-09-08T14:32:00.000Z'));
  });

  it('ignores the sensor records a session file is mostly made of', () => {
    expect(parseFlySight(FLYSIGHT_2).rows).toHaveLength(3);
    expect(parseFlySight(FLYSIGHT_2).skipped).toBe(0);
  });

  it('reads the column ORDER from $COL rather than assuming it', () => {
    const reordered = [
      '$FLYS,1',
      '$COL,GNSS,lat,lon,time,hMSL,velD',
      '$DATA',
      '$GNSS,28.2,-82.15,2026-09-08T14:32:00.000Z,1200.0,15.5'
    ].join('\n');

    expect(parseFlySight(reordered).rows[0]).toMatchObject({
      lat: 28.2, lon: -82.15, hMSL: 1200, velD: 15.5
    });
  });

  it('drops a fix with an unusable coordinate instead of defaulting it', () => {
    const damaged = `${FLYSIGHT_2}\n$GNSS,2026-09-08T14:32:03.000Z,notalat,-82.15,1100.0,0,0,0,1,1,1,11`;
    const parsed = parseFlySight(damaged);

    expect(parsed.rows).toHaveLength(3);
    expect(parsed.skipped).toBe(1);
  });

  it('drops a fix with an unreadable time', () => {
    const damaged = `${FLYSIGHT_2}\n$GNSS,not-a-time,28.2,-82.15,1100.0,0,0,0,1,1,1,11`;

    expect(parseFlySight(damaged).rows).toHaveLength(3);
  });
});

describe('parseFlySight — FlySight 1', () => {
  it('reads the plain CSV form', () => {
    const { rows, format } = parseFlySight(FLYSIGHT_1);

    expect(format).toBe('flysight1');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ lat: 28.2, hMSL: 1200, velD: 15.5, numSV: 11 });
  });

  it('does not count the units row as damage', () => {
    expect(parseFlySight(FLYSIGHT_1).skipped).toBe(0);
  });
});

describe('parseFlySight — refusal', () => {
  it('says so when the file is not a FlySight track', () => {
    expect(() => parseFlySight('hello,world\n1,2')).toThrow(FlySightParseError);
    expect(() => parseFlySight('')).toThrow(FlySightParseError);
  });

  it('says so when a recognisable file has no usable fixes', () => {
    const empty = ['$FLYS,1', '$COL,GNSS,time,lat,lon,hMSL', '$DATA'].join('\n');

    expect(() => parseFlySight(empty)).toThrow(FlySightParseError);
  });
});

describe('createFlySightParser — incremental', () => {
  it('carries its column mapping across chunks', () => {
    // The property the chunked import depends on: $COL arrives in one chunk
    // and the rows it describes in another.
    const lines = FLYSIGHT_2.split('\n');
    const parser = createFlySightParser();

    parser.push(lines.slice(0, 5));
    parser.push(lines.slice(5, 9));
    parser.push(lines.slice(9));

    expect(parser.finish().rows).toHaveLength(3);
  });

  it('gives the same answer whatever the chunk boundaries', () => {
    const lines = FLYSIGHT_2.split('\n');
    const whole = parseFlySight(FLYSIGHT_2);

    for (let size = 1; size <= lines.length; size++) {
      const parser = createFlySightParser();

      for (let i = 0; i < lines.length; i += size) {
        parser.push(lines.slice(i, i + size));
      }

      expect(parser.finish().rows).toEqual(whole.rows);
    }
  });

  it('handles a FlySight 1 header split from its data', () => {
    const lines = FLYSIGHT_1.split('\n');
    const parser = createFlySightParser();

    parser.push([lines[0]]);
    parser.push(lines.slice(1));

    expect(parser.finish().rows).toHaveLength(2);
  });
});

describe('trimToJump', () => {
  const at = (hMSL: number, i: number): GnssRow =>
    ({ time: 1000 * i, lat: 28.2, lon: -82.15, hMSL });

  it('drops the climb, keeping everything from the highest fix', () => {
    // A FlySight 2 session starts on the ground, so a raw file is mostly
    // aeroplane — which would swamp the map and skew every statistic.
    const climb = Array.from({ length: 20 }, (_, i) => at(i * 100, i));
    const descent = Array.from({ length: 20 }, (_, i) => at(2000 - i * 100, 20 + i));

    const trimmed = trimToJump([...climb, ...descent]);

    // The highest fix is the first of the descent, which is exit.
    expect(trimmed).toHaveLength(20);
    expect(trimmed[0].hMSL).toBe(2000);
    expect(trimmed[trimmed.length - 1].hMSL).toBe(100);
  });

  it('leaves a track that is already a jump alone', () => {
    const jump = Array.from({ length: 20 }, (_, i) => at(2000 - i * 100, i));

    expect(trimToJump(jump)).toHaveLength(20);
  });

  it('ignores fixes the receiver says it does not believe', () => {
    // A real file opened like this: a logger switched on in the aircraft
    // spends its first second in cold start and reports 3300 m — a kilometre
    // above anywhere the aeroplane went — with vAcc at 1739 m. The maximum
    // landed on that, nothing was trimmed, and the map drew the whole climb.
    const coldStart = [
      { ...at(3300, 0), vAcc: 1739 },
      { ...at(3290, 1), vAcc: 875 },
      { ...at(2800, 2), vAcc: 534 }
    ];
    const climb = Array.from({ length: 20 }, (_, i) => ({ ...at(i * 100, 3 + i), vAcc: 2 }));
    const descent = Array.from({ length: 20 }, (_, i) =>
      ({ ...at(2000 - i * 100, 23 + i), vAcc: 2 }));

    const trimmed = trimToJump([...coldStart, ...climb, ...descent]);

    // Exit is the top of the real climb, not the cold-start altitude.
    expect(trimmed[0].hMSL).toBe(2000);
    expect(trimmed).toHaveLength(20);
  });

  it('falls back to the old rule when no fix carries an accuracy', () => {
    // A FliP export has no vAcc column at all, and must trim as before.
    const climb = Array.from({ length: 20 }, (_, i) => at(i * 100, i));
    const descent = Array.from({ length: 20 }, (_, i) => at(2000 - i * 100, 20 + i));

    expect(trimToJump([...climb, ...descent])[0].hMSL).toBe(2000);
  });

  it('refuses to trim down to nothing', () => {
    // A track whose maximum is near the END is not something this heuristic
    // understands, so it keeps everything rather than returning a stub.
    const odd = [...Array.from({ length: 20 }, (_, i) => at(100, i)), at(9000, 20)];

    expect(trimToJump(odd)).toHaveLength(21);
  });

  it('leaves a very short track alone', () => {
    expect(trimToJump([at(100, 0), at(50, 1)])).toHaveLength(2);
  });
});
