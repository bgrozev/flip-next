import { Box } from '@mui/material';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { useAppState } from '../../hooks';
import { MapContainer, MapOverlay, MapPolyline, useMapZoom } from '../../map';
import { GnssRow, LatLng } from '../../types';

import { SERIES_COLORS } from './TurnTrimChart';

/**
 * The whole canopy flight on the map, with the chosen stretch drawn over it.
 * Sits beside the turn list and the trim chart, because both answer the same
 * question — which part of this flight — and the map is where a pilot
 * recognises it: "the one over the pond".
 *
 * The camera frames `frame` (sample indices): the whole flight when that is
 * what is being looked at, the turn when a turn is picked. Hovering the chart
 * puts a dot at the matching fix. Chevrons along both lines show which way
 * the canopy was going, at a fixed screen spacing whatever the zoom.
 */

interface TrackFlightMapProps {
  rows: readonly GnssRow[];
  start: number;
  end: number;
  /** What the camera frames, as indices into `rows`. */
  frame: [number, number];
  hoverIndex: number | null;
  height?: number;
}

const TILE = 256;
const MAX_ZOOM = 19;

/** Web-Mercator zoom that fits the box into `width` x `height` pixels. */
export function fitZoom(points: LatLng[], width: number, height: number, paddingPx = 30): number {
  const lats = points.map(p => p.lat);
  const lngs = points.map(p => p.lng);
  const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const dLng = Math.max(...lngs) - Math.min(...lngs);
  const dY = Math.abs(merc(Math.max(...lats)) - merc(Math.min(...lats)));
  const w = Math.max(1, width - 2 * paddingPx);
  const h = Math.max(1, height - 2 * paddingPx);
  const zLng = dLng > 0 ? Math.log2((w * 360) / (TILE * dLng)) : MAX_ZOOM;
  const zLat = dY > 0 ? Math.log2((h * 2 * Math.PI) / (TILE * dY)) : MAX_ZOOM;

  return Math.max(1, Math.min(MAX_ZOOM, Math.floor(Math.min(zLng, zLat))));
}

/** Chevrons this far apart on screen, px. */
const CHEVRON_SPACING_PX = 55;
const EARTH_M_PER_PX_Z0 = 156543.03;

export interface Chevron {
  position: LatLng;
  /** Direction of travel, degrees clockwise from north. */
  bearingDeg: number;
}

/**
 * Points every `spacingM` metres along a path, each with the direction of
 * travel there. Flat-earth over each step, which is plenty at canopy scale.
 * The first is half a spacing in, so none sits on the start dot.
 */
export function chevronsAlong(path: readonly LatLng[], spacingM: number): Chevron[] {
  const result: Chevron[] = [];
  let next = spacingM / 2;
  let travelled = 0;

  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const mPerDegLat = 111320;
    const mPerDegLng = 111320 * Math.cos((a.lat * Math.PI) / 180);
    const north = (b.lat - a.lat) * mPerDegLat;
    const east = (b.lng - a.lng) * mPerDegLng;
    const step = Math.hypot(north, east);

    if (step === 0) {
      continue;
    }

    while (travelled + step >= next) {
      const f = (next - travelled) / step;

      result.push({
        position: { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f },
        bearingDeg: (Math.atan2(east, north) * 180) / Math.PI
      });
      next += spacingM;
    }
    travelled += step;
  }

  return result;
}

/** A "›" pointing along the bearing, centred on its anchor. */
function ChevronMark({ bearingDeg, color, size }: { bearingDeg: number; color: string; size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="-6 -6 12 12"
      style={{
        display: 'block',
        transform: `translate(-50%, -50%) rotate(${bearingDeg}deg)`,
        pointerEvents: 'none',
        overflow: 'visible'
      }}
    >
      <path d="M-4 2 L0 -3 L4 2" fill="none" stroke="#000" strokeOpacity={0.6} strokeWidth={4}
        strokeLinecap="round" strokeLinejoin="round" />
      <path d="M-4 2 L0 -3 L4 2" fill="none" stroke={color} strokeWidth={2}
        strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Chevrons along a line, spaced for the map's current zoom. */
function DirectionChevrons({ path, color, size }: { path: LatLng[]; color: string; size: number }) {
  const zoom = useMapZoom();
  const lat = path[0]?.lat ?? 0;
  const mPerPx = (EARTH_M_PER_PX_Z0 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
  const chevrons = useMemo(
    () => chevronsAlong(path, CHEVRON_SPACING_PX * mPerPx),
    [path, mPerPx]
  );

  return (
    <>
      {chevrons.map((c, i) => (
        <MapOverlay key={i} position={c.position}>
          <ChevronMark bearingDeg={c.bearingDeg} color={color} size={size} />
        </MapOverlay>
      ))}
    </>
  );
}

const dot = (color: string, size: number) => (
  <Box sx={{
    width: size,
    height: size,
    borderRadius: '50%',
    bgcolor: color,
    border: '2px solid #fff',
    transform: 'translate(-50%, -50%)',
    pointerEvents: 'none'
  }} />
);

export default function TrackFlightMap({ rows, start, end, frame, hoverIndex, height = 320 }: TrackFlightMapProps) {
  const { settings } = useAppState();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(340);

  useEffect(() => {
    const el = ref.current;

    if (!el || typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) {
        setWidth(entry.contentRect.width);
      }
    });

    observer.observe(el);

    return () => observer.disconnect();
  }, []);

  const at = (row: GnssRow): LatLng => ({ lat: row.lat, lng: row.lon });
  const whole = useMemo(() => rows.map(at), [rows]);
  const turn = useMemo(() => whole.slice(start, end + 1), [whole, start, end]);
  const before = useMemo(() => whole.slice(0, start + 1), [whole, start]);
  const after = useMemo(() => whole.slice(end), [whole, end]);
  const camera = useMemo(() => {
    const framed = whole.slice(frame[0], frame[1] + 1);
    const lats = framed.map(p => p.lat);
    const lngs = framed.map(p => p.lng);

    return {
      center: {
        lat: (Math.min(...lats) + Math.max(...lats)) / 2,
        lng: (Math.min(...lngs) + Math.max(...lngs)) / 2
      },
      zoom: fitZoom(framed, width, height)
    };
  }, [whole, frame, width, height]);

  if (rows.length < 2) {
    return null;
  }

  return (
    <Box ref={ref} sx={{ position: 'relative', height, borderRadius: 1, overflow: 'hidden' }}>
      <MapContainer
        center={camera.center}
        initialZoom={camera.zoom}
        provider={settings.mapProvider}
        showLabels={settings.showMapLabels}
      >
        <MapPolyline path={whole} color="#ffffff" opacity={0.55} weight={2} zIndex={1} />
        <MapPolyline path={turn} color={SERIES_COLORS.turn} weight={4} zIndex={2} />
        <DirectionChevrons path={before} color="#ffffff" size={12} />
        <DirectionChevrons path={after} color="#ffffff" size={12} />
        <DirectionChevrons path={turn} color={SERIES_COLORS.turn} size={15} />
        <MapOverlay position={turn[0]}>{dot('#ff5a4a', 12)}</MapOverlay>
        <MapOverlay position={turn[turn.length - 1]}>{dot('#2b6fff', 14)}</MapOverlay>
        {hoverIndex !== null && rows[hoverIndex] && (
          <MapOverlay position={at(rows[hoverIndex])}>{dot('#ffc94a', 10)}</MapOverlay>
        )}
      </MapContainer>
    </Box>
  );
}
