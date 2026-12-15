/**
 * Google Maps implementations of the adapter's primitive components
 * (polyline, circle, DOM overlay, drag handle).
 */
import { CircleF, MarkerF, OverlayView, PolylineF } from '@react-google-maps/api';
import React, { useCallback, useMemo, useRef } from 'react';

import {
  MapCircleProps,
  MapDragHandleProps,
  MapOverlayProps,
  MapPolylineProps,
  useHandleDrag
} from '../MapAdapter';

import { DOTTED_LINE_ICONS } from './mapConfig';

/**
 * The same reference for as long as the value has not changed.
 *
 * `@react-google-maps/api` pushes a prop into the map object whenever its
 * REFERENCE changes (`setOptions`, `setPath`, `setCenter`, and listeners
 * are re-bound for a new handler), and our callers build fresh objects on
 * every render. A path is a few hundred points and a map holds hundreds of
 * these, so re-pushing all of them for one changed setting is what made
 * every edit sluggish. Comparison is by value, which is cheap next to a
 * round trip through the Maps API.
 */
function useStable<T>(value: T, equal: (a: T, b: T) => boolean): T {
  const ref = useRef(value);

  if (!equal(ref.current, value)) {
    ref.current = value;
  }

  return ref.current;
}

const samePoint = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
  a.lat === b.lat && a.lng === b.lng;

const samePath = (a: { lat: number; lng: number }[], b: { lat: number; lng: number }[]) =>
  a.length === b.length && a.every((p, i) => samePoint(p, b[i]));

/** A handler whose identity never changes but which always calls the latest one. */
function useLatest<A extends unknown[]>(handler: ((...args: A) => void) | undefined) {
  const ref = useRef(handler);

  ref.current = handler;
  const stable = useCallback((...args: A) => ref.current?.(...args), []);

  return handler ? stable : undefined;
}

export function MapPolyline({
  path,
  color,
  opacity = 1,
  weight = 2,
  zIndex,
  clickable = false,
  dotted = false
}: MapPolylineProps) {
  const options = useMemo<google.maps.PolylineOptions>(() => (dotted
    ? {
      strokeColor: color,
      strokeOpacity: 0,
      strokeWeight: weight,
      zIndex,
      clickable,
      icons: DOTTED_LINE_ICONS
    }
    : {
      strokeColor: color,
      strokeOpacity: opacity,
      strokeWeight: weight,
      zIndex,
      clickable
    }), [dotted, color, opacity, weight, zIndex, clickable]);
  const stablePath = useStable(path, samePath);

  return <PolylineF path={stablePath} options={options} />;
}

export function MapCircle({
  center,
  radius,
  fillColor,
  fillOpacity,
  strokeColor,
  strokeOpacity,
  strokeWeight,
  zIndex,
  clickable = false,
  onClick,
  onMouseOver,
  onMouseOut
}: MapCircleProps) {
  const options = useMemo<google.maps.CircleOptions>(() => ({
    radius,
    fillColor,
    fillOpacity,
    strokeColor,
    strokeOpacity,
    strokeWeight,
    zIndex,
    clickable
  }), [radius, fillColor, fillOpacity, strokeColor, strokeOpacity, strokeWeight, zIndex, clickable]);
  const stableCenter = useStable(center, samePoint);

  return (
    <CircleF
      center={stableCenter}
      options={options}
      onClick={useLatest(onClick)}
      onMouseOver={useLatest(onMouseOver)}
      onMouseOut={useLatest(onMouseOut)}
    />
  );
}

export function MapOverlay({ position, children }: MapOverlayProps) {
  // overlayLayer sits below markerLayer/overlayLayer-optimized marker icons
  // in the fixed Google Maps pane stack, so tooltips and labels never cover
  // a draggable handle no matter their relative zIndex (panes ignore it —
  // overlayMouseTarget, used previously, sits ABOVE every marker pane).
  return (
    <OverlayView position={position} mapPaneName={OverlayView.OVERLAY_LAYER}>
      {children}
    </OverlayView>
  );
}

export function MapDragHandle({
  position,
  color,
  scale,
  cursor,
  zIndex,
  onDrag,
  onDragEnd,
  onClick,
  onMouseOver,
  onMouseOut,
  pinned
}: MapDragHandleProps) {
  const icon: google.maps.Symbol = {
    path: google.maps.SymbolPath.CIRCLE,
    scale,
    fillColor: color,
    fillOpacity: 0.85,
    strokeColor: '#fff',
    strokeWeight: 2
  };

  const markerRef = React.useRef<google.maps.Marker | null>(null);
  const freeze = React.useRef<google.maps.MapsEventListener | null>(null);
  const dragging = React.useRef(false);
  const handleDrag = useHandleDrag();

  // Google auto-pans the map when a dragged marker nears the viewport edge,
  // with no option to turn it off. Freeze the map centre for the duration of
  // a handle drag: snap it back on any change (guarded against the
  // synchronous re-entry that setCenter would otherwise cause).
  const startFreeze = () => {
    const map = markerRef.current?.getMap() as google.maps.Map | null | undefined;
    const locked = map?.getCenter();
    if (!map || !locked) {
      return;
    }
    freeze.current = map.addListener('center_changed', () => {
      const c = map.getCenter();
      if (c && !c.equals(locked)) {
        map.setCenter(locked);
      }
    });
  };
  const endFreeze = () => {
    freeze.current?.remove();
    freeze.current = null;
  };

  React.useEffect(() => endFreeze, []);

  // Keep the marker a controlled component: after a native drag the marker
  // is left wherever the pointer released it, so re-assert the prop position
  // once the drag is over (rotation handles move the handle to a derived
  // spot, not the raw drop point). Skipped mid-drag so it doesn't fight the
  // live drag.
  React.useEffect(() => {
    if (!dragging.current) {
      markerRef.current?.setPosition(position);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position.lat, position.lng]);

  return (
    <MarkerF
      position={position}
      draggable
      cursor={cursor}
      zIndex={zIndex}
      icon={icon}
      // Optimized (the default) markers are baked into a single shared
      // canvas in the overlayLayer pane, in DOM/paint order with our own
      // OverlayView content (tooltips, altitude labels) in that same pane —
      // so a tooltip mounted after the marker paints over it regardless of
      // zIndex. Un-optimizing puts the handle in its own DOM node in the
      // markerLayer pane, which sits above overlayLayer unconditionally.
      options={{ optimized: false }}
      onLoad={m => {
        markerRef.current = m;
      }}
      onClick={onClick}
      onMouseOver={onMouseOver}
      onMouseOut={onMouseOut}
      onDragStart={() => {
        dragging.current = true;
        handleDrag.start();
        startFreeze();
      }}
      onDrag={onDrag || pinned ? (e => {
        if (onDrag && e.latLng) {
          onDrag({ lat: e.latLng.lat(), lng: e.latLng.lng() });
        }
        // Pinned handles never chase the pointer: snap back to the line.
        if (pinned) {
          markerRef.current?.setPosition(position);
        }
      }) : undefined}
      onDragEnd={e => {
        dragging.current = false;
        handleDrag.end();
        endFreeze();
        if (e.latLng) {
          onDragEnd({ lat: e.latLng.lat(), lng: e.latLng.lng() });
        }
        // Re-assert the controlled position (the derived spot may differ
        // from where the pointer released).
        markerRef.current?.setPosition(position);
      }}
    />
  );
}
