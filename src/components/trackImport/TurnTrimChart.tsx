import { Box, Stack, Typography } from '@mui/material';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { TrackSample, TurnCandidate } from '../../core/turnImport';
import { useUnits } from '../../hooks/useUnits';

/**
 * Altitude, horizontal speed and vertical speed against time, with the turn
 * between two draggable handles.
 *
 * Cues are drawn for the suggested turn, because the handles are only useful
 * if the pilot knows what they are looking for:
 * - **bump** — descent rate dropping before the dive, when there is one.
 * - **dive** — descent rate rising past straight flight.
 * - **heading turns** — where the ground track starts rotating.
 * - **level flight** — descent rate back to what it was before the turn.
 *   The suggested END, and the point that counts as the landing.
 *
 * Interaction: drag a handle to move it; drag anywhere else to pan; the
 * wheel zooms about the pointer; hovering reads the values out.
 *
 * Both speeds are in the DESCENT-RATE unit, so they share one axis and can
 * be compared directly (FlySight Viewer does the same).
 */

const DEFAULT_WIDTH = 760;
const MIN_WIDTH = 280;
const HEIGHT = 250;
const PAD = { left: 44, right: 34, top: 30, bottom: 24 };
const PLOT_H = HEIGHT - PAD.top - PAD.bottom;
/** A press this close to a handle (px) grabs it; elsewhere it pans. */
const HANDLE_GRAB_PX = 14;
/** Fewest fixes the chart can zoom in to. */
const MIN_VIEW_FIXES = 15;
const KTS_TO_MPH = 1.150779;

export const SERIES_COLORS = {
  altitude: '#e0e0e0',
  hSpeed: '#ff6b5e',
  vSpeed: '#00e676',
  /** The chosen stretch: handles, highlight, map line, still-air turn. */
  turn: '#6fd2ff',
  drift: '#ffc94a'
};

interface TurnTrimChartProps {
  samples: readonly TrackSample[];
  startIndex: number;
  endIndex: number;
  /** The suggestion the cues describe; null for a turn picked by hand. */
  suggestion: TurnCandidate | null;
  /** Visible window, sample indices. */
  viewFrom: number;
  viewTo: number;
  onChange: (startIndex: number, endIndex: number) => void;
  onViewChange: (from: number, to: number) => void;
  onHover?: (index: number | null) => void;
}

function niceStep(span: number): number {
  return span > 2000 ? 1000 : span > 400 ? 200 : span > 100 ? 50 : span > 40 ? 20 : 10;
}

function niceMax(value: number): number {
  const step = niceStep(value);

  return Math.max(step, Math.ceil(value / step) * step);
}

/** Below zero only when something is: a climb, or a flare. */
function niceMin(value: number): number {
  if (value >= 0) {
    return 0;
  }

  const step = niceStep(-value);

  return Math.floor(value / step) * step;
}

export default function TurnTrimChart({
  samples,
  startIndex,
  endIndex,
  suggestion,
  viewFrom,
  viewTo,
  onChange,
  onViewChange,
  onHover
}: TurnTrimChartProps) {
  const { formatAltitude, formatDescentRate, altitudeLabel, descentRateLabel } = useUnits();
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<
    | { kind: 'start' | 'end' }
    | { kind: 'pan'; fromX: number; view: [number, number] }
    | null
  >(null);
  const [hover, setHover] = useState<number | null>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const plotW = width - PAD.left - PAD.right;

  useEffect(() => {
    const svg = svgRef.current;

    if (!svg || typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(([entry]) => {
      const shown = Math.round(entry.contentRect.width);

      if (shown > 0) {
        setWidth(Math.max(MIN_WIDTH, shown));
      }
    });

    observer.observe(svg);

    return () => observer.disconnect();
  }, []);

  const view = useMemo(() => samples.slice(viewFrom, viewTo + 1), [samples, viewFrom, viewTo]);
  const t0 = view[0]?.t ?? 0;
  const t1 = view[view.length - 1]?.t ?? 1;

  const hMph = (s: TrackSample) => formatDescentRate(s.hSpeedKts * KTS_TO_MPH).value;
  const vMph = (s: TrackSample) => formatDescentRate(s.vSpeedMph).value;

  const scales = useMemo(() => {
    const alts = view.map(s => formatAltitude(s.altFt).value);
    const altMin = niceMin(Math.min(0, ...alts));
    const altMax = niceMax(Math.max(...alts, 1));
    const speeds = view.flatMap(s => [
      formatDescentRate(s.hSpeedKts * KTS_TO_MPH).value,
      formatDescentRate(s.vSpeedMph).value
    ]);
    const speedMin = niceMin(Math.min(0, ...speeds));
    const speedMax = niceMax(Math.max(...speeds, 1));

    return { altMin, altMax, speedMin, speedMax };
  }, [view, formatAltitude, formatDescentRate]);

  const x = useCallback(
    (t: number) => PAD.left + ((t - t0) / Math.max(1e-6, t1 - t0)) * plotW,
    [t0, t1, plotW]
  );
  const yAlt = (v: number) =>
    PAD.top + PLOT_H - ((v - scales.altMin) / (scales.altMax - scales.altMin)) * PLOT_H;
  const ySpeed = (v: number) =>
    PAD.top + PLOT_H - ((v - scales.speedMin) / (scales.speedMax - scales.speedMin)) * PLOT_H;

  const line = (value: (s: TrackSample) => number, y: (v: number) => number) =>
    view.map((s, i) => `${i === 0 ? 'M' : 'L'}${x(s.t).toFixed(1)},${y(value(s)).toFixed(1)}`).join('');

  /** Pointer x in the chart's own units (it is drawn at its shown width). */
  const chartX = (clientX: number): number => {
    const rect = svgRef.current!.getBoundingClientRect();

    return ((clientX - rect.left) / rect.width) * width;
  };

  const indexAtX = (svgX: number): number => {
    const t = t0 + ((svgX - PAD.left) / plotW) * (t1 - t0);
    let best = viewFrom;

    for (let i = viewFrom; i <= viewTo; i++) {
      if (Math.abs(samples[i].t - t) < Math.abs(samples[best].t - t)) {
        best = i;
      }
    }

    return best;
  };

  const setHoverIndex = (index: number | null) => {
    setHover(index);
    onHover?.(index);
  };

  const moveHandle = (which: 'start' | 'end', i: number) => {
    if (which === 'start') {
      onChange(Math.min(i, endIndex - 1), endIndex);
    } else {
      onChange(startIndex, Math.max(i, startIndex + 1));
    }
  };

  const onPointerDown = (event: React.PointerEvent) => {
    const px = chartX(event.clientX);
    const toStart = Math.abs(px - x(samples[startIndex].t));
    const toEnd = Math.abs(px - x(samples[endIndex].t));

    (event.target as Element).setPointerCapture?.(event.pointerId);

    if (Math.min(toStart, toEnd) <= HANDLE_GRAB_PX) {
      const which = toStart <= toEnd ? 'start' : 'end';

      setDrag({ kind: which });
      moveHandle(which, indexAtX(px));
    } else {
      setDrag({ kind: 'pan', fromX: px, view: [viewFrom, viewTo] });
    }
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const px = chartX(event.clientX);

    if (drag?.kind === 'start' || drag?.kind === 'end') {
      moveHandle(drag.kind, indexAtX(px));
    } else if (drag?.kind === 'pan') {
      const span = drag.view[1] - drag.view[0];
      const fixesPerPx = span / plotW;
      let from = Math.round(drag.view[0] - (px - drag.fromX) * fixesPerPx);

      from = Math.max(0, Math.min(samples.length - 1 - span, from));
      onViewChange(from, from + span);
    }

    setHoverIndex(px >= PAD.left && px <= PAD.left + plotW ? indexAtX(px) : null);
  };

  // The wheel zooms about the pointer. A native listener, because React's
  // wheel handler is passive and cannot stop the dialog from scrolling.
  const zoomRef = useRef<(event: WheelEvent) => void>(() => undefined);

  zoomRef.current = (event: WheelEvent) => {
    event.preventDefault();

    const px = chartX(event.clientX);
    const anchor = indexAtX(px);
    const span = viewTo - viewFrom;
    const factor = Math.exp(event.deltaY * 0.0015);
    const next = Math.round(Math.max(MIN_VIEW_FIXES, Math.min(samples.length - 1, span * factor)));
    const share = (anchor - viewFrom) / Math.max(1, span);
    let from = Math.round(anchor - share * next);

    from = Math.max(0, Math.min(samples.length - 1 - next, from));
    onViewChange(from, from + next);
  };

  useEffect(() => {
    const svg = svgRef.current;

    if (!svg) {
      return;
    }

    const listener = (event: WheelEvent) => zoomRef.current(event);

    svg.addEventListener('wheel', listener, { passive: false });

    return () => svg.removeEventListener('wheel', listener);
  }, []);

  const cues = (suggestion
    ? [
      ...(suggestion.bumpIndex !== null ? [{ index: suggestion.bumpIndex, label: 'bump' }] : []),
      { index: suggestion.diveIndex, label: 'dive' },
      { index: suggestion.rotationStartIndex, label: 'heading turns' },
      { index: suggestion.endIndex, label: 'level flight' }
    ]
    : [])
    .filter(c => c.index >= viewFrom && c.index <= viewTo)
    .sort((a, b) => a.index - b.index)
    // Alternate rows so neighbouring labels do not overprint
    .map((c, i) => ({ ...c, row: i % 2 }));

  const handle = (index: number, label: string) => {
    if (index < viewFrom || index > viewTo) {
      return null;
    }

    const hx = x(samples[index].t);

    return (
      <g key={label} style={{ cursor: 'ew-resize' }}>
        <line x1={hx} x2={hx} y1={PAD.top} y2={PAD.top + PLOT_H} stroke={SERIES_COLORS.turn} strokeWidth={2} />
        <rect x={hx - 7} y={PAD.top + PLOT_H / 2 - 14} width={14} height={28} rx={4}
          fill={SERIES_COLORS.turn} stroke="#000" strokeOpacity={0.4} />
        <text x={hx} y={PAD.top + PLOT_H + 16} textAnchor="middle" fontSize={11} fill={SERIES_COLORS.turn}>
          {label}
        </text>
      </g>
    );
  };

  const altTicks = [scales.altMin, (scales.altMin + scales.altMax) / 2, scales.altMax];
  const speedTicks = [...new Set([scales.speedMin, 0, scales.speedMax / 2, scales.speedMax])];
  const hovered = hover !== null && hover >= viewFrom && hover <= viewTo ? samples[hover] : null;
  const fmt = (v: number) => Math.round(v).toLocaleString();
  const highlightFrom = Math.max(PAD.left, x(samples[startIndex].t));
  const highlightTo = Math.min(PAD.left + plotW, x(samples[endIndex].t));

  return (
    <Box sx={{ position: 'relative' }}>
      <Box
        component="svg"
        ref={svgRef}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label="Altitude and speeds over time, with the turn's start and end"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => setDrag(null)}
        onPointerCancel={() => setDrag(null)}
        onPointerLeave={() => {
          if (!drag) {
            setHoverIndex(null);
          }
        }}
        sx={{
          width: '100%',
          display: 'block',
          touchAction: 'none',
          userSelect: 'none',
          // Dark always: the series colours are chosen against it, as on the map
          bgcolor: '#181818',
          borderRadius: 1,
          cursor: drag?.kind === 'pan' ? 'grabbing' : 'grab'
        }}
      >
        <defs>
          <clipPath id="turn-trim-plot">
            <rect x={PAD.left} y={0} width={plotW} height={HEIGHT} />
          </clipPath>
        </defs>
        {highlightTo > highlightFrom && (
          <rect x={highlightFrom} y={PAD.top} width={highlightTo - highlightFrom} height={PLOT_H}
            fill={SERIES_COLORS.turn} fillOpacity={0.1} />
        )}
        {altTicks.map(v => (
          <g key={`a${v}`}>
            <line x1={PAD.left} x2={PAD.left + plotW} y1={yAlt(v)} y2={yAlt(v)} stroke="#fff" strokeOpacity={0.08} />
            <text x={PAD.left - 6} y={yAlt(v) + 4} textAnchor="end" fontSize={10} fill={SERIES_COLORS.altitude}>
              {fmt(v)}
            </text>
          </g>
        ))}
        {speedTicks.map(v => (
          <g key={`s${v}`}>
            {v === 0 && scales.speedMin < 0 && (
              <line x1={PAD.left} x2={PAD.left + plotW} y1={ySpeed(0)} y2={ySpeed(0)}
                stroke="#fff" strokeOpacity={0.25} strokeDasharray="2 3" />
            )}
            <text x={PAD.left + plotW + 6} y={ySpeed(v) + 4} fontSize={10} fill="#aaa">{fmt(v)}</text>
          </g>
        ))}
        <g clipPath="url(#turn-trim-plot)">
          {cues.map(cue => (
            <g key={cue.label}>
              <line x1={x(samples[cue.index].t)} x2={x(samples[cue.index].t)} y1={cue.row ? 18 : 8}
                y2={PAD.top + PLOT_H} stroke="#fff" strokeOpacity={0.35} strokeDasharray="2 4" />
              <text x={x(samples[cue.index].t)} y={cue.row ? 26 : 16} textAnchor="middle" fontSize={10} fill="#bbb">
                {cue.label}
              </text>
            </g>
          ))}
          <path d={line(s => formatAltitude(s.altFt).value, yAlt)} fill="none" stroke={SERIES_COLORS.altitude} strokeWidth={2} />
          <path d={line(hMph, ySpeed)} fill="none" stroke={SERIES_COLORS.hSpeed} strokeWidth={1.5} />
          <path d={line(vMph, ySpeed)} fill="none" stroke={SERIES_COLORS.vSpeed} strokeWidth={1.5} />
          {handle(startIndex, 'start')}
          {handle(endIndex, 'end')}
          {hovered && (
            <line x1={x(hovered.t)} x2={x(hovered.t)} y1={PAD.top} y2={PAD.top + PLOT_H}
              stroke={SERIES_COLORS.drift} strokeOpacity={0.8} />
          )}
        </g>
      </Box>
      {hovered && (
        <Box
          sx={{
            position: 'absolute',
            top: 4,
            ...(x(hovered.t) > width / 2 ? { left: 8 } : { right: 8 }),
            px: 1,
            py: 0.5,
            bgcolor: 'rgba(0,0,0,0.75)',
            borderRadius: 1,
            pointerEvents: 'none',
            fontSize: 12,
            lineHeight: 1.4,
            color: '#eee'
          }}
        >
          <div>{(hovered.t - samples[startIndex].t).toFixed(1)} s from start</div>
          <div style={{ color: SERIES_COLORS.altitude }}>{fmt(formatAltitude(hovered.altFt).value)} {altitudeLabel}</div>
          <div style={{ color: SERIES_COLORS.hSpeed }}>horizontal {fmt(hMph(hovered))} {descentRateLabel}</div>
          <div style={{ color: SERIES_COLORS.vSpeed }}>vertical {fmt(vMph(hovered))} {descentRateLabel}</div>
        </Box>
      )}
      <Stack direction="row" spacing={2} sx={{ mt: 0.5, flexWrap: 'wrap' }}>
        <Legend color={SERIES_COLORS.altitude} label={`Altitude (${altitudeLabel})`} />
        <Legend color={SERIES_COLORS.hSpeed} label={`Horizontal speed (${descentRateLabel})`} />
        <Legend color={SERIES_COLORS.vSpeed} label={`Vertical speed (${descentRateLabel})`} />
      </Stack>
    </Box>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <Stack direction="row" spacing={0.75} alignItems="center">
      <Box sx={{ width: 14, height: 3, bgcolor: color, borderRadius: 1 }} />
      <Typography variant="caption" color="text.secondary">{label}</Typography>
    </Stack>
  );
}
