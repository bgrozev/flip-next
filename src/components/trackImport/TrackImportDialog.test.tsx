// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { divingTurn, straight, synthTrack, toFlySight2 } from '../../core/turnImport.fixtures';
import { createWindRow } from '../../core/wind';
import { AppStateProvider } from '../../hooks/useAppState';
import { GnssRow, StoredTrack, TrackImportSource } from '../../types';

import TrackImportDialog, { TrackImportInput } from './TrackImportDialog';

const fetchOpenMeteoAt = vi.fn();

vi.mock('../../data/wind/openmeteo', async importOriginal => ({
  ...await importOriginal<typeof import('../../data/wind/openmeteo')>(),
  fetchOpenMeteoAt: (...args: unknown[]) => fetchOpenMeteoAt(...args)
}));

/** A practice 450 right up high, then a 270 left to land. */
const ROWS = synthTrack([
  straight(15),
  ...divingTurn(450),
  straight(60),
  ...divingTurn(-270),
  { seconds: 4, speedKts: 55, descentMph: 6 }
], { startFt: 2800, wind: { from: 240, kts: 10 } });

/**
 * The same jump with the ride up recorded first: a circling climb at 90 kt
 * in a 15 kt wind from 300°, from the ground to above where the jump starts.
 */
function withClimb(): GnssRow[] {
  const climb: GnssRow[] = [];
  const kt = 0.514444;
  const seconds = 240;

  for (let t = 0; t < seconds; t++) {
    const heading = (t * 3 * Math.PI) / 180;

    climb.push({
      time: t * 1000,
      lat: ROWS[0].lat,
      lon: ROWS[0].lon,
      hMSL: 100 + (t / seconds) * 1000,
      velN: (90 * Math.cos(heading) - 15 * Math.cos((300 * Math.PI) / 180)) * kt,
      velE: (90 * Math.sin(heading) - 15 * Math.sin((300 * Math.PI) / 180)) * kt,
      velD: -4
    });
  }

  const offset = seconds * 1000 + 1000 - ROWS[0].time;

  return [...climb, ...ROWS.map(r => ({ ...r, time: r.time + offset }))];
}

function fileInput(rows: GnssRow[] = ROWS): TrackImportInput {
  const file = new File([toFlySight2(rows)], 'TRACK.CSV', { type: 'text/csv' });

  // jsdom's File has no text()
  Object.defineProperty(file, 'text', { value: () => Promise.resolve(toFlySight2(rows)) });

  return { kind: 'file', file };
}

function renderDialog(input: TrackImportInput) {
  const onSave = vi.fn();
  const onClose = vi.fn();

  render(
    <AppStateProvider>
      <TrackImportDialog input={input} onSave={onSave} onClose={onClose} />
    </AppStateProvider>
  );

  return { onSave, onClose };
}

const saveButton = () => screen.getByRole('button', { name: /Save to My tracks|Save changes/ });

describe('TrackImportDialog', () => {
  beforeEach(() => {
    localStorage.clear();
    fetchOpenMeteoAt.mockReset();
    fetchOpenMeteoAt.mockResolvedValue({
      winds: [createWindRow(0, 240, 10), createWindRow(5000, 240, 10)],
      groundSource: 'open-meteo',
      aloftSource: 'open-meteo',
      validTime: new Date('2026-03-11T22:00:00Z'),
      meta: { model: 'best_match' }
    });
  });

  it('lists every turn found and preselects the landing turn', async () => {
    renderDialog(fileInput());

    const landing = await screen.findByText(/270 L from .* · landing/);

    expect(screen.getByText(/450 R from/)).toBeTruthy();
    expect(landing.closest('.MuiChip-root')?.className).toContain('MuiChip-filled');
  });

  it('offers the whole flight first among the turns', async () => {
    renderDialog(fileInput());

    await screen.findByText(/270 L from .* · landing/);
    const chips = [...document.querySelectorAll('.MuiChip-root')].map(c => c.textContent);

    expect(chips[0]).toBe('Whole flight');
    fireEvent.click(screen.getByText('Whole flight'));
    expect(screen.getByText('Whole flight').closest('.MuiChip-root')?.className).toContain('MuiChip-filled');
    expect(screen.getByText(/270 L from .* · landing/).closest('.MuiChip-root')?.className).toContain('MuiChip-outlined');
  });

  it('says when it landed in UTC as well as local time', async () => {
    renderDialog(fileInput());

    expect(await screen.findByText(/landed .* \(\d\d:\d\d:\d\d UTC\)/)).toBeTruthy();
  });

  it('shows the rotation as flown and in still air', async () => {
    renderDialog(fileInput());

    await screen.findByText(/Open-Meteo \(best_match\)/);
    expect(screen.getByText('Rotation as flown')).toBeTruthy();
    expect(screen.getByText('In still air').parentElement?.textContent).toMatch(/\d+° left/);
  });

  it('prefers the wind measured on the ride up, filled from the forecast', async () => {
    renderDialog(fileInput(withClimb()));

    const climb = await screen.findByLabelText(/Measured on the ride up/);

    await waitFor(() => expect((climb as HTMLInputElement).checked).toBe(true));
    expect(await screen.findByText(/heights? measured, the rest from the forecast/)).toBeTruthy();
  });

  it('starts "Enter it" from the detected wind, one row per height', async () => {
    renderDialog(fileInput());

    await screen.findByText(/Open-Meteo \(best_match\)/);
    fireEvent.click(screen.getByLabelText(/Enter it/));

    const speeds = screen.getAllByLabelText('Speed') as HTMLInputElement[];
    const froms = screen.getAllByLabelText('From') as HTMLInputElement[];

    // The archive's two rows, 0 ft and 5000 ft, both reach the jump's top
    expect(speeds).toHaveLength(2);
    expect(froms.map(f => f.value)).toEqual(['240', '240']);
    expect(speeds.map(f => f.value)).toEqual(['10', '10']);
  });

  it('offers to keep the track as flown, as "No wind correction"', async () => {
    renderDialog(fileInput());

    expect(await screen.findByLabelText(/No wind correction/)).toBeTruthy();
  });

  it('asks the archive for the winds where and when it landed', async () => {
    renderDialog(fileInput());

    await waitFor(() => expect(fetchOpenMeteoAt).toHaveBeenCalledTimes(1));

    const [point, at, opts] = fetchOpenMeteoAt.mock.calls[0];

    expect(point.lat).toBeCloseTo(ROWS[ROWS.length - 1].lat, 5);
    expect(at.getTime()).toBeGreaterThan(ROWS[0].time);
    // The track's own ground, not the elevation service's
    expect(opts.elevationFt).toBeCloseTo(ROWS[ROWS.length - 1].hMSL / 0.3048, 0);
  });

  it('saves the turn with its source, named after it', async () => {
    const { onSave } = renderDialog(fileInput());

    await screen.findByText(/Open-Meteo \(best_match\)/);
    await waitFor(() => expect((saveButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(saveButton());

    expect(onSave).toHaveBeenCalledTimes(1);

    const [track, previousName] = onSave.mock.calls[0] as [StoredTrack, string | undefined];

    expect(previousName).toBeUndefined();
    expect(track.name).toMatch(/^270 L · \d{4}-\d{2}-\d{2}$/);
    expect(track.track[0].properties.alt).toBe(0);
    expect(track.source?.fileName).toBe('TRACK.CSV');
    expect(track.source?.wind.kind).toBe('archive');
    expect(track.source?.wind.rows).toHaveLength(2);
    expect(track.source!.endIndex).toBeGreaterThan(track.source!.startIndex);
  });

  it('says so and keeps the work when the track could not be stored', async () => {
    const { onSave } = renderDialog(fileInput());

    onSave.mockReturnValue(false);
    await screen.findByText(/Open-Meteo \(best_match\)/);
    await waitFor(() => expect((saveButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(saveButton());

    expect(await screen.findByText(/storage for FliP is full/)).toBeTruthy();
    // Still open, the trim and wind as they were
    expect(saveButton()).toBeTruthy();
  });

  it('can save the high practice turn instead, with no wind taken out', async () => {
    const { onSave } = renderDialog(fileInput());

    fireEvent.click(await screen.findByText(/450 R from/));
    fireEvent.click(screen.getByLabelText(/No wind/));
    fireEvent.click(saveButton());

    const [track] = onSave.mock.calls[0] as [StoredTrack];

    expect(track.name).toMatch(/^450 R/);
    expect(track.source?.wind).toEqual({ kind: 'none', rows: [] });
  });

  it('reopens a saved import where it was left, without refetching', async () => {
    const { onSave: first } = renderDialog(fileInput());

    await screen.findByText(/Open-Meteo \(best_match\)/);
    fireEvent.click(saveButton());

    const saved = first.mock.calls[0][0] as StoredTrack & { source: TrackImportSource };

    cleanup();
    fetchOpenMeteoAt.mockClear();

    const { onSave } = renderDialog({ kind: 'saved', track: { ...saved, name: 'Mine' } });

    await screen.findByDisplayValue('Mine');
    fireEvent.click(saveButton());

    const [track, previousName] = onSave.mock.calls[0] as [StoredTrack, string];

    expect(previousName).toBe('Mine');
    expect(track.source?.startIndex).toBe(saved.source.startIndex);
    expect(track.source?.endIndex).toBe(saved.source.endIndex);
    expect(fetchOpenMeteoAt).not.toHaveBeenCalled();
  });
});
