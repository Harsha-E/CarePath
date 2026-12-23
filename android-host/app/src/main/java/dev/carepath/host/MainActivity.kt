package dev.carepath.host

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Bundle
import android.os.SystemClock
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Config
import com.google.ar.core.Session
import com.google.ar.core.TrackingState
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * CarePath Native Android Host Activity.
 *
 * Hosts the existing CarePath visitor PWA in a WebView while exposing real
 * on-device ARCore motion tracking, ML Kit Text Recognition (room signs), and
 * ML Kit Barcode Scanning (automatic QR relocalization with duplicate suppression).
 *
 * NOTE: Requires Android SDK / Gradle and a physical ARCore-capable device to
 * compile and validate on hardware.
 */
class MainActivity : AppCompatActivity(), SensorEventListener {

    private lateinit var webView: WebView
    private var arSession: Session? = null
    private val scanningActive = AtomicBoolean(false)
    private val lastQrEmitMs = AtomicLong(0L)
    private var lastQrCode: String? = null

    // Hardware barometer (optional — null on devices without TYPE_PRESSURE)
    private var sensorManager: SensorManager? = null
    private var pressureSensor: Sensor? = null
    private val lastBaroEmitMs = AtomicLong(0L)

    // ARCore vertical pose baseline (reset on tracking loss, pause, or session recreation)
    private var arBaselineY: Float? = null
    private val lastArEmitMs = AtomicLong(0L)
    private val lastOcrEmitMs = AtomicLong(0L)
    private var lastOcrText: String? = null

    // Validated portal-to-native session identity (set via origin-pinned __carepathNativeChannel)
    private data class ActiveSessionIdentity(
        val facilityId: String,
        val bundleVersionId: String,
        val sessionId: String,
    )
    private val activeIdentity = java.util.concurrent.atomic.AtomicReference<ActiveSessionIdentity?>(null)
    private val qrSeq = AtomicLong(0L)
    private val baroSeq = AtomicLong(0L)
    private val arSeq = AtomicLong(0L)
    private val ocrSeq = AtomicLong(0L)

    private fun stampEnvelope(json: org.json.JSONObject, ts: Long, seq: Long): Boolean {
        val id = activeIdentity.get() ?: return false
        json.put("facilityId", id.facilityId)
        json.put("bundleVersionId", id.bundleVersionId)
        json.put("sessionId", id.sessionId)
        json.put("timestampMs", ts)
        json.put("seq", seq)
        return true
    }

    private val textRecognizer by lazy { TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS) }
    private val qrScanner by lazy { BarcodeScanning.getClient() }

    private val arBridge = CarePathArCoreBridge(
        onStart = { startArSessionIfPermitted() },
        onPause = { arSession?.pause() },
        onResume = { resumeArSession() },
        onReset = {
            arSession?.close()
            arSession = null
            startArSessionIfPermitted()
        },
        onDispose = {
            arSession?.close()
            arSession = null
        },
    )

    private val ocrBridge = CarePathMlKitOcrBridge(
        onStartScan = {
            scanningActive.set(true)
            true
        },
        onStopScan = {
            scanningActive.set(false)
        },
    )

    private val cameraPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) {
                startArSessionIfPermitted()
            }
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WebView.setWebContentsDebuggingEnabled(false)
        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: android.webkit.WebResourceRequest?
                ): Boolean {
                    val host = request?.url?.host ?: return true
                    val scheme = request.url?.scheme ?: return true
                    return !(scheme == "https" && host == "care-path.pages.dev")
                }
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                // Origin-pinned channel: prevents third-party iframes/redirects from reaching native APIs
                WebViewCompat.addWebMessageListener(
                    this,
                    "__carepathNativeChannel",
                    setOf("https://care-path.pages.dev")
                ) { _, message, sourceOrigin, isMainFrame, replyProxy ->
                    if (!isMainFrame || sourceOrigin.toString() != "https://care-path.pages.dev") return@addWebMessageListener
                    val msg = message.data ?: return@addWebMessageListener
                    when {
                        msg == "pose" -> replyProxy.postMessage(arBridge.getLatestPoseJson() ?: "null")
                        msg == "ocr" -> replyProxy.postMessage(ocrBridge.getLatestOcrJson() ?: "null")
                        msg == "session:clear" -> {
                            activeIdentity.set(null)
                            arBaselineY = null
                        }
                        msg.startsWith("session:") -> {
                            try {
                                val obj = org.json.JSONObject(msg.removePrefix("session:"))
                                val fac = obj.optString("facilityId").trim()
                                val ver = obj.optString("bundleVersionId").trim()
                                val sid = obj.optString("sessionId").trim()
                                if (fac.isNotEmpty() && ver.isNotEmpty() && sid.isNotEmpty()) {
                                    activeIdentity.set(ActiveSessionIdentity(fac, ver, sid))
                                    arBaselineY = null
                                }
                            } catch (_: Exception) {
                                // Ignore malformed handshake payloads
                            }
                        }
                    }
                }
            }
        }
        setContentView(webView)

        val availability = ArCoreApk.getInstance().checkAvailability(this)
        arBridge.setSupported(availability.isSupported)

        // Probe optional hardware barometer without crashing when absent
        sensorManager = getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        pressureSensor = sensorManager?.getDefaultSensor(Sensor.TYPE_PRESSURE)

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
            != PackageManager.PERMISSION_GRANTED
        ) {
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        } else {
            startArSessionIfPermitted()
        }

        webView.loadUrl("https://care-path.pages.dev/?visit=1")
    }

    private fun startArSessionIfPermitted(): Boolean {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
            != PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return try {
            if (arSession == null) {
                val session = Session(this)
                val config = Config(session).apply {
                    focusMode = Config.FocusMode.AUTO
                    updateMode = Config.UpdateMode.LATEST_CAMERA_IMAGE
                }
                session.configure(config)
                arSession = session
            }
            arSession?.resume()
            true
        } catch (_: Exception) {
            arBridge.publishPose("unavailable", null, null, 0f, System.currentTimeMillis())
            false
        }
    }

    private fun resumeArSession(): Boolean {
        return try {
            arSession?.resume()
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Process an ARCore camera frame for 6-DoF pose, automatic QR detection (with
     * 3-second duplicate suppression), and throttled ML Kit room-sign OCR.
     */
    fun processArFrame() {
        val session = arSession ?: return
        val frame = try { session.update() } catch (_: Exception) { return }
        val camera = frame.camera
        val ts = SystemClock.elapsedRealtime()
        val isTracking = camera.trackingState == TrackingState.TRACKING

        // Reset vertical baseline immediately on tracking loss/pause so origin jumps never trigger floor changes
        val trackingLabel = when (camera.trackingState) {
            TrackingState.TRACKING -> "tracking"
            TrackingState.PAUSED -> "paused"
            else -> "lost"
        }
        val deltaZM: Float
        if (isTracking) {
            val curY = camera.pose.translation[1]
            val base = arBaselineY ?: curY.also { arBaselineY = it }
            deltaZM = curY - base
        } else {
            arBaselineY = null
            deltaZM = 0f
        }

        arBridge.publishPose(
            trackingState = trackingLabel,
            translationM = if (isTracking) camera.pose.translation else null,
            orientationQuat = if (isTracking) camera.pose.rotationQuaternion else null,
            confidence = if (isTracking) 0.85f else 0f,
            timestampMs = ts,
        )

        if (ts - lastArEmitMs.get() >= 450L) {
            lastArEmitMs.set(ts)
            val obj = org.json.JSONObject().apply {
                put("trackingState", trackingLabel)
                put("deltaZM", deltaZM.toDouble())
                put("frame", "arcore_world_y_up")
            }
            if (stampEnvelope(obj, ts, arSeq.incrementAndGet())) {
                val payload = obj.toString()
                runOnUiThread {
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('carepath:arcore', { detail: $payload }));",
                        null
                    )
                }
            }
        }

        if (!scanningActive.get()) return
        val mediaImage = try { frame.acquireCameraImage() } catch (_: Exception) { return }
        try {
            val input = InputImage.fromMediaImage(mediaImage, 90)
            // 1. Automatic QR anchor detection (suppress duplicate scans within 3s)
            qrScanner.process(input)
                .addOnSuccessListener { barcodes ->
                    val qr = barcodes.firstOrNull { it.format == Barcode.FORMAT_QR_CODE }?.rawValue ?: return@addOnSuccessListener
                    val now = SystemClock.elapsedRealtime()
                    if (qr == lastQrCode && now - lastQrEmitMs.get() < 3000L) return@addOnSuccessListener
                    lastQrCode = qr
                    lastQrEmitMs.set(now)
                    val obj = org.json.JSONObject().apply { put("rawValue", qr) }
                    if (stampEnvelope(obj, now, qrSeq.incrementAndGet())) {
                        val payload = obj.toString()
                        runOnUiThread {
                            webView.evaluateJavascript(
                                "window.dispatchEvent(new CustomEvent('carepath:qr', { detail: $payload }));",
                                null
                            )
                        }
                    }
                }
            // 2. On-device room-sign OCR (never fabricates exact pose without ARCore tracking)
            textRecognizer.process(input)
                .addOnSuccessListener { result ->
                    val txt = result.text.trim()
                    val now = SystemClock.elapsedRealtime()
                    if (txt.isNotEmpty() && (txt != lastOcrText || now - lastOcrEmitMs.get() >= 2500L)) {
                        lastOcrText = txt
                        lastOcrEmitMs.set(now)
                        ocrBridge.publishOcr(
                            rawText = txt,
                            confidence = 0.72f,
                            frameWidth = mediaImage.width,
                            frameHeight = mediaImage.height,
                            hasValidCameraPose = isTracking,
                            timestampMs = now,
                        )
                        val obj = org.json.JSONObject().apply {
                            put("rawText", txt)
                            put("confidence", 0.72)
                            put("hasValidCameraPose", isTracking)
                        }
                        if (stampEnvelope(obj, now, ocrSeq.incrementAndGet())) {
                            val payload = obj.toString()
                            runOnUiThread {
                                webView.evaluateJavascript(
                                    "window.dispatchEvent(new CustomEvent('carepath:ocr', { detail: $payload }));",
                                    null
                                )
                            }
                        }
                    }
                }
        } finally {
            mediaImage.close()
        }
    }

    override fun onSensorChanged(event: SensorEvent?) {
        if (event?.sensor?.type != Sensor.TYPE_PRESSURE) return
        val hpa = event.values.firstOrNull() ?: return
        if (!hpa.isFinite() || hpa < 300f || hpa > 1100f) return
        val now = SystemClock.elapsedRealtime()
        if (now - lastBaroEmitMs.get() < 450L) return
        lastBaroEmitMs.set(now)
        val obj = org.json.JSONObject().apply { put("pressureHpa", hpa.toDouble()) }
        if (stampEnvelope(obj, now, baroSeq.incrementAndGet())) {
            val payload = obj.toString()
            runOnUiThread {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('carepath:barometer', { detail: $payload }));",
                    null
                )
            }
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
        // Noise/baseline stability handled downstream by FloorIdentityEngine
    }

    override fun onPause() {
        super.onPause()
        sensorManager?.unregisterListener(this)
        arBaselineY = null
        arSession?.pause()
    }

    override fun onResume() {
        super.onResume()
        pressureSensor?.let { sensorManager?.registerListener(this, it, SensorManager.SENSOR_DELAY_NORMAL) }
        resumeArSession()
    }

    override fun onDestroy() {
        super.onDestroy()
        sensorManager?.unregisterListener(this)
        arBaselineY = null
        arSession?.close()
        arSession = null
        textRecognizer.close()
        qrScanner.close()
        if (this::webView.isInitialized) {
            webView.stopLoading()
            webView.destroy()
        }
    }
}
