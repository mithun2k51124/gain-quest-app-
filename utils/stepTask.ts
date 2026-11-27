// Background job that reads the step chip every ~15+ minutes, even when the app is closed.
// Android (WorkManager) decides the exact time to save battery, so it can be later than 15 min.
//
// This file must be imported at app start (app/_layout.tsx) so the task is defined before
// Android wakes the app up to run it.
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { initializeDatabase } from '../db/database';
import { syncSteps } from './steps';
import { logError } from './logError';
import { uploadMySteps } from './challenges';

export const STEP_TASK = 'gainquest-step-sync';

TaskManager.defineTask(STEP_TASK, async () => {
  try {
    // When Android starts the app just for this job, the home screen never mounts,
    // so the database may not be set up yet. initializeDatabase is safe to call again.
    initializeDatabase();
    await syncSteps();
    // Signed in: keep challenge step counts up to date even when the app isn't opened
    try { await uploadMySteps(); } catch (e) { logError('stepTaskUpload', e); }
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (e) {
    logError('stepTask', e);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/** Starts the background job (no-op if it's already running). */
export async function startStepBackgroundSync(): Promise<boolean> {
  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) return false;
    if (!(await TaskManager.isTaskRegisteredAsync(STEP_TASK))) {
      await BackgroundTask.registerTaskAsync(STEP_TASK, { minimumInterval: 15 });
    }
    return true;
  } catch (e) {
    logError('startStepBackgroundSync', e);
    return false;
  }
}

/** Stops the background job (e.g. user turned steps off or removed the permission). */
export async function stopStepBackgroundSync(): Promise<void> {
  try {
    if (await TaskManager.isTaskRegisteredAsync(STEP_TASK)) {
      await BackgroundTask.unregisterTaskAsync(STEP_TASK);
    }
  } catch (e) {
    logError('stopStepBackgroundSync', e);
  }
}
