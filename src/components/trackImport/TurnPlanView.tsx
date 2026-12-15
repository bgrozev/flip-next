import { Box, Stack, Typography } from '@mui/material';
import * as turf from '@turf/turf';
import React, { useMemo } from 'react';

import { FlightPath } from '../../types';
import { useUnits } from '../../hooks/useUnits';

import { SERIES_COLORS } from './TurnTrimChart';

/**
 * The turn seen from above, ENTRY heading pointing up: the direction the
 * canopy was going as the turn began. Taken off the track as flown, which
 * does not change with the wind source, so switching sources redraws the
 * still-air turn without turning the picture. (It used to put the final
 * heading up, read over the last few fixes — noisy, so the picture swung
 * by tens of degrees between trims.)
 *
 * The ground track as flown is dashed; the turn with the wind taken out is
 * solid, with one arrowhead halfway round for the direction of travel. The
 * gap between their starts is the drift removed.
 */

const SIZE = 300;
const PAD = 22;

interface TurnPlanViewProps {
  /** Landing-first paths sharing their first point. */
  asFlown: FlightPath;
  stillAir: FlightPath | null;
}

/** East/north feet of each point from the first, rotated so `upDeg` is up. */
function project(path: FlightPath, upDeg: number): { x: number; y: number }[] {
  const origin = path[0];
  const rad = (upDeg * Math.PI) / 180;

  return path.map(point => {
    const d = turf.distance(origin, point, { units: 'feet' });
    const b = (turf.bearing(origin, point) * Math.PI) / 180;
    const e = d * Math.sin(b);
    const n = d * Math.cos(b);

    return { x: e * Math.cos(rad) - n * Math.sin(rad), y: e * Math.sin(rad) + n * Math.cos(rad) };
  });
}

/** Over at least this much track, so one noisy fix cannot swing it. */
const ENTRY_SPAN_FT = 40;

/**
 * Heading as the turn begins. Paths are landing-first, so the start is the
 * LAST point and travel runs toward index 0.
 */
export function entryHeading(path: FlightPath): number {
  const start = path[path.length - 1];
  let i = path.length - 2;

  while (i > 0 && turf.distance(start, path[i], { units: 'feet' }) < ENTRY_SPAN_FT) {
    i--;
  }

  return turf.bearing(start, path[Math.max(0, i)]);
}

export default function TurnPlanView({ asFlown, stillAir }: TurnPlanViewProps) {
  const { formatAltitude } = useUnits();

  const drawing = useMemo(() => {
    if (asFlown.length < 2) {
      return null;
    }

    const up = entryHeading(asFlown);
    const flown = project(asFlown, up);
    const still = stillAir ? project(stillAir, up) : null;
    const all = [...flown, ...(still ?? [])];
    const minX = Math.min(...all.map(p => p.x));
    const maxX = Math.max(...all.map(p => p.x));
    const minY = Math.min(...all.map(p => p.y));
    const maxY = Math.max(...all.map(p => p.y));
    const span = Math.max(maxX - minX, maxY - minY, 50);
    const scale = (SIZE - 2 * PAD) / span;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const toSvg = (p: { x: number; y: number }) => ({
      x: SIZE / 2 + (p.x - cx) * scale,
      y: SIZE / 2 - (p.y - cy) * scale
    });
    const d = (points: { x: number; y: number }[]) =>
      points.map((p, i) => {
        const s = toSvg(p);

        return `${i === 0 ? 'M' : 'L'}${s.x.toFixed(1)},${s.y.toFixed(1)}`;
      }).join('');
    // A scale bar of a round length, about a quarter of the picture
    const barFt = [50, 100, 200, 250, 500, 1000, 2000].find(v => v * scale > SIZE / 5) ?? 2000;
    const driftFt = still
      ? Math.hypot(flown[flown.length - 1].x - still[still.length - 1].x, flown[flown.length - 1].y - still[still.length - 1].y)
      : 0;

    // One arrowhead, halfway round the line that is drawn solid
    const line = still ?? flown;
    const mid = Math.floor(line.length / 2);
    const ahead = toSvg(line[Math.max(0, mid - 2)]);
    const behind = toSvg(line[Math.min(line.length - 1, mid + 2)]);
    const at = toSvg(line[mid]);
    const arrow = {
      x: at.x,
      y: at.y,
      deg: (Math.atan2(ahead.y - behind.y, ahead.x - behind.x) * 180) / Math.PI
    };

    return {
      arrow,
      flown: d(flown),
      still: still ? d(still) : null,
      end: toSvg(flown[0]),
      flownStart: toSvg(flown[flown.length - 1]),
      stillStart: still ? toSvg(still[still.length - 1]) : null,
      bar: { px: barFt * scale, label: formatAltitude(barFt) },
      driftFt
    };
  }, [asFlown, stillAir, formatAltitude]);

  if (!drawing) {
    return null;
  }

  const drift = formatAltitude(drawing.driftFt);

  return (
    <Box>
      <Box
        component="svg"
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        role="img"
        aria-label="The turn from above, entry heading pointing up"
        sx={{ width: '100%', maxWidth: SIZE, display: 'block', bgcolor: '#181818', borderRadius: 1 }}
      >
        <path d={drawing.flown} fill="none" stroke="#e0e0e0" strokeOpacity={0.6} strokeWidth={1.5} strokeDasharray="5 4" />
        {drawing.still && (
          <path d={drawing.still} fill="none" stroke={SERIES_COLORS.turn} strokeWidth={2.5} />
        )}
        {drawing.stillStart && (
          <line x1={drawing.flownStart.x} y1={drawing.flownStart.y} x2={drawing.stillStart.x} y2={drawing.stillStart.y}
            stroke={SERIES_COLORS.drift} strokeWidth={1.5} />
        )}
        <path
          d="M-7 -6 L5 0 L-7 6 Z"
          transform={`translate(${drawing.arrow.x} ${drawing.arrow.y}) rotate(${drawing.arrow.deg})`}
          fill={drawing.still ? SERIES_COLORS.turn : '#e0e0e0'}
          stroke="#181818"
          strokeWidth={1}
        />
        <circle cx={drawing.flownStart.x} cy={drawing.flownStart.y} r={4} fill="#e0e0e0" />
        {drawing.stillStart && <circle cx={drawing.stillStart.x} cy={drawing.stillStart.y} r={5} fill="#ff5a4a" stroke="#fff" />}
        <circle cx={drawing.end.x} cy={drawing.end.y} r={6} fill="#2b6fff" stroke="#fff" strokeWidth={2} />
        <line x1={SIZE - PAD - drawing.bar.px} x2={SIZE - PAD} y1={SIZE - 10} y2={SIZE - 10} stroke="#aaa" strokeWidth={2} />
        <text x={SIZE - PAD} y={SIZE - 14} textAnchor="end" fontSize={10} fill="#aaa">
          {Math.round(drawing.bar.label.value)} {drawing.bar.label.label}
        </text>
      </Box>
      <Stack direction="row" spacing={2} sx={{ mt: 0.5, flexWrap: 'wrap' }}>
        <Typography variant="caption" color="text.secondary">- - as flown</Typography>
        {drawing.still && (
          <Typography variant="caption" sx={{ color: SERIES_COLORS.turn }}>— in still air</Typography>
        )}
        {drawing.still && (
          <Typography variant="caption" sx={{ color: SERIES_COLORS.drift }}>
            drift removed {Math.round(drift.value)} {drift.label}
          </Typography>
        )}
      </Stack>
    </Box>
  );
}
