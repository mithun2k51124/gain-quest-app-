package expo.modules.stepcounter

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * Counts steps with the accelerometer, for phones that have no step chip.
 *
 * Android only lets an app keep reading a sensor in the background from a foreground
 * service, and every foreground service must show a notification. It's made as quiet as
 * possible: lowest importance, no sound, no pop-up.
 *
 * The running total is kept in SharedPreferences ("accel_total"); the app reads it and
 * works out the new steps the same way it does for the step chip.
 */
class StepService : Service(), SensorEventListener {
  private var sensorManager: SensorManager? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private val detector = AccelStepDetector { n -> addSteps(n) }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    startInForeground()
    val sm = getSystemService(Context.SENSOR_SERVICE) as SensorManager
    sensorManager = sm

    // A "wake-up" accelerometer wakes the phone when its buffer fills, so steps aren't lost
    // with the screen off. Without one we have to keep the CPU awake ourselves.
    val wakeup = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER, true)
    val sensor = wakeup ?: sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
    if (sensor == null) {
      stopSelf()
      return
    }
    if (wakeup == null) {
      val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
      wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "GainQuest:steps").apply {
        setReferenceCounted(false)
        acquire()
      }
    }
    // ~50 samples a second, delivered in batches of up to 10 s so the CPU can sleep in between
    sm.registerListener(this, sensor, SAMPLE_US, MAX_LATENCY_US)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // Android restarts the service by itself if it has to stop it
    return START_STICKY
  }

  override fun onDestroy() {
    sensorManager?.unregisterListener(this)
    wakeLock?.let { if (it.isHeld) it.release() }
    super.onDestroy()
  }

  override fun onSensorChanged(event: SensorEvent) {
    detector.onSample(event.values[0], event.values[1], event.values[2], event.timestamp)
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

  private fun addSteps(n: Int) {
    val p = prefs(this)
    p.edit().putLong(KEY_TOTAL, p.getLong(KEY_TOTAL, 0L) + n).apply()
  }

  private fun startInForeground() {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val ch = NotificationChannel(CHANNEL_ID, "Step counting", NotificationManager.IMPORTANCE_MIN).apply {
        description = "Shown while GainQuest counts your steps"
        setShowBadge(false)
        setSound(null, null)
        enableVibration(false)
      }
      nm.createNotificationChannel(ch)
    }

    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val tap = launch?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val iconId = resources.getIdentifier("notification_icon", "drawable", packageName)
      .takeIf { it != 0 } ?: applicationInfo.icon

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this).setPriority(Notification.PRIORITY_MIN)
    }
    val notification = builder
      .setContentTitle("Counting your steps")
      .setContentText("Tap to open GainQuest")
      .setSmallIcon(iconId)
      .setOngoing(true)
      .setShowWhen(false)
      .apply { if (tap != null) setContentIntent(tap) }
      .build()

    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  companion object {
    const val PREFS = "gainquest_steps"
    const val KEY_TOTAL = "accel_total"
    const val KEY_ENABLED = "accel_enabled"
    private const val CHANNEL_ID = "gainquest_steps"
    private const val NOTIFICATION_ID = 4711
    private const val SAMPLE_US = 20_000          // 50 Hz
    private const val MAX_LATENCY_US = 10_000_000 // 10 s batches

    fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Starts the service if step counting with the accelerometer is turned on. */
    fun startIfEnabled(c: Context): Boolean {
      if (!prefs(c).getBoolean(KEY_ENABLED, false)) return false
      return try {
        val i = Intent(c, StepService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) c.startForegroundService(i) else c.startService(i)
        true
      } catch (e: Exception) {
        // e.g. Android 12+ refusing a start from the background: it starts next time the app opens
        false
      }
    }
  }
}
