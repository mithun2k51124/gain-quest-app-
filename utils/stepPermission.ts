// Turning step tracking on and off: the "Physical activity" permission, the background job,
// the accelerometer service (phones with no step chip), and the battery / Autostart checks
// that keep the accelerometer service alive on strict phones.
import { PermissionsAndroid, Platform } from 'react-native';
import {
  getStepMode,
  getManufacturer,
  isIgnoringBatteryOptimizations,
  startAccelService,
  stopAccelService,
} from '../modules/step-counter';
import { getSetting, setSetting, STEP_LAST_TOTAL_KEY, STEP_LAST_READ_AT_KEY } from '../db/database';
import { startStepBackgroundSync, stopStepBackgroundSync } from './stepTask';
import { syncSteps } from './steps';
import { logError } from './logError';

const ENABLED_KEY = 'steps_enabled';
const BATTERY_ASKED_KEY = 'steps_battery_asked';

export type StepStatus =
  | 'unsupported'   // no step chip and no accelerometer
  | 'off'           // user hasn't turned it on, or turned it off in Settings
  | 'no_permission' // was on, but the permission was removed in phone settings
  | 'on';

/** Makers whose phones kill background apps unless "Autostart" is allowed. */
const AUTOSTART_MAKERS = ['xiaomi', 'redmi', 'poco', 'oppo', 'realme', 'vivo', 'iqoo', 'oneplus', 'huawei', 'honor'];

// Android 10 (API 29) added the runtime permission; older phones grant it at install.
const needsRuntimePermission = () => Platform.OS === 'android' && (Platform.Version as number) >= 29;

export function stepsEnabledSetting(): boolean {
  return getSetting(ENABLED_KEY, 'false') === 'true';
}

export async function hasActivityPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  if (!needsRuntimePermission()) return true;
  try {
    return await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACTIVITY_RECOGNITION);
  } catch {
    return false;
  }
}

export async function getStepStatus(): Promise<StepStatus> {
  if (getStepMode() === 'none') return 'unsupported';
  if (!stepsEnabledSetting()) return 'off';
  return (await hasActivityPermission()) ? 'on' : 'no_permission';
}

export type EnableResult = 'on' | 'denied' | 'blocked' | 'unsupported';

/**
 * Asks for the permission and, if given, starts counting. 'blocked' means the user chose
 * "Don't ask again" earlier: only the phone's settings page can turn it on now.
 */
export async function enableSteps(): Promise<EnableResult> {
  const mode = getStepMode();
  if (mode === 'none') return 'unsupported';
  if (needsRuntimePermission()) {
    try {
      const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACTIVITY_RECOGNITION);
      if (r === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) return 'blocked';
      if (r !== PermissionsAndroid.RESULTS.GRANTED) return 'denied';
    } catch (e) {
      logError('enableSteps', e);
      return 'denied';
    }
  }
  if (!stepsEnabledSetting()) {
    // Fresh start: forget any old reading so steps from while it was off aren't counted
    setSetting(STEP_LAST_TOTAL_KEY, '');
    setSetting(STEP_LAST_READ_AT_KEY, '');
    setSetting(ENABLED_KEY, 'true');
  }
  if (mode === 'accel') startAccelService();
  await startStepBackgroundSync();
  await syncSteps(); // first reading = starting point
  return 'on';
}

export async function disableSteps(): Promise<void> {
  setSetting(ENABLED_KEY, 'false');
  if (getStepMode() === 'accel') stopAccelService();
  await stopStepBackgroundSync();
}

/** On app start: make sure counting runs if (and only if) steps are on and allowed. */
export async function ensureStepJob(): Promise<void> {
  const status = await getStepStatus();
  const accel = getStepMode() === 'accel';
  if (status === 'on') {
    if (accel) startAccelService(); // app is in front here, so Android allows starting it
    await startStepBackgroundSync();
  } else {
    if (accel) stopAccelService();
    await stopStepBackgroundSync();
  }
}

/** Should we show "Keep steps accurate?" (battery) — only once, and only if it's still restricted. */
export function shouldAskBattery(): boolean {
  return getSetting(BATTERY_ASKED_KEY, 'false') !== 'true' && !isIgnoringBatteryOptimizations();
}

export function markBatteryAsked(): void {
  setSetting(BATTERY_ASKED_KEY, 'true');
}

/** Phone maker known for killing background apps (needs the Autostart tip). */
export function needsAutostartTip(): boolean {
  const m = getManufacturer();
  return AUTOSTART_MAKERS.some(k => m.includes(k));
}
