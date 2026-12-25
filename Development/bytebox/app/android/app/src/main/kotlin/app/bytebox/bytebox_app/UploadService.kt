package app.bytebox.bytebox_app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Foreground service that keeps chat/channel uploads alive when the app is
 * backgrounded and shows a live progress notification (Telegram-style). It owns
 * only the notification — the actual bytes are still uploaded by the Dart
 * isolate, which the foreground service keeps from being killed. Driven from
 * Dart via the "bytebox/upload_service" MethodChannel (see MainActivity).
 */
class UploadService : Service() {
    companion object {
        const val CHANNEL_ID = "bytebox_uploads"
        const val NOTIF_ID = 4201
        const val ACTION_START = "app.bytebox.upload.START"
        const val ACTION_UPDATE = "app.bytebox.upload.UPDATE"
        const val ACTION_STOP = "app.bytebox.upload.STOP"
    }

    private var started = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            started = false
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        val title = intent?.getStringExtra("title") ?: "Uploading…"
        val progress = intent?.getIntExtra("progress", -1) ?: -1
        val indeterminate = intent?.getBooleanExtra("indeterminate", false) ?: false
        val notif = buildNotification(title, progress, indeterminate)
        if (!started) {
            // First call must foreground within 5s of startForegroundService.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(NOTIF_ID, notif)
            }
            started = true
        } else {
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIF_ID, notif)
        }
        return START_STICKY
    }

    private fun buildNotification(title: String, progress: Int, indeterminate: Boolean): Notification {
        ensureChannel()
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val pi = launch?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        val b = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("ByteBox")
            .setContentText(title)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
        if (pi != null) b.setContentIntent(pi)
        when {
            indeterminate -> b.setProgress(0, 0, true)
            progress in 0..100 -> b.setProgress(100, progress, false)
        }
        return b.build()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                val ch = NotificationChannel(CHANNEL_ID, "Uploads", NotificationManager.IMPORTANCE_LOW).apply {
                    setShowBadge(false)
                    description = "Shows progress while files upload"
                }
                nm.createNotificationChannel(ch)
            }
        }
    }
}
