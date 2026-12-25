package app.bytebox.bytebox_app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File

class MainActivity : FlutterActivity() {
    private val channelName = "bytebox/shortcuts"
    private val mediaChannel = "bytebox/media_store"
    private val uploadChannel = "bytebox/upload_service"
    private val volumeChannel = "bytebox/volume"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Route the hardware volume keys to the MEDIA stream. Without this Android
        // sends them to the ringer unless audio already holds focus, which is why
        // the phone's volume buttons appeared not to affect the video player.
        volumeControlStream = AudioManager.STREAM_MUSIC
        createNotificationChannels()
    }

    /**
     * Creates the notification channels the server has been targeting for months.
     *
     * The backend sends `AndroidNotification.ChannelID = "posts"` on every
     * new-content push, but no build ever created that channel, so Android
     * dropped all of them into its auto-generated "Miscellaneous" category. That
     * left a user receiving dozens of notifications a day with exactly one
     * control: turn off everything, or uninstall. Splitting them into real
     * categories is what makes "mute the noisy one" possible, and it fixes every
     * already-deployed server rail without a server change, because these ids are
     * the ids the server already sends.
     *
     * Done natively in onCreate rather than from Dart on purpose. It has to run
     * before the first notification can arrive, which is well before the user
     * signs in and the Flutter side would get around to it, and it must not
     * depend on a plugin's platform resolver being available.
     *
     * Channel importance cannot be RAISED after creation (Android only lets the
     * user lower it), so changing a level later needs a new channel id.
     */
    private fun createNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channels = listOf(
            // New content in a followed channel: the rail the whole re-engagement
            // strategy runs on, so it peeks.
            Triple("posts", "New videos and posts", NotificationManager.IMPORTANCE_HIGH),
            // A person is waiting on the other end.
            Triple("chat", "Messages", NotificationManager.IMPORTANCE_HIGH),
            // Real but not urgent: sounds, does not take over the screen.
            Triple("social", "Social and rewards", NotificationManager.IMPORTANCE_DEFAULT),
            // Matters, never needs to interrupt.
            Triple("account", "Account and storage", NotificationManager.IMPORTANCE_LOW),
        )
        for ((id, name, importance) in channels) {
            if (nm.getNotificationChannel(id) != null) continue
            val ch = NotificationChannel(id, name, importance)
            ch.description = when (id) {
                "posts" -> "When channels you follow post something new."
                "chat" -> "Direct messages, replies and mentions."
                "social" -> "Contact requests, referrals, comments and coin activity."
                else -> "Storage warnings and account security."
            }
            ch.enableVibration(importance >= NotificationManager.IMPORTANCE_DEFAULT)
            nm.createNotificationChannel(ch)
        }
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val messenger = flutterEngine.dartExecutor.binaryMessenger
        MethodChannel(messenger, channelName).setMethodCallHandler { call, result ->
            when (call.method) {
                "pinChannel" -> {
                    val id = call.argument<String>("id")
                    val title = call.argument<String>("title") ?: "Channel"
                    if (id.isNullOrEmpty()) {
                        result.error("bad_args", "id is required", null)
                    } else {
                        result.success(pinChannel(id, title))
                    }
                }
                else -> result.notImplemented()
            }
        }

        // Publishes a finished download into public storage (visible in every file
        // manager, and in Gallery for media). See saveToDownloads.
        MethodChannel(messenger, mediaChannel).setMethodCallHandler { call, result ->
            when (call.method) {
                "saveToDownloads" -> {
                    val src = call.argument<String>("srcPath")
                    val name = call.argument<String>("name")
                    val mime = call.argument<String>("mime") ?: "application/octet-stream"
                    val kind = call.argument<String>("kind") ?: "other"
                    if (src.isNullOrEmpty() || name.isNullOrEmpty()) {
                        result.error("bad_args", "srcPath and name are required", null)
                    } else {
                        try {
                            result.success(saveToDownloads(src, name, mime, kind))
                        } catch (e: Exception) {
                            result.error("save_failed", e.message, null)
                        }
                    }
                }
                "openDownloaded" -> {
                    val uri = call.argument<String>("uri")
                    val mime = call.argument<String>("mime") ?: "*/*"
                    if (uri.isNullOrEmpty()) result.error("bad_args", "uri is required", null)
                    else result.success(openDownloaded(uri, mime))
                }
                else -> result.notImplemented()
            }
        }

        // Foreground upload service: start/update/stop the progress notification
        // so uploads keep running when the app is backgrounded.
        MethodChannel(messenger, uploadChannel).setMethodCallHandler { call, result ->
            when (call.method) {
                "start", "update" -> {
                    val i = Intent(this, UploadService::class.java).apply {
                        action = if (call.method == "start") UploadService.ACTION_START else UploadService.ACTION_UPDATE
                        putExtra("title", call.argument<String>("title") ?: "Uploading…")
                        putExtra("progress", call.argument<Int>("progress") ?: -1)
                        putExtra("indeterminate", call.argument<Boolean>("indeterminate") ?: false)
                    }
                    if (call.method == "start" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        startForegroundService(i)
                    } else {
                        startService(i)
                    }
                    result.success(true)
                }
                "stop" -> {
                    val i = Intent(this, UploadService::class.java).apply { action = UploadService.ACTION_STOP }
                    startService(i)
                    result.success(true)
                }
                else -> result.notImplemented()
            }
        }

        // System MEDIA volume, so the player's swipe gesture moves the SAME volume
        // the hardware buttons do (it used to set a separate in-app attenuation,
        // so the two never matched).
        MethodChannel(messenger, volumeChannel).setMethodCallHandler { call, result ->
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            when (call.method) {
                "get" -> result.success(if (max <= 0) 0.0 else am.getStreamVolume(AudioManager.STREAM_MUSIC).toDouble() / max)
                "set" -> {
                    val v = (call.argument<Double>("value") ?: 0.0).coerceIn(0.0, 1.0)
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(v * max).toInt(), 0)
                    result.success(true)
                }
                else -> result.notImplemented()
            }
        }
    }

    /// Copies a finished download from [srcPath] into a PUBLIC, file-manager-visible
    /// location and returns a human-readable path (e.g. "Download/ByteBox/report.pdf").
    /// Media kinds land in the gallery collections (so Photos + file managers both
    /// see them); everything else goes to Download/ByteBox. On API 29+ this uses
    /// MediaStore (no permission, scoped-storage-safe); on API <= 28 it writes to the
    /// legacy public dir and triggers a media scan.
    private fun saveToDownloads(srcPath: String, name: String, mime: String, kind: String): Map<String, String> {
        val src = File(srcPath)
        if (!src.exists()) throw IllegalStateException("source file missing")

        val collection: Uri
        val relDir: String
        val label: String
        when (kind) {
            "image" -> { collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI; relDir = Environment.DIRECTORY_DCIM + "/ByteBox"; label = "DCIM/ByteBox" }
            "video" -> { collection = MediaStore.Video.Media.EXTERNAL_CONTENT_URI; relDir = Environment.DIRECTORY_MOVIES + "/ByteBox"; label = "Movies/ByteBox" }
            "audio" -> { collection = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI; relDir = Environment.DIRECTORY_MUSIC + "/ByteBox"; label = "Music/ByteBox" }
            else -> { collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI; relDir = Environment.DIRECTORY_DOWNLOADS + "/ByteBox"; label = "Download/ByteBox" }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, mime)
                put(MediaStore.MediaColumns.RELATIVE_PATH, relDir)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val resolver = contentResolver
            val uri = resolver.insert(collection, values) ?: throw IllegalStateException("MediaStore insert failed")
            resolver.openOutputStream(uri).use { out ->
                if (out == null) throw IllegalStateException("could not open output stream")
                src.inputStream().use { it.copyTo(out) }
            }
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            return mapOf("uri" to uri.toString(), "label" to "$label/$name")
        }

        // API <= 28: legacy public directory + media scan so file managers see it.
        @Suppress("DEPRECATION")
        val baseDir = when (kind) {
            "image" -> Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DCIM)
            "video" -> Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES)
            "audio" -> Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC)
            else -> Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
        }
        val dir = File(baseDir, "ByteBox").apply { mkdirs() }
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        var dest = File(dir, name)
        var i = 1
        while (dest.exists()) { dest = File(dir, "$stem ($i)$ext"); i++ }
        src.copyTo(dest, overwrite = false)
        MediaScannerConnection.scanFile(this, arrayOf(dest.absolutePath), arrayOf(mime), null)
        // Legacy: hand back the real file path (opened via open_filex's FileProvider).
        return mapOf("uri" to dest.absolutePath, "label" to "$label/${dest.name}")
    }

    /// Opens a previously-saved download (content:// URI) with the right app via
    /// ACTION_VIEW. For an APK this launches the package installer.
    private fun openDownloaded(uriString: String, mime: String): Boolean {
        return try {
            val uri = Uri.parse(uriString)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
            true
        } catch (e: Exception) {
            false
        }
    }

    /// Requests a pinned home-screen shortcut that deep-links back to the channel.
    private fun pinChannel(id: String, title: String): Boolean {
        if (!ShortcutManagerCompat.isRequestPinShortcutSupported(this)) return false
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("bytebox://channel/$id")).setPackage(packageName)
        val shortcut = ShortcutInfoCompat.Builder(this, "channel_$id")
            .setShortLabel(title.ifEmpty { "Channel" })
            .setIcon(IconCompat.createWithResource(this, R.mipmap.ic_launcher))
            .setIntent(intent)
            .build()
        return ShortcutManagerCompat.requestPinShortcut(this, shortcut, null)
    }
}
