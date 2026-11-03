// Pure step-counting math (no database, no sensors) so it is easy to reason about and test.
//
// The step chip gives a running total since the phone booted. Each time we read it we
// compare with the previous reading and hand the new steps out to the day(s) they fell in.

export type StepState = {
  /** Chip total at the previous reading, or null if we've never read it. */
  lastTotal: number | null;
  /** Wall-clock ms of the previous reading. */
  lastAt: number | null;
  /** Boot count at the previous reading (-1 / null = unknown). */
  lastBootCount: number | null;
};

export type StepReading = {
  total: number;
  bootCount: number;   // -1 if unknown
  bootTimeMs: number;  // 0 if unknown
  now: number;
};

export type StepUpdate = {
  /** Steps to add per local date (YYYY-MM-DD). Empty if nothing to add. */
  perDay: Record<string, number>;
  next: StepState;
  reason: 'baseline' | 'ok' | 'reboot' | 'implausible';
};

/** Faster than anyone walks or runs for long; anything above this is a bad reading. */
const MAX_STEPS_PER_HOUR = 15000;
/** Slack so very short gaps don't flag a normal burst as implausible. */
const MAX_STEPS_SLACK = 3000;

function localDateStr(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Local midnight that starts the day after the one containing ms. */
function nextMidnight(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

/**
 * Spreads steps evenly over the time span [start, end] and splits them at local midnights.
 * Whole steps only; the rounding leftover goes to the last day so the total is exact.
 */
export function splitStepsByDay(steps: number, start: number, end: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (steps <= 0) return out;
  if (!(end > start)) {
    out[localDateStr(end)] = steps;
    return out;
  }
  const span = end - start;
  let given = 0;
  let cursor = start;
  while (cursor < end) {
    const segEnd = Math.min(nextMidnight(cursor), end);
    const day = localDateStr(cursor);
    if (segEnd >= end) {
      out[day] = (out[day] ?? 0) + (steps - given); // last piece takes the remainder
    } else {
      const share = Math.floor((steps * (segEnd - cursor)) / span);
      if (share > 0) out[day] = (out[day] ?? 0) + share;
      given += share;
    }
    cursor = segEnd;
  }
  for (const k of Object.keys(out)) if (out[k] <= 0) delete out[k];
  return out;
}

/** Works out the new steps since the previous reading and where they go. */
export function computeStepUpdate(prev: StepState, r: StepReading): StepUpdate {
  const next: StepState = { lastTotal: r.total, lastAt: r.now, lastBootCount: r.bootCount };

  // First reading ever: the chip's total covers everything since boot, which may be days
  // before the app was installed. Just remember it as the starting point.
  if (prev.lastTotal == null || prev.lastAt == null) {
    return { perDay: {}, next, reason: 'baseline' };
  }

  const bootChanged =
    r.bootCount >= 0 && prev.lastBootCount != null && prev.lastBootCount >= 0 &&
    r.bootCount !== prev.lastBootCount;
  const rebooted = bootChanged || r.total < prev.lastTotal;

  // After a reboot the chip restarts at 0, so everything it shows now is new.
  // (Steps between the previous reading and the reboot are lost — can't be helped.)
  const delta = rebooted ? r.total : r.total - prev.lastTotal;
  let start = prev.lastAt;
  if (rebooted && r.bootTimeMs > start) start = r.bootTimeMs;
  if (start > r.now) start = r.now; // clock moved backwards

  if (delta <= 0) return { perDay: {}, next, reason: rebooted ? 'reboot' : 'ok' };

  const hours = (r.now - start) / 3_600_000;
  if (delta > hours * MAX_STEPS_PER_HOUR + MAX_STEPS_SLACK) {
    return { perDay: {}, next, reason: 'implausible' };
  }

  return { perDay: splitStepsByDay(delta, start, r.now), next, reason: rebooted ? 'reboot' : 'ok' };
}
