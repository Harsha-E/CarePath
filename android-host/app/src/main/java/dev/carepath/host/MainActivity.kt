package dev.carepath.host

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.os.Bundle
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
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var arSession: Session? = null
    private val scanningActive = AtomicBoolean(false)
    private val lastQrEmitMs = AtomicLong(0L)
    private var lastQrCode: String? = null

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
                    when (message.data) {
                        "pose" -> replyProxy.postMessage(arBridge.getLatestPoseJson() ?: "null")
                        "ocr" -> replyProxy.postMessage(ocrBridge.getLatestOcrJson() ?: "null")
                    }
                }
            }
        }
        setContentView(webView)

        val availability = ArCoreApk.getInstance().checkAvailability(this)
        arBridge.setSupported(availability.isSupported)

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
        val ts = System.currentTimeMillis()
        val isTracking = camera.trackingState == TrackingState.TRACKING

        arBridge.publishPose(
            trackingState = when (camera.trackingState) {
                TrackingState.TRACKING -> "tracking"
                TrackingState.PAUSED -> "paused"
                else -> "lost"
            },
            translationM = if (isTracking) camera.pose.translation else null,
            orientationQuat = if (isTracking) camera.pose.rotationQuaternion else null,
            confidence = if (isTracking) 0.85f else 0f,
            timestampMs = ts,
        )

        if (!scanningActive.get()) return
        val mediaImage = try { frame.acquireCameraImage() } catch (_: Exception) { return }
        try {
            val input = InputImage.fromMediaImage(mediaImage, 90)
            // 1. Automatic QR anchor detection (suppress duplicate scans within 3s)
            qrScanner.process(input)
                .addOnSuccessListener { barcodes ->
                    val qr = barcodes.firstOrNull { it.format == Barcode.FORMAT_QR_CODE }?.rawValue ?: return@addOnSuccessListener
                    val now = System.currentTimeMillis()
                    if (qr == lastQrCode && now - lastQrEmitMs.get() < 3000L) return@addOnSuccessListener
                    lastQrCode = qr
                    lastQrEmitMs.set(now)
                    runOnUiThread {
                        webView.evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('carepath:qr', { detail: ${org.json.JSONObject.quote(qr)} }));",
                            null
                        )
                    }
                }
            // 2. On-device room-sign OCR (never fabricates exact pose without ARCore tracking)
            textRecognizer.process(input)
                .addOnSuccessListener { result ->
                    if (result.text.isNotBlank()) {
                        ocrBridge.publishOcr(
                            rawText = result.text,
                            confidence = 0.72f,
                            frameWidth = mediaImage.width,
                            frameHeight = mediaImage.height,
                            hasValidCameraPose = isTracking,
                            timestampMs = System.currentTimeMillis(),
                        )
                    }
                }
        } finally {
            mediaImage.close()
        }
    }

    override fun onPause() {
        super.onPause()
        arSession?.pause()
    }

    override fun onResume() {
        super.onResume()
        resumeArSession()
    }

    override fun onDestroy() {
        super.onDestroy()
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
