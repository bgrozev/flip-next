# Importing a turn from a recorded jump

Branch `track-import`. The owner's brief (2026-12-14):

- Support taking a turn from higher up, and correct for wind using historic winds.
- Use the wind profile across all altitudes.
- A turn lasts until level flight, and the user can fine-tune the trim.
- Find every turn candidate, let the user pick one, and draw altitude and horizontal/vertical speed on a chart with adjustable start and stop.
- Keep both the raw fixes and the result, so tracks can be updated later.
- No thin-air correction.
- Tell the user where a turn should start ("at the bump") and end.
- The wind is NOT estimated from the canopy turn; a polar on the ride up is fine.
- Save the result as a custom track; Flightbook integration comes later.

This document records what was built and **the decisions made without the owner**, for discussion.

## What it does

The Track panel's Import section is now a drop zone with a "Choose file" button, and it opens `TrackImportDialog`. The dialog reads top to bottom:

The header says when it landed, in the viewer's time zone (named) and in UTC.

Layout: sections are separated by rules and generous spacing; explanations live behind (i) tooltips (hover, focus or tap) instead of paragraphs. Only one short line stays visible, under Trim it. The map no longer sticks while the dialog scrolls.

1. **Pick the turn.** The first chip is **Whole flight**; then one chip for every turn found under canopy, e.g. "450 R from 3,861 ft" or "270 L from 1,421 ft · landing". The landing turn is preselected; failing that, the last turn.
   - **A map** of the whole canopy flight (white) with the chosen stretch drawn over it (blue), red dot at the start, blue dot at the end. It sits in a column to the right of steps 1 and 2, because both steps answer "which part of this flight"; on a phone it goes between them. The camera frames the picked turn (or the whole flight) and stays put while handles are dragged. Hovering the chart puts a yellow dot at that fix. Chevrons along both lines (white outside the turn, blue on it) show the direction of travel, about 55 px apart at any zoom.
2. **Trim it.** A chart of altitude, horizontal speed (red) and vertical speed (green) shows two draggable handles (blue).
   - Cues for the suggestion: *bump* (when there is one), *dive*, *heading turns*, *level flight*.
   - Scroll zooms about the pointer, dragging off a handle pans, hovering reads out time, altitude and both speeds.
   - Vertical speed goes below zero when the track does (a climb out of a dive, a flare); the axis follows.
   - Readouts: rotation as flown and in still air, duration, altitude lost, altitudes flown from and to. "Back to the suggestion" restores the suggested trim.
3. **Take out the wind.** The sources are:
   - *measured on the ride up*, the measured heights with the forecast filling the rest. The default when the file has a climb (owner's call: measured beats a model);
   - the archived forecast for the landing hour and place, the default otherwise;
   - *Enter it*: a table by height, seeded from the best wind above (up to the first height over the flight's top), with Add / remove / start again;
   - *No wind correction*.

   A plan view shows the track as flown (dashed), the still-air turn (solid, one arrowhead halfway round for direction) and the drift removed. It is drawn **entry heading up**, taken off the track as flown so switching wind sources never turns the picture. (It was final-up, read over the last few fixes; that was noisy enough to swing the picture between trims.)
4. **Save it.** The options are a mirror checkbox, a name (suggested as "270 L · 2026-03-11" until the pilot types their own) and a description. Saving stores the track in **My tracks** with its `source`. When such a track is selected, an **Edit** button under the track list reopens it, and saving overwrites it rather than adding a new one. (A pencil on its menu row does the same.)

The code is split as follows:

- `core/turnImport.ts`: kinematics, touchdown, canopy start, turn candidates, extraction and `removeWind`.
- `core/climbWind.ts`: the ride-up polar.
- `core/flysight.ts`: ported unchanged from the logbook branch, so the two merge cleanly.
- `data/wind/openmeteo.fetchOpenMeteoAt`: historic winds.
- `components/trackImport/*`: the dialog and its two charts.

## Decisions to discuss

### Detecting turns

- **What counts as a turn.** A turn is a run turning one way at 20°/s or more, with pauses under 1.2 s bridged. Each run is widened to where the rate drops below 6°/s, and it must total 80° or more.
  - Only canopy flight is searched. It starts at the first 4 s spent below 45 mph of descent.
  - The thresholds were tuned on three real files: two swoops and one practice session with spirals. They are constants at the top of the file.
- **Where the turn starts: bump or dive.** Per the owner (2026-12-14): the *bump* is the part that DECREASES vertical speed — loading the canopy to induce a swing and get a steeper pitch. It is optional; a turn may start with or without one. So the detector triggers on either:
  - *bump*: descent rate dipping 3 mph or more below the straight-flight baseline (median of the 3 s before) before the dive. The start is where that drop began.
  - *dive*: descent rate rising past baseline + 3 mph. Without a bump, the start is where it crossed.
  - It looks back at most 5 s from the first heading change, never into the previous turn or into turning the other way.
  - **A long bump may begin before that.** (Owner's file, 2026-12-14: bump onset 7.4 s before the heading turned; the start landed mid-drop.) The walk to the onset may go 4 s further back, across the bottom of the dip and up the drop, but only to a clean onset: still falling ≥ 1 mph/s, stopping short of the limit, and averaging ≥ 4 mph/s to the bottom. A slow drift down or the end of a previous dive keeps the old start. Library (1904 turns): 104 moved, all from mid-drop back to steady flight, ≤ 4.4 s.
  - A trained detector (the owner's other project) is meant to replace this heuristic; it only has to put the handles somewhere sensible. On the three real files 5 of 18 turns show a bump.
- **Where the turn ends.** The end is the first fix, once 85% of the rotation is done, at which descent rate is back within 3 mph of the baseline from before the turn.
  - Not "after all of the rotation": a swoop keeps carving gently all the way to the ground.
  - Not "after the fast part": a flat turn never leaves level flight.
  - **Near the ground, wait for the plane-out to finish.** Below 100 ft the end also waits until descent rate stops falling (< 3 mph/s over 0.4 s) or is down to 2 mph. A canopy coming down at 27 mph before the turn passes that rate on its way to 1–2 mph, and ending there (owner's file, 2026-12-14) cut the plane-out in half. Not up high: there the canopy swings through level flight and carves on, which added rotation (630s read 720) and swallowed following turns. Library: 334 ends moved, 330 of them landings, median 1.0 s later.
- **That end counts as the landing.** Altitudes are re-based so the end is 0 ft, which is how a practice turn at 3,000 ft becomes a usable turn. Wind removal uses the real height above the DZ, because the turn was flown in the 3,000 ft wind.
- **Touchdown is found by speed, not height.** It is the first 3 s spent below 6 kt and 3 mph after the highest fix. A logger left running records the walk back and the drive home, so the last fix is not the ground.
- **Ground-track heading through a steep dive is unreliable.** Below 8 kt of ground speed the rate is marked unreliable. Unreliable fixes neither start nor split a turn.
  - **Rotation is counted fix by fix, bridging slow stretches.** Fixes under 8 kt are not stepped through; the heading is held and the gap bridged in one step. If the canopy was turning briskly (20° or more over 5 fixes) the same way on both sides, the step goes that way, the long way round if need be: a real 630 had read as a 270 by winding back through the noise at the bottom of the dive. Otherwise a jump of more than 90° across the gap is the horizontal velocity passing through zero and coming out reversed, and counts nothing: a real 360 (the owner's 2025-03-27, 8,245 ft) had read as a 180 because the reversal fell at the end of the turn.
  - Checked on 7 real files: every landing turn now reads 630 L, which the owner confirms is theirs. (Earlier this document called 280° "plausible for a 270 set-up"; that was wrong.)
  - Reading rotation off the path's SHAPE (`describeManoeuvrePath`, which thins points to 10 ft) was tried for a while and dropped: it erases the ~10 ft loop at the bottom of a steep 630 and reads 270.

### Wind

- **The archived forecast** is the default when the file has no climb, and fills the heights a climb did not measure. For days within 60 days it comes from Open-Meteo's live endpoint with `start_date`/`end_date`; for older days, from the historical-forecast endpoint (2022 onwards, verified to serve pressure-level winds).
  - It uses the same 27 levels and the same profile builder as the planner, with the user's selected model.
  - Heights are measured from the **track's own touchdown altitude**, not the elevation service, so they agree with the track's altitudes.
  - It takes the **nearest hour**; there is no interpolation between hours.
  - A saved archive wind is reused when the import is reopened, not refetched.
- **Measured on the ride up (the polar).** The aircraft's ground velocity is its airspeed in the direction it points plus the wind, so the fixes of a turning climb sit on a circle centred on the wind.
  - **First version (one circle per 1,000 ft band, needing 150° of turn) found nothing** in 200 of the owner's 2026 files: real climbs turn only 40-150° per band.
  - **Now: one fit over the whole climb.** Each band has its own airspeed and wind, but the airspeeds are tied to their neighbours: rising 1.5% per 1,000 ft (true airspeed at constant indicated), give or take 2 kt per 1,000 ft. A band that circled sets its own airspeed; one that only weaved borrows its neighbours', and with the radius known, 30° or more of turn pins the centre. Fixes are thinned to 1 Hz (5 Hz scatter is not independent), take-off roll and level/descending flight are left out.
  - **A band is kept on its own merits:** one-sigma wind uncertainty from the fit ≤ 1.8 kt, RMS scatter ≤ 5 kt, airspeed 55-160 kt. Bands that sit badly on the circle are dropped and the fit redone, so a level-off cannot drag the shared airspeed.
  - **Checked against the archived forecast** on the six 2026 files with the most climb: 15 bands kept; directions mostly within 10-25° of the forecast, speeds often 3-4 kt above it (which of the two is right is open). The 1.8 kt threshold was chosen there: every band that disagreed badly with the forecast had σ ≥ 1.9 kt. Tuned on six files, so treat it as provisional.
  - **Gaps are filled from the forecast** (`fillFromForecast`): a forecast row is kept wherever no measured band (±500 ft of its middle) covers its height. Without a forecast (fetch failed), the measured rows alone.
- **"Enter it" is a table by height**, seeded once, when first chosen, from the ride-up wind (filled) or else the forecast, rounded to whole degrees and knots. Saved and restored with the track.
- **Removing the wind is `addWind` with every direction reversed**, holding the end fixed. A test shows that it undoes `addWind` to under half a foot. Another test shows that a turn synthesised in 12 kt of wind comes back within 5 ft of the same turn flown in calm air.

### Storage

- **Keep both.** `StoredTrack.source` holds:
  - the canopy-flight fixes, with a 5 s margin either side and only time/lat/lon/hMSL/velN/E/D kept;
  - the start and end indices;
  - the mirror flag;
  - the wind removed, exactly as removed.

  The derived path is stored alongside, as before.
  - **Size:** about 105 KB per track on a real swoop (788 fixes). localStorage has around 5 MB in total, so this allows roughly 40 imported tracks. If that becomes a problem, the fixes could be stored as compact arrays, about half the size, or moved to IndexedDB.
  - A damaged source is dropped on load and the track survives; only re-editing is lost.
- The old "import a pre-trimmed file" path and its separate Mirror checkbox are gone; mirroring is in the dialog. `util/csv.extractPathFromCsv` and `convertFromGnss` are now used only by their own tests and could be deleted.

### The Manoeuvre panel

- **Two choices: Parameters and GPS track** (was Parameters / Track / Samples; owner named them). A built-in sample is a recorded turn that ships with the app, so it shares one menu with the pilot's own: *My turns* (imported; edit and delete on the row) above *Examples*. The stored config still says `track` or `samples`; only the panel changed.
- **One left/right toggle** for both choices, the same `DirectionSwitch`; for a recorded turn it is `mirrorManoeuvre`, as Shift+X. The start height is labelled *Altitude* in both.
- **Import a GPS track** is a button in the GPS track view, and a file dropped anywhere on the panel is imported, in either view. User-facing text says "GPS track", never the logger's brand (owner's call). The Export button keeps "FlySight 2": it names a file format.
- **"Save current manoeuvre" is gone.** It saved whatever was showing, wind correction applied, as a track: an older idea that read as a second import.
- Switching to GPS track goes back to the pilot's own turn last selected, else the example last selected, else the first example. Deleting the selected turn falls back to the first example.

### Display

- **Both speeds use the descent-rate unit** (owner's call), so they share one axis, as FlySight Viewer does. Altitude uses the altitude unit. The descent-rate setting is really a "canopy speed" unit; renaming it is for later.
- **Colours:** vertical speed green, horizontal speed red (owner's call). The chosen stretch is therefore sky blue everywhere (handles, highlight, map line, still-air turn); the drift line is yellow.
- **The chart's background is always dark**, matching the map labels.
- **Rotation is shown twice: as flown and in still air.** As flown is the fix-by-fix ground rotation above. In still air is that, corrected by how the crab (air heading minus ground heading at the same fix, with the selected wind) changed between entry and exit: the wind changes where a turn's ends point, not how many times the canopy went round. Accumulating air headings fix by fix was tried and was fragile at altitude: subtracting a forecast wind leaves the canopy slow in the air at the bottom of a dive, where the air heading is mostly forecast error.
  - **The map counts the same way.** `describeManoeuvrePath` (which describes saved tracks on the map, and turn labels) now uses the importer's counting (`core/turnCount.accumulateTurn`), segment by segment, with segment speed = length / duration. Its old 10 ft thinning was built for a "cusp" that read a 280 as 648; that turn (trimming-broken.csv) was really a 630, so the thinning was the bug. On the five real files the map and the dialog now agree on every landing 630 (within 10°). High, slow turns flown in wind can still differ: the map reads the saved still-air path, whose shape at low airspeed carries the forecast's error.
  - The 178°-for-a-360 case is `25-03-27/19-45-40`, now 360 L.
- **No thin-air correction**, as asked.

## Not done

- Flightbook integration ("Use this turn" on a logged jump).
- Using an imported turn as the shape for parametric turns of that rotation. That is the sample-stretch branch with your own turn in place of a sample.
- GPX, KML and FIT files. Only FlySight 1 and 2 are read.
- Chunked parsing. A 5 MB session parses in about a second on the main thread. The logbook branch's `util/flysightImport` chunks it, and could be adopted once both branches are merged.
- A phone share target and dropping a file onto the map itself.
