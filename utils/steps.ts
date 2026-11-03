// Reads the phone's step count and saves the new steps. Safe to call often: on app open,
// when the app comes back to the foreground, on pull-to-refresh, and from the background job.
//
// Phones with a step chip read the chip. Phones without one read the total counted by the
// accelerometer service (see modules/step-counter StepService).
import {
  getBootCount,
  getBootTimeMs,
  getStepMode,
  readAccelTotal,
  readStepTotal,
} from '../modules/step-counter';
import { recordStepReading, getSteps, getSetting } from '../db/database';
import { logError } from './logError';

export type StepSyncResult = {
  /** Phone can count steps (step chip or accelerometer). */
  available: boolean;
  /** A reading was taken (false usually means steps are off or there's no permission yet). */
  read: boolean;
  addedToday: number;
  todaySteps: number;
};

let inFlight: Promise<StepSyncResult> | null = null;

/** Takes one reading and adds any new steps. Overlapping calls share one read. */
export function syncSteps(): Promise<StepSyncResult> {
  if (!inFlight) {
    inFlight = doSync().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

async function doSync(): Promise<StepSyncResult> {
  const mode = getStepMode();
  const available = mode !== 'none';
  // Not counting when the user hasn't turned steps on (or turned them off in Settings)
  if (!available || getSetting('steps_enabled', 'false') !== 'true') {
    return { available, read: false, addedToday: 0, todaySteps: getSteps() };
  }
  try {
    let reading;
    if (mode === 'chip') {
      const total = await readStepTotal();
      if (total == null) return { available, read: false, addedToday: 0, todaySteps: getSteps() };
      reading = { total, bootCount: getBootCount(), bootTimeMs: getBootTimeMs(), now: Date.now() };
    } else {
      // The accelerometer total is saved by the app and survives reboots, so there's no
      // reboot to detect (boot count "unknown").
      const total = readAccelTotal();
      if (total == null) return { available, read: false, addedToday: 0, todaySteps: getSteps() };
      reading = { total, bootCount: -1, bootTimeMs: 0, now: Date.now() };
    }
    const { addedToday } = recordStepReading(reading);
    return { available, read: true, addedToday, todaySteps: getSteps() };
  } catch (e) {
    logError('syncSteps', e);
    return { available, read: false, addedToday: 0, todaySteps: getSteps() };
  }
}
