// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as turf from '@turf/turf';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppStateProvider } from '../hooks/useAppState';
import { FlightPath, FlightPoint } from '../types';

import ManoeuvreTrackComponent from './ManoeuvreTrackComponent';

const KEY = 'flip.manoeuvre.track.tracks';
const PATH: FlightPath = [0, 1].map(i =>
  turf.point([-82, 28 + i * 0.0001], { time: i * 1000, alt: 100 - i * 50, pom: 0 }) as FlightPoint
);

function renderPanel() {
  render(
    <AppStateProvider>
      <ManoeuvreTrackComponent manoeuvreToSave={PATH} onTrackChange={vi.fn()} />
    </AppStateProvider>
  );
}

/** Browser storage that refuses to grow: every write to the tracks key throws. */
function fillStorage() {
  const original = Storage.prototype.setItem;

  return vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key, value) => {
    if (key === KEY) {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    }
    return original.call(localStorage, key, value);
  });
}

describe('ManoeuvreTrackComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    localStorage.clear();
  });

  it('saves the current manoeuvre to My tracks', () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: /Save current manoeuvre/ }));

    expect(localStorage.getItem(KEY)).toContain('Mine');
    expect(screen.queryByText(/storage for FliP is full/)).toBeNull();
  });

  it('says so when browser storage is full, instead of pretending to save', () => {
    fillStorage();
    renderPanel();
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: /Save current manoeuvre/ }));

    expect(screen.getByText(/storage for FliP is full/)).toBeTruthy();
  });
});
