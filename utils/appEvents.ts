// utils/appEvents.ts — tiny app-wide signals between parts that don't share a parent:
//   'dataChanged' — something was logged from the Log it sheet, so open screens reload
//   'openLogIt'   — open the Log it sheet (e.g. from the Workouts Log tab)
type AppEvent = 'dataChanged' | 'openLogIt';

const listeners: Record<AppEvent, Set<() => void>> = { dataChanged: new Set(), openLogIt: new Set() };

export function emitAppEvent(e: AppEvent): void {
  listeners[e].forEach(fn => { try { fn(); } catch { /* one bad listener can't stop the rest */ } });
}

/** Subscribe; returns the unsubscribe function (handy as a useEffect cleanup). */
export function onAppEvent(e: AppEvent, fn: () => void): () => void {
  listeners[e].add(fn);
  return () => { listeners[e].delete(fn); };
}
