package expo.modules.stepcounter

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Reads the phone's hardware step counter (Sensor.TYPE_STEP_COUNTER).
 *
 * The chip counts steps on its own, even with the app closed, and reports a
 * running total since the last reboot. We only read that total now and then;
 * the JS side stores the difference between reads.
 */
class StepCounterModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val sensorManager: SensorManager
    get() = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager

  override fun definition() = ModuleDefinition {
    Name("StepCounter")

    /** True if the phone has the low-power step chip. */
    Function("isStepCounterAvailable") {
      sensorManager.getDefaultSensor(Sensor.TYPE_STEP_COUNTER) != null
    }

    /** True if the phone has an accelerometer (used as fallback later). */
    Function("isAccelerometerAvailable") {
      sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) != null
    }

    /** How many times the phone has booted (Android 7+), or -1 if unknown. Changes on every reboot. */
    Function("getBootCount") {
      try {
        Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
      } catch (e: Exception) {
        -1
      }
    }

    /** Wall-clock time (ms) the phone last booted. */
    Function("getBootTimeMs") {
      (System.currentTimeMillis() - SystemClock.elapsedRealtime()).toDouble()
    }

    // ── Accelerometer fallback (phones with no step chip) ──────────────────────

    /** Turns accelerometer step counting on (remembered across reboots) and starts it. */
    Function("startAccelService") {
      StepService.prefs(context).edit().putBoolean(StepService.KEY_ENABLED, true).apply()
      StepService.startIfEnabled(context)
    }

    /** Turns accelerometer step counting off and stops it. */
    Function("stopAccelService") {
      StepService.prefs(context).edit().putBoolean(StepService.KEY_ENABLED, false).apply()
      context.stopService(Intent(context, StepService::class.java))
      true
    }

    /** Steps counted by the accelerometer service so far (only ever goes up). */
    Function("readAccelTotal") {
      StepService.prefs(context).getLong(StepService.KEY_TOTAL, 0L).toDouble()
    }

    /**
     * When the app was first installed on this phone (ms). Stays the same across updates;
     * changes on a reinstall or a new phone, which is how we spot restored data.
     */
    Function("getFirstInstallTime") {
      try {
        context.packageManager.getPackageInfo(context.packageName, 0).firstInstallTime.toDouble()
      } catch (e: Exception) {
        0.0
      }
    }

    /** Phone maker, lowercased (e.g. "xiaomi", "oppo", "samsung"). */
    Function("getManufacturer") {
      (Build.MANUFACTURER ?: "").lowercase()
    }

    /** True if the user has set GainQuest to "Unrestricted" / not battery optimised. */
    Function("isIgnoringBatteryOptimizations") {
      val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    /**
     * Opens the system battery-optimisation list so the user can pick GainQuest.
     * (We deliberately don't use the one-tap REQUEST_IGNORE_BATTERY_OPTIMIZATIONS popup:
     * Play restricts it.) Falls back to the app's own settings page.
     */
    Function("openBatterySettings") {
      startFirst(
        listOf(
          Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
          appDetailsIntent(),
        )
      )
    }

    /**
     * Opens the maker's "Autostart" / "Background launch" page on phones that have one
     * (Xiaomi, Oppo, Realme, Vivo, OnePlus, Huawei). Returns false if none could be opened.
     */
    Function("openAutostartSettings") {
      startFirst(AUTOSTART_COMPONENTS.map { (pkg, cls) ->
        Intent().setComponent(ComponentName(pkg, cls))
      })
    }

    /** Opens GainQuest's page in system settings (permissions, battery, ...). */
    Function("openAppSettings") {
      startFirst(listOf(appDetailsIntent()))
    }

    /**
     * Reads the chip's current total once. Resolves the total (steps since
     * reboot), or null if the chip didn't answer within timeoutMs.
     * Needs ACTIVITY_RECOGNITION permission on Android 10+, otherwise the
     * sensor never reports and this resolves null.
     */
    AsyncFunction("readStepTotal") { timeoutMs: Int, promise: Promise ->
      val sm = sensorManager
      val sensor = sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)
      if (sensor == null) {
        promise.resolve(null)
        return@AsyncFunction
      }

      val done = AtomicBoolean(false)
      val handler = Handler(Looper.getMainLooper())
      lateinit var listener: SensorEventListener

      val timeout = Runnable {
        if (done.compareAndSet(false, true)) {
          sm.unregisterListener(listener)
          promise.resolve(null)
        }
      }

      listener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
          if (done.compareAndSet(false, true)) {
            handler.removeCallbacks(timeout)
            sm.unregisterListener(this)
            promise.resolve(event.values[0].toDouble())
          }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
      }

      val registered = sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL, handler)
      if (!registered) {
        done.set(true)
        promise.resolve(null)
        return@AsyncFunction
      }
      handler.postDelayed(timeout, timeoutMs.toLong().coerceIn(500L, 15000L))
    }
  }

  private fun appDetailsIntent(): Intent =
    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))

  /** Tries each intent in turn; true once one opens. */
  private fun startFirst(intents: List<Intent>): Boolean {
    for (intent in intents) {
      try {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        return true
      } catch (e: Exception) {
        // Not on this phone / this Android version: try the next one
      }
    }
    return false
  }

  companion object {
    /** Known Autostart screens, by maker. They move between OS versions, so several per maker. */
    private val AUTOSTART_COMPONENTS = listOf(
      // Xiaomi / Redmi / POCO
      "com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity",
      // Oppo / Realme (ColorOS / realme UI)
      "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
      "com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity",
      "com.oppo.safe" to "com.oppo.safe.permission.startup.StartupAppListActivity",
      // Vivo / iQOO
      "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
      "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity",
      "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager",
      // OnePlus (older OxygenOS)
      "com.oneplus.security" to "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity",
      // Huawei / Honor
      "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
      "com.huawei.systemmanager" to "com.huawei.systemmanager.optimize.process.ProtectActivity",
    )
  }
}
