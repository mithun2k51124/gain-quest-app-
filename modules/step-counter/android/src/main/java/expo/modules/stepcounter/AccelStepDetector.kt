package expo.modules.stepcounter

import kotlin.math.sqrt

/**
 * Detects walking steps from raw accelerometer samples (for phones with no step chip).
 *
 * Each step shows up as a bump in the acceleration size. We take out gravity with a slow
 * running average, smooth the rest a little, and count a step at each peak above a threshold.
 * To avoid counting bumps (phone put on a table, a car ride), steps only count once a few
 * of them come in a walking rhythm (0.25 s - 2 s apart).
 */
class AccelStepDetector(private val onSteps: (Int) -> Unit) {
  private var gravity = 9.81f
  private var smooth = 0f
  private var prev = 0f
  private var armed = true
  private var lastStepNs = 0L
  private var walking = false
  private var pending = 0
  private var started = false

  fun onSample(x: Float, y: Float, z: Float, tNs: Long) {
    val mag = sqrt(x * x + y * y + z * z)
    if (!started) {
      gravity = mag
      started = true
    }
    gravity += GRAVITY_ALPHA * (mag - gravity)
    val linear = mag - gravity
    smooth += SMOOTH_ALPHA * (linear - smooth)

    // Re-arm once the signal falls back down, so one bump can't count twice
    if (smooth < RESET_LEVEL) armed = true

    val isPeak = armed && prev > PEAK_LEVEL && smooth < prev
    prev = smooth
    if (!isPeak) return
    armed = false

    val dtMs = if (lastStepNs == 0L) Long.MAX_VALUE else (tNs - lastStepNs) / 1_000_000
    if (dtMs < MIN_STEP_MS) return // too fast to be a step: part of the same bump
    lastStepNs = tNs

    if (dtMs > MAX_STEP_MS) {
      // Rhythm lost (stopped walking): start collecting again
      walking = false
      pending = 1
      return
    }
    if (walking) {
      onSteps(1)
    } else {
      pending++
      if (pending >= RHYTHM_STEPS) {
        walking = true
        onSteps(pending) // the steps that proved we're walking count too
        pending = 0
      }
    }
  }

  companion object {
    private const val GRAVITY_ALPHA = 0.02f // ~1 s at 50 Hz
    private const val SMOOTH_ALPHA = 0.3f
    private const val PEAK_LEVEL = 1.1f     // m/s² above gravity
    private const val RESET_LEVEL = 0.3f
    private const val MIN_STEP_MS = 250L
    private const val MAX_STEP_MS = 2000L
    private const val RHYTHM_STEPS = 4
  }
}
