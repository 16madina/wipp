package expo.modules.wipptouchnative

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.SystemClock
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.max
import kotlin.math.sqrt

/**
 * WIPP Touch, no Bluetooth: SensorManager (linear acceleration) detects the physical bump.
 * Android ↔ Android UWB ranging (androidx.core.uwb) when BOTH phones have UWB switched on;
 * otherwise bump matching + mutual confirmation (and the QR fallback).
 */
class WippTouchNativeModule : Module() {
  private var sensorManager: SensorManager? = null
  private var listener: SensorEventListener? = null
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
  private var ranger: Any? = null // UwbRanger, typed loosely so API < 31 never loads the class

  private fun uwbHardware(ctx: Context?): Boolean =
    Build.VERSION.SDK_INT >= 31 && ctx?.packageManager?.hasSystemFeature("android.hardware.uwb") == true

  private fun uwbPermissionGranted(ctx: Context?): Boolean =
    ctx != null && Build.VERSION.SDK_INT >= 31 &&
      ctx.checkSelfPermission("android.permission.UWB_RANGING") == PackageManager.PERMISSION_GRANTED

  private fun rangerOrNull(): UwbRanger? {
    if (Build.VERSION.SDK_INT < 31) return null
    val ctx = appContext.reactContext ?: return null
    if (!uwbHardware(ctx)) return null
    val existing = ranger as? UwbRanger
    if (existing != null) return existing
    val created = UwbRanger(ctx) { name, body -> sendEvent(name, body) }
    ranger = created
    return created
  }

  override fun definition() = ModuleDefinition {
    Name("WippTouchNative")

    // Event app icons: « .WippIcon_<key> » launcher aliases declared in the manifest (one enabled at a time).
    AsyncFunction("setAppIcon") { key: String? ->
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      val aliases = iconAliases(ctx)
      val wanted = ctx.packageName + ".WippIcon_" + (key ?: "default")
      if (aliases.none { it == wanted }) return@AsyncFunction false
      val pm = ctx.packageManager
      // Enable the new entry first, so the launcher never sees the app without one.
      pm.setComponentEnabledSetting(ComponentName(ctx.packageName, wanted), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)
      for (a in aliases) {
        if (a != wanted) pm.setComponentEnabledSetting(ComponentName(ctx.packageName, a), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP)
      }
      true
    }

    AsyncFunction("getAppIcon") {
      val ctx = appContext.reactContext ?: return@AsyncFunction "default"
      val pm = ctx.packageManager
      val on = iconAliases(ctx).firstOrNull {
        val st = pm.getComponentEnabledSetting(ComponentName(ctx.packageName, it))
        st == PackageManager.COMPONENT_ENABLED_STATE_ENABLED || (st == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && it.endsWith(".WippIcon_default"))
      }
      on?.substringAfter(".WippIcon_") ?: "default"
    }
    Events("onBump", "onUwbDistance", "onUwbState")

    Function("getCapabilities") {
      val ctx = appContext.reactContext
      val sm = ctx?.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
      val motion = sm?.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION) != null ||
        sm?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) != null
      val hw = uwbHardware(ctx)
      mapOf(
        "platform" to "android",
        "motion" to motion,
        // "uwb" = really usable now is decided by uwbAvailable() (toggle + permission) in JS.
        "uwb" to false,
        "uwbKind" to null,
        "uwbHardware" to hw,
        "uwbCapable" to hw,
      )
    }

    Function("startBumpDetection") { thresholdG: Double, maxDurMs: Double ->
      stopSensors()
      val ctx = appContext.reactContext ?: return@Function false
      val sm = ctx.getSystemService(Context.SENSOR_SERVICE) as? SensorManager ?: return@Function false
      // Raw accelerometer first: the "linear acceleration" virtual sensor is smoothed by the maker
      // (Samsung: a light tap came out as a weak 0.8 g spread over 130 ms, often missed).
      val raw = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
      val sensor = raw ?: sm.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION) ?: return@Function false
      val removeGravity = raw != null
      var lastNs = 0L
      val detector = BumpDetector(thresholdG, maxDurMs)
      val gravity = DoubleArray(3)
      var gravityInit = false
      val l = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
          var x = event.values[0].toDouble()
          var y = event.values[1].toDouble()
          var z = event.values[2].toDouble()
          if (removeGravity) {
            if (!gravityInit) {
              gravity[0] = x; gravity[1] = y; gravity[2] = z; gravityInit = true
              return
            }
            // Time-based low-pass (≈ 0.3 s) so the gravity estimate does not follow — and erase — a 20-40 ms tap.
            val dt = if (lastNs > 0) ((event.timestamp - lastNs) / 1e9).coerceIn(0.0005, 0.05) else 0.005
            val k = 0.3 / (0.3 + dt)
            gravity[0] = k * gravity[0] + (1 - k) * x
            gravity[1] = k * gravity[1] + (1 - k) * y
            gravity[2] = k * gravity[2] + (1 - k) * z
            x -= gravity[0]; y -= gravity[1]; z -= gravity[2]
          }
          lastNs = event.timestamp
          val mag = sqrt(x * x + y * y + z * z) / SensorManager.GRAVITY_EARTH
          // event.timestamp is elapsedRealtimeNanos: convert to wall-clock ms.
          val wallMs = System.currentTimeMillis() - (SystemClock.elapsedRealtimeNanos() - event.timestamp) / 1_000_000.0
          detector.feed(mag, wallMs)?.let { sendEvent("onBump", it) }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
      }
      sm.registerListener(l, sensor, SensorManager.SENSOR_DELAY_FASTEST)
      sensorManager = sm
      listener = l
      true
    }

    Function("stopBumpDetection") { stopSensors() }

    /** true only if the UWB radio is on and UWB_RANGING is granted. */
    AsyncFunction("uwbAvailable") { promise: Promise ->
      val r = rangerOrNull()
      if (r == null || !uwbPermissionGranted(appContext.reactContext)) {
        promise.resolve(false)
        return@AsyncFunction
      }
      scope.launch {
        val ok = try { r.isAvailable() } catch (e: Exception) { false }
        promise.resolve(ok)
      }
    }

    AsyncFunction("uwbPrepare") { role: String, promise: Promise ->
      val r = rangerOrNull()
      if (r == null || !uwbPermissionGranted(appContext.reactContext)) {
        promise.resolve(null)
        return@AsyncFunction
      }
      scope.launch {
        val token = try { r.prepare(role) } catch (e: Exception) { null }
        promise.resolve(token)
      }
    }

    Function("uwbStart") { peerTokenB64: String ->
      rangerOrNull()?.start(peerTokenB64) ?: false
    }

    Function("uwbStop") {
      (ranger as? UwbRanger)?.stop()
    }

    Function("uwbPermission") {
      val ctx = appContext.reactContext
      if (!uwbHardware(ctx)) "unsupported" else if (uwbPermissionGranted(ctx)) "granted" else "unknown"
    }

    AsyncFunction("uwbProbe") { promise: Promise ->
      val ctx = appContext.reactContext
      promise.resolve(if (!uwbHardware(ctx)) "unsupported" else if (uwbPermissionGranted(ctx)) "granted" else "denied")
    }

    OnDestroy {
      stopSensors()
      (ranger as? UwbRanger)?.destroy()
      ranger = null
      scope.cancel()
    }
  }

  private fun stopSensors() {
    listener?.let { sensorManager?.unregisterListener(it) }
    listener = null
    sensorManager = null
  }
}

/** Short sharp impact detector. A touch is a brief spike; shaking (several spikes) is ignored. */
class BumpDetector(thresholdG: Double, maxDurMs: Double) {
  private val threshold = max(0.5, thresholdG)
  private val maxDur = max(40.0, maxDurMs)
  private var inPeak = false
  private var startMs = 0.0
  private var peak = 0.0
  private var peakAt = 0.0
  private var energy = 0.0
  private var quiet = 0
  private var lastMs = 0.0
  private var lastFired = 0.0
  private val recent = ArrayList<Double>()

  fun feed(mag: Double, atMs: Double): Map<String, Any>? {
    val dt = if (lastMs > 0) minOf(50.0, atMs - lastMs) else 10.0
    lastMs = atMs
    if (!inPeak) {
      if (mag >= threshold) {
        inPeak = true
        startMs = atMs
        peak = mag
        peakAt = atMs
        energy = mag * mag * dt
        quiet = 0
      }
      return null
    }
    energy += mag * mag * dt
    if (mag > peak) { peak = mag; peakAt = atMs }
    if (mag < threshold * 0.5) quiet++ else quiet = 0
    val dur = atMs - startMs
    if (quiet < 2 && dur < 600) return null
    inPeak = false
    recent.removeAll { atMs - it >= 1500 }
    recent.add(peakAt)
    // Real shaking = many spikes in a row (more than 6 in 1.5 s); a person tapping again a few times is fine.
    if (dur > maxDur || recent.size > 6 || peakAt - lastFired < 350) return null
    lastFired = peakAt
    return mapOf("at" to peakAt, "peak" to peak, "durMs" to dur, "energy" to energy / 1000.0)
  }
}

/** Names of the launcher aliases of the event icons (empty in a build made before they existed). */
@Suppress("DEPRECATION")
private fun iconAliases(ctx: Context): List<String> = try {
  val flags = PackageManager.GET_ACTIVITIES or PackageManager.MATCH_DISABLED_COMPONENTS
  ctx.packageManager.getPackageInfo(ctx.packageName, flags).activities
    ?.map { it.name }
    ?.filter { it.startsWith(ctx.packageName + ".WippIcon_") }
    ?: emptyList()
} catch (_: Throwable) {
  emptyList()
}
