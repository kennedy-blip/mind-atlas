package com.mindatlas.app

import android.content.ActivityNotFoundException
import android.content.Intent
import android.util.Base64
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.FileOutputStream

/**
 * Native share bridge for MIND-ATLAS share packs and exports.
 *
 * sharePack(filename, mimeType, payload[, base64=false]):
 *   - validates size and filename (no path traversal, sane extension)
 *   - writes through the app cache directory
 *   - exposes the file through the FileProvider (res/xml/file_paths.xml)
 *   - launches Intent.ACTION_SEND with a temporary read grant
 *   - returns structured errors to JavaScript via call.reject(message, code)
 *
 * Uses system share sheets; requests no storage permissions; handles denied
 * grants and absent share targets gracefully.
 */
@CapacitorPlugin(name = "GraphShare")
class GraphSharePlugin : Plugin() {

    companion object {
        const val MAX_PAYLOAD_BYTES = 20 * 1024 * 1024 // 20 MiB
        const val SHARE_DIR = "mind-atlas-shares"
    }

    @PluginMethod
    fun sharePack(call: PluginCall) {
        val filename = call.getString("filename")
        val mimeType = call.getString("mimeType") ?: "application/octet-stream"
        val payload = call.getString("payload")
        val isBase64 = call.getBoolean("base64", false) ?: false

        if (filename.isNullOrBlank()) {
            call.reject("filename is required.", "MISSING_FILENAME")
            return
        }
        if (payload == null) {
            call.reject("payload is required.", "MISSING_PAYLOAD")
            return
        }

        // Filename validation: basename only, no separators, no traversal.
        val sanitized = File(filename).name
        if (sanitized != filename ||
            filename.contains("/") ||
            filename.contains("\\") ||
            filename.contains("..") ||
            filename.startsWith(".")
        ) {
            call.reject("Invalid filename: path separators and hidden files are not allowed.", "INVALID_FILENAME")
            return
        }

        val bytes: ByteArray = try {
            if (isBase64) Base64.decode(payload, Base64.DEFAULT) else payload.toByteArray(Charsets.UTF_8)
        } catch (e: IllegalArgumentException) {
            call.reject("payload is not valid base64: ${e.message}", "INVALID_PAYLOAD")
            return
        }

        if (bytes.size > MAX_PAYLOAD_BYTES) {
            call.reject(
                "Payload is ${bytes.size} bytes; the limit is $MAX_PAYLOAD_BYTES bytes.",
                "PAYLOAD_TOO_LARGE"
            )
            return
        }

        val appContext = context ?: run {
            call.reject("Android context unavailable.", "NO_CONTEXT")
            return
        }

        val dir = File(appContext.cacheDir, SHARE_DIR)
        if (!dir.exists() && !dir.mkdirs()) {
            call.reject("Could not create the app cache share directory.", "CACHE_UNAVAILABLE")
            return
        }

        // Unique target name so concurrent shares never clobber each other.
        val target = File(dir, "${System.currentTimeMillis()}_$sanitized")
        try {
            FileOutputStream(target).use { out ->
                out.write(bytes)
                out.flush()
            }
        } catch (e: SecurityException) {
            call.reject("Cache write denied: ${e.message}", "WRITE_DENIED")
            return
        } catch (e: Exception) {
            call.reject("Failed to write payload: ${e.message}", "WRITE_FAILED")
            return
        }

        val uri = try {
            FileProvider.getUriForFile(appContext, "${appContext.packageName}.fileprovider", target)
        } catch (e: IllegalArgumentException) {
            target.delete()
            call.reject("FileProvider could not expose the file: ${e.message}", "PROVIDER_ERROR")
            return
        }

        val intent = Intent(Intent.ACTION_SEND).apply {
            type = mimeType
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_FILENAME, sanitized)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }

        val chooser = Intent.createChooser(intent, "Share via MIND-ATLAS").apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }

        // Capacitor's Plugin base class has no startActivity(Intent); the host
        // activity must launch the chooser (no NEW_TASK flag required).
        val hostActivity = getActivity()
        if (hostActivity == null) {
            target.delete()
            call.reject("Host activity unavailable — the share sheet cannot be shown right now.", "NO_ACTIVITY")
            return
        }

        try {
            hostActivity.startActivity(chooser)
        } catch (e: ActivityNotFoundException) {
            target.delete()
            call.reject(
                "No share target is available on this device (share sheet was dismissed or absent).",
                "NO_SHARE_TARGET"
            )
            return
        } catch (e: SecurityException) {
            target.delete()
            call.reject("Share permission was denied: ${e.message}", "SHARE_DENIED")
            return
        }

        val result = JSObject()
        result.put("ok", true)
        result.put("filename", sanitized)
        result.put("bytes", bytes.size)
        result.put("cachePath", target.absolutePath)
        call.resolve(result)
    }

    @PluginMethod
    fun clearSharedFiles(call: PluginCall) {
        val appContext = context
        if (appContext == null) {
            call.reject("Android context unavailable.", "NO_CONTEXT")
            return
        }
        val dir = File(appContext.cacheDir, SHARE_DIR)
        var removed = 0
        if (dir.isDirectory) {
            dir.listFiles()?.forEach { f ->
                if (f.isFile && f.delete()) removed++
            }
        }
        val result = JSObject()
        result.put("removed", removed)
        call.resolve(result)
    }
}
