/**
 * Counting how far a turn rotates, from a sequence of headings.
 *
 * Shared by the track importer (fix by fix over a recorded jump, ground
 * track and air track) and `describeManoeuvrePath` (segment by segment
 * over any path, a saved track included), so the dialog and the map cannot
 * disagree about how many times a canopy went round.
 */

/**
 * Below this ground speed the ground-track heading is unreliable: a steep
 * diving turn passes through it, and so does a canopy flying into a wind as
 * strong as its airspeed. Fixes this slow neither start nor split a turn.
 */
export const UNRELIABLE_HEADING_KTS = 8;

/** Signed change from one heading to another, the short way: -180..180. */
export function smallestStep(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180;
}

/** Reliable steps looked over, either side of a gap, to tell which way a turn is going. */
const PREVAILING_STEPS = 5;
/** ...and how much it must have turned over them to count as still turning. */
const PREVAILING_MIN_DEG = 20;
/** A step this large against the turn, across a gap, is taken the long way. */
const AGAINST_THE_TURN_DEG = 90;

/**
 * Cumulative heading change, degrees (negative is left), over a sequence of
 * headings with their speeds in knots.
 *
 * Between fixes fast enough to have a heading, the smallest step. Fixes
 * slower than `UNRELIABLE_HEADING_KTS` are not stepped through: at the
 * bottom of a steep diving turn the canopy barely moves horizontally, its
 * heading is noise, and stepping through the noise can wind half a turn the
 * wrong way. The total is held across them and the gap bridged in ONE step,
 * from the last heading before it to the first after.
 *
 * That step is taken the LONG way round when the canopy was turning
 * briskly the same way on BOTH sides of the gap and the short way would
 * reverse it: a canopy turning left at 100°/s into the bottom of a dive and
 * left at 100°/s out of it did not reverse for half a second in between
 * (a real 630 read as a 270 that way). Otherwise a jump of more than 90°
 * across a gap is the horizontal velocity passing through zero and coming
 * out reversed — not a rotation, so it counts nothing (a real 360 read as a
 * 180 that way, with the reversal at its very end).
 */
export function accumulateTurn(headings: readonly number[], speeds: readonly number[]): number[] {
  const reliable = headings.map((_, i) => speeds[i] >= UNRELIABLE_HEADING_KTS);
  const fast: number[] = [];

  reliable.forEach((ok, i) => {
    if (ok) {
      fast.push(i);
    }
  });

  // Plain steps between consecutive reliable fixes
  const steps = fast.map((i, k) => (k === 0 ? 0 : smallestStep(headings[fast[k - 1]], headings[i])));
  const gapBefore = fast.map((i, k) => k > 0 && i - fast[k - 1] > 1);
  /** Turn over up to `PREVAILING_STEPS` gap-free steps from k, going `dir`. */
  const turning = (k: number, dir: 1 | -1): number => {
    let sum = 0;

    for (let n = 0; n < PREVAILING_STEPS; n++) {
      const at = dir === -1 ? k - n : k + 1 + n;

      if (at <= 0 || at >= fast.length || gapBefore[at]) {
        break;
      }
      sum += steps[at];
    }

    return sum;
  };

  steps.forEach((step, k) => {
    if (!gapBefore[k] || Math.abs(step) <= AGAINST_THE_TURN_DEG) {
      return;
    }

    const before = turning(k - 1, -1);
    const after = turning(k, 1);

    const stillTurning =
      Math.abs(before) >= PREVAILING_MIN_DEG &&
      Math.abs(after) >= PREVAILING_MIN_DEG &&
      Math.sign(before) === Math.sign(after);

    if (!stillTurning) {
      // A reversal through zero speed: the heading flipped, nothing rotated
      steps[k] = 0;
    } else if (Math.sign(step) !== Math.sign(before)) {
      steps[k] = step + 360 * Math.sign(before);
    }
  });

  const result: number[] = [];
  let total = 0;
  let k = 0;

  headings.forEach((_, i) => {
    if (k < fast.length && fast[k] === i) {
      total += steps[k];
      k++;
    }
    result.push(total);
  });

  return result;
}
