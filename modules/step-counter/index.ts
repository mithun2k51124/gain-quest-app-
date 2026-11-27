import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

type StepCounterNative = {
  isStepCounterAvailable(): boolean;
  isAccelerometerAvailable(): boolean;
  readStepTotal(timeoutMs: number): Promise<number | null>;
  getBootCount(): number;
  getBootTimeMs(): number;
  getManufacturer(): string;
  isIgnoringBatteryOptimizations(): boolean;
  openBatterySettings(): boolean;
  openAutostartSettings(): boolean;
  openAppSettings(): boolean;
  startAccelService(): boolean;
  stopAccelService(): boolean;
  readAccelTotal(): number;
  getFirstInstallTime(): number;
};

const safe = <T>(fn: () => T, fallback: T): T => {
  try {
    return native ? fn() : fallback;
  } catch {
    return fallback;
  }
};

/** Phone maker, lowercased ("xiaomi", "samsung", ...), or '' if unknown. */
export const getManufacturer = () => safe(() => native!.getManufacturer(), '');
/** GainQuest is set to "Unrestricted" battery use. True when unknown, so we don't nag. */
export const isIgnoringBatteryOptimizations = () => safe(() => native!.isIgnoringBatteryOptimizations(), true);
/** Opens the battery-optimisation settings list. False if it couldn't be opened. */
export const openBatterySettings = () => safe(() => native!.openBatterySettings(), false);
/** Opens the maker's Autostart page (Xiaomi, Oppo, Vivo...). False if there isn't one. */
export const openAutostartSettings = () => safe(() => native!.openAutostartSettings(), false);
/** When the app was first installed on this phone (ms), or 0 if unknown. Changes on reinstall / new phone. */
export const getFirstInstallTime = () => safe(() => native!.getFirstInstallTime(), 0);
/** Opens GainQuest's page in system settings. */
export const openAppSettings = () => safe(() => native!.openAppSettings(), false);

// ── Accelerometer fallback (phones with no step chip) ─────────────────────────
/** Starts accelerometer step counting (runs as a quiet foreground service). False if it couldn't start. */
export const startAccelService = () => safe(() => native!.startAccelService(), false);
/** Stops accelerometer step counting. */
export const stopAccelService = () => safe(() => native!.stopAccelService(), false);
/** Steps the accelerometer service has counted so far (only goes up), or null if unavailable. */
export const readAccelTotal = (): number | null => safe(() => native!.readAccelTotal(), null as number | null);

// Optional so the app doesn't crash on iOS / web / an old build without the module.
const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<StepCounterNative>('StepCounter') : null;

/** Phone has the low-power hardware step chip. */
export function isStepCounterAvailable(): boolean {
  try {
    return native?.isStepCounterAvailable() ?? false;
  } catch {
    return false;
  }
}

/** Phone has an accelerometer (fallback when there's no step chip). */
export function isAccelerometerAvailable(): boolean {
  try {
    return native?.isAccelerometerAvailable() ?? false;
  } catch {
    return false;
  }
}

/**
 * How this phone counts steps: the hardware step chip if it has one (the accelerometer is
 * then ignored), else the accelerometer, else not at all.
 */
export function getStepMode(): 'chip' | 'accel' | 'none' {
  if (isStepCounterAvailable()) return 'chip';
  if (isAccelerometerAvailable()) return 'accel';
  return 'none';
}

/** Number of times the phone has booted, or -1 if unknown. Changes on every reboot. */
export function getBootCount(): number {
  try {
    return native?.getBootCount() ?? -1;
  } catch {
    return -1;
  }
}

/** Wall-clock time (ms) the phone last booted, or 0 if unknown. */
export function getBootTimeMs(): number {
  try {
    return native?.getBootTimeMs() ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Chip's running total of steps since the last reboot, or null if
 * unavailable / no permission / no answer within timeoutMs.
 */
export async function readStepTotal(timeoutMs = 3000): Promise<number | null> {
  if (!native) return null;
  try {
    return await native.readStepTotal(timeoutMs);
  } catch {
    return null;
  }
}
