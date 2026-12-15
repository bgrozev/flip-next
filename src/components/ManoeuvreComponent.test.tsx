// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import * as turf from '@turf/turf';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { describeManoeuvrePath } from '../core/manoeuvre';
import { SCHEMA_VERSION } from '../core/model';
import { AppStateProvider } from '../hooks/useAppState';
import { useStoredTracks } from '../hooks/useStoredTracks';
import { samples } from '../samples';
import { FlightPath, FlightPoint, ManoeuvreConfig, StoredTrack } from '../types';

import ManoeuvreComponent from './ManoeuvreComponent';

const KEY = 'flip.manoeuvre.track.tracks';

/** A 90 left, as a recorded path: three points, landing last. */
const TURN: FlightPath = [[0, 0], [0, 0.0005], [-0.0005, 0.0005]].map(([dx, dy], i) =>
  turf.point([-82 + dx, 28 + dy], { time: i * 1000, alt: 200 - i * 100, pom: 0 }) as FlightPoint
);
const MINE: StoredTrack = { name: '90 L · mine', description: '', track: TURN };

function renderPanel(config: ManoeuvreConfig) {
  const onConfigChange = vi.fn();

  render(
    <AppStateProvider>
      <ManoeuvreComponent manoeuvreConfig={config} onConfigChange={onConfigChange} />
    </AppStateProvider>
  );

  return onConfigChange;
}

const lastConfig = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls[fn.mock.calls.length - 1][0] as ManoeuvreConfig;

function openTurnMenu() {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Turn' }));

  return within(screen.getByRole('listbox'));
}

describe('ManoeuvreComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    localStorage.clear();
  });

  it('offers two ways to describe the turn', () => {
    renderPanel({ type: 'parameters' });

    expect(screen.getByRole('button', { name: 'Parameters' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'GPS track' })).toBeTruthy();
  });

  it('starts a pilot with no turns of their own on the first example', () => {
    const onConfigChange = renderPanel({ type: 'parameters' });

    fireEvent.click(screen.getByRole('button', { name: 'GPS track' }));

    expect(lastConfig(onConfigChange)).toMatchObject({ type: 'samples', sampleIndex: 0 });
  });

  it('lists the pilot\'s own turns and the examples in one menu', () => {
    localStorage.setItem(KEY, JSON.stringify({ schemaVersion: SCHEMA_VERSION, doc: [MINE] }));
    const onConfigChange = renderPanel({ type: 'samples', sampleIndex: 0, sampleLeft: true });
    const menu = openTurnMenu();

    expect(menu.getByText('My turns')).toBeTruthy();
    expect(menu.getByText('Examples')).toBeTruthy();
    expect(menu.getByText(samples[1].name)).toBeTruthy();

    fireEvent.click(menu.getByText('90 L · mine'));

    expect(lastConfig(onConfigChange)).toMatchObject({ type: 'track', trackName: '90 L · mine' });
  });

  it('picks an example from the same menu', () => {
    const onConfigChange = renderPanel({ type: 'samples', sampleIndex: 0, sampleLeft: true });

    fireEvent.click(openTurnMenu().getByText(samples[2].name));

    expect(lastConfig(onConfigChange)).toMatchObject({ type: 'samples', sampleIndex: 2 });
  });

  it('turns a recorded turn the other way with the same left/right switch as a numbered one', () => {
    const onConfigChange = renderPanel({ type: 'track', trackName: MINE.name, trackData: TURN });

    fireEvent.click(screen.getByRole('button', { name: 'Right' }));

    const mirrored = lastConfig(onConfigChange).trackData!;

    expect(describeManoeuvrePath(TURN)!.rotationDeg).toBeLessThan(0);
    expect(describeManoeuvrePath(mirrored)!.rotationDeg).toBeGreaterThan(0);
  });

  it('falls back to an example when the selected turn is deleted', () => {
    localStorage.setItem(KEY, JSON.stringify({ schemaVersion: SCHEMA_VERSION, doc: [MINE] }));
    const onConfigChange = renderPanel({ type: 'track', trackName: MINE.name, trackData: TURN });

    fireEvent.click(openTurnMenu().getByRole('button', { name: `Delete ${MINE.name}` }));

    expect(lastConfig(onConfigChange)).toMatchObject({ type: 'samples', sampleIndex: 0 });
  });

  it('imports a GPS track dropped anywhere on the panel, even from the numbers view', () => {
    renderPanel({ type: 'parameters' });
    const file = new File(['x'], 'TRACK.CSV', { type: 'text/csv' });

    Object.defineProperty(file, 'text', { value: () => new Promise(vi.fn()) });
    fireEvent.drop(screen.getByRole('button', { name: 'Parameters' }), {
      dataTransfer: { files: [file], types: ['Files'] }
    });

    expect(screen.getByText('Import a turn')).toBeTruthy();
  });
});

describe('useStoredTracks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('stores the list', () => {
    const { result } = renderHook(() => useStoredTracks());

    act(() => {
      expect(result.current.store([MINE])).toBe(true);
    });
    expect(localStorage.getItem(KEY)).toContain(MINE.name);
  });

  it('reports a list that browser storage refused, instead of pretending to save it', () => {
    const original = Storage.prototype.setItem;

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key, value) => {
      if (key === KEY) {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      }
      return original.call(localStorage, key, value);
    });
    const { result } = renderHook(() => useStoredTracks());

    act(() => {
      expect(result.current.store([MINE])).toBe(false);
    });
    expect(result.current.tracks).toEqual([]);
  });
});
