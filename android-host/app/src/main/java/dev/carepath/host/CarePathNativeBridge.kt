package dev.carepath.host

import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Native Kotlin bridge injected into CarePath's WebView to satisfy the exact
 * contracts defined in `apps/portal/src/lib/positioning/nativeAndroidBridge.ts`:
 *   - `window.__carepathArCore`
 *   - `window.__carepathMlKitOcr`
 *
 * Strictly zero mock/fabricated poses or text: returns null / "unavailable"
 * until real ARCore / ML Kit callbacks deliver data.
 */
class CarePathArCoreBridge(
    private val onStart: () -> Boolean,
    private val onPause: () -> Unit,
    private val onResume: () -> Boolean,
    private val onReset: () -> Unit,
    private val onDispose: () -> Unit,
) {
    private val arSupported = AtomicBoolean(false)
    private val latestPoseJson = AtomicReference<String?>(null)

    fun setSupported(supported: Boolean) {
        arSupported.set(supported)
    }

    fun publishPose(
        trackingState: String,
        translationM: FloatArray?,
        orientationQuat: FloatArray?,
        confidence: Float,
        timestampMs: Long,
    ) {
        val obj = JSONObject()
        obj.put("trackingState", trackingState)
        obj.put("confidence", confidence.toDouble().coerceIn(0.0, 1.0))
        obj.put("timestampMs", timestampMs)
        if (translationM != null && translationM.size == 3) {
            obj.put("translationM", JSONArray(translationM.map { it.toDouble() }))
        }
        if (orientationQuat != null && orientationQuat.size == 4) {
            obj.put("orientationQuat", JSONArray(orientationQuat.map { it.toDouble() }))
        }
        latestPoseJson.set(obj.toString())
    }

    @JavascriptInterface
    fun isAvailable(): Boolean = arSupported.get()

    @JavascriptInterface
    fun startSession(): Boolean = if (arSupported.get()) onStart() else false

    @JavascriptInterface
    fun pauseSession() = onPause()

    @JavascriptInterface
    fun resumeSession(): Boolean = if (arSupported.get()) onResume() else false

    @JavascriptInterface
    fun resetSession() = onReset()

    @JavascriptInterface
    fun disposeSession() = onDispose()

    @JavascriptInterface
    fun getLatestPoseJson(): String? = latestPoseJson.get()
}

class CarePathMlKitOcrBridge(
    private val onStartScan: () -> Boolean,
    private val onStopScan: () -> Unit,
) {
    private val available = AtomicBoolean(true)
    private val latestOcrJson = AtomicReference<String?>(null)

    fun publishOcr(
        rawText: String,
        confidence: Float,
        frameWidth: Int,
        frameHeight: Int,
        hasValidCameraPose: Boolean,
        timestampMs: Long,
    ) {
        if (rawText.isBlank()) return
        val obj = JSONObject()
        obj.put("rawText", rawText.trim())
        obj.put("confidence", confidence.toDouble().coerceIn(0.0, 1.0))
        obj.put("frameWidth", frameWidth)
        obj.put("frameHeight", frameHeight)
        obj.put("hasValidCameraPose", hasValidCameraPose)
        obj.put("timestampMs", timestampMs)
        latestOcrJson.set(obj.toString())
    }

    @JavascriptInterface
    fun isAvailable(): Boolean = available.get()

    @JavascriptInterface
    fun startScan(): Boolean = onStartScan()

    @JavascriptInterface
    fun stopScan() = onStopScan()

    @JavascriptInterface
    fun getLatestOcrJson(): String? = latestOcrJson.get()
}
