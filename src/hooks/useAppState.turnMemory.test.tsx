// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_MANOEUVRE_PARAMS, ROTATION_DEFAULTS, migrateTurnMemory } from '../core/model';

import { AppStateProvider, useAppState } from './useAppState';

const wrapper = ({ children }: { children: React.ReactNode }) =>
  <AppStateProvider>{children}</AppStateProvider>;

describe('turn memory', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('recalls a sampled rotation as its sample flew it, and nothing for others', () => {
    const { result } = renderHook(() => useAppState(), { wrapper });

    expect(result.current.recallTurn(450)).toEqual(ROTATION_DEFAULTS[450]);
    expect(result.current.recallTurn(135)).toBeUndefined();
  });

  it('remembers how each rotation was last set up', () => {
    const { result } = renderHook(() => useAppState(), { wrapper });
    const mine = { ...DEFAULT_MANOEUVRE_PARAMS, rotationDeg: 270, depthFt: 222, offsetFt: -111 };

    act(() => result.current.setManoeuvreConfig({ type: 'parameters', params: mine }));
    act(() => result.current.setManoeuvreConfig({
      type: 'parameters', params: { ...mine, rotationDeg: 135, depthFt: 400 }
    }));

    expect(result.current.recallTurn(270)).toEqual({
      altitudeFt: mine.altitudeFt, depthFt: 222, offsetFt: -111, duration: mine.duration
    });
    expect(result.current.recallTurn(135)?.depthFt).toBe(400);
    // Untouched rotations still open with their sample.
    expect(result.current.recallTurn(450)).toEqual(ROTATION_DEFAULTS[450]);
  });

  it('survives a reload', () => {
    const first = renderHook(() => useAppState(), { wrapper });

    act(() => first.result.current.setManoeuvreConfig({
      type: 'parameters', params: { ...DEFAULT_MANOEUVRE_PARAMS, depthFt: 333 }
    }));
    first.unmount();

    const { result } = renderHook(() => useAppState(), { wrapper });

    expect(result.current.recallTurn(270)?.depthFt).toBe(333);
  });
});

describe('migrateTurnMemory', () => {
  it('keeps good entries, drops junk, clamps to the field limits', () => {
    expect(migrateTurnMemory({
      270: { altitudeFt: 800, depthFt: 120, offsetFt: -320, duration: 15 },
      450: { altitudeFt: 'high' },
      90: { altitudeFt: 999999, depthFt: 0, offsetFt: 0, duration: 5 }
    })).toEqual({
      270: { altitudeFt: 800, depthFt: 120, offsetFt: -320, duration: 15 },
      90: { altitudeFt: 5000, depthFt: 0, offsetFt: 0, duration: 5 }
    });
    expect(migrateTurnMemory(null)).toEqual({});
    expect(migrateTurnMemory([1, 2])).toEqual({});
  });
});
