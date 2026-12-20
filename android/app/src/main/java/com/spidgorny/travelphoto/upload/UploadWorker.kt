package com.spidgorny.travelphoto.upload

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.exifinterface.media.ExifInterface
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.WorkerParameters
import com.spidgorny.travelphoto.data.ApiClient
import com.spidgorny.travelphoto.data.ApiException
import com.spidgorny.travelphoto.data.UploadInitRequest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class UploadWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val uriString = inputData.getString(KEY_URI) ?: return@withContext Result.failure()
        val baseUrl = inputData.getString(KEY_BASE_URL) ?: return@withContext Result.failure()
        val token = inputData.getString(KEY_TOKEN).orEmpty()
        val section = inputData.getString(KEY_SECTION) ?: return@withContext Result.failure()
        val uri = Uri.parse(uriString)
        val resolver = applicationContext.contentResolver
        val prefs = applicationContext.getSharedPreferences("travel_photo_uploads", Context.MODE_PRIVATE)
        val api = ApiClient(baseUrl, token)

        val displayName = queryDisplayName(resolver, uri)
            ?: uri.lastPathSegment?.substringAfterLast('/')
            ?: "upload-${System.currentTimeMillis()}.jpg"
        val totalSize = querySize(resolver, uri)
        if (totalSize <= 0L) {
            return@withContext Result.failure(
                Data.Builder().putString(KEY_ERROR, "Cannot determine file size for $displayName").build(),
            )
        }
        val takenAt = readExifDate(resolver, uri)
        val sessionKey = "session:${uriString}:$section:$totalSize:$displayName"

        try {
            var uploadId = prefs.getString(sessionKey, null)
            var offset = 0L
            if (uploadId != null) {
                try {
                    val status = api.getUploadStatus(uploadId)
                    if (status.sectionName.isNotBlank() && status.sectionName != section) {
                        uploadId = null
                    } else {
                        offset = status.receivedBytes
                    }
                } catch (error: ApiException) {
                    if (error.statusCode == 404 || error.statusCode == 410) {
                        uploadId = null
                    } else {
                        throw error
                    }
                }
            }
            if (uploadId == null) {
                val init = api.initUpload(
                    UploadInitRequest(
                        section = section,
                        fileName = displayName,
                        totalSize = totalSize,
                        takenAt = takenAt,
                    ),
                )
                uploadId = init.uploadId
                offset = init.offset
                prefs.edit().putString(sessionKey, uploadId).apply()
            }

            val chunkSize = 4 * 1024 * 1024
            while (offset < totalSize) {
                val chunk = readChunk(resolver, uri, offset, chunkSize)
                if (chunk.isEmpty()) {
                    return@withContext Result.retry()
                }
                try {
                    val response = api.appendUploadChunk(uploadId, offset, chunk)
                    offset = response.receivedBytes
                } catch (error: ApiException) {
                    if (error.statusCode == 409) {
                        val status = api.getUploadStatus(uploadId)
                        offset = status.receivedBytes
                    } else {
                        throw error
                    }
                }
                setProgress(
                    Data.Builder()
                        .putString(KEY_FILE_NAME, displayName)
                        .putLong(KEY_UPLOADED, offset)
                        .putLong(KEY_TOTAL, totalSize)
                        .build(),
                )
            }

            api.completeUpload(uploadId, section)
            prefs.edit().remove(sessionKey).apply()
            Result.success(Data.Builder().putString(KEY_FILE_NAME, displayName).build())
        } catch (error: ApiException) {
            if (error.statusCode in 400..499) {
                if (error.statusCode == 409) {
                    // Completed file with different content; do not silently overwrite.
                    prefs.edit().remove(sessionKey).apply()
                }
                Result.failure(
                    Data.Builder()
                        .putString(KEY_ERROR, error.message ?: "Upload failed")
                        .putString(KEY_FILE_NAME, displayName)
                        .build(),
                )
            } else {
                Result.retry()
            }
        } catch (_: IOException) {
            Result.retry()
        } catch (error: Exception) {
            Result.failure(
                Data.Builder()
                    .putString(KEY_ERROR, error.message ?: "Upload failed")
                    .putString(KEY_FILE_NAME, displayName)
                    .build(),
            )
        }
    }

    private fun queryDisplayName(resolver: android.content.ContentResolver, uri: Uri): String? {
        val attempts = listOf(
            arrayOf(OpenableColumns.DISPLAY_NAME),
            arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
            null,
        )
        for (projection in attempts) {
            try {
                resolver.query(uri, projection, null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val displayIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        val value = if (displayIndex >= 0) cursor.getString(displayIndex) else null
                        if (!value.isNullOrBlank()) return value
                    }
                }
            } catch (_: Exception) {
                // Try the next projection.
            }
        }
        return null
    }

    private fun querySize(resolver: android.content.ContentResolver, uri: Uri): Long {
        resolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val index = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (index >= 0 && !cursor.isNull(index)) return cursor.getLong(index)
            }
        }
        return runCatching {
            resolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: -1L
        }.getOrDefault(-1L)
    }

    private fun readExifDate(resolver: android.content.ContentResolver, uri: Uri): String? {
        return runCatching {
            resolver.openInputStream(uri)?.use { stream ->
                val exif = ExifInterface(stream)
                val raw = exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)
                    ?: exif.getAttribute(ExifInterface.TAG_DATETIME)
                    ?: return@use null
                val parsed = SimpleDateFormat("yyyy:MM:dd HH:mm:ss", Locale.US).parse(raw)
                if (parsed != null) {
                    SimpleDateFormat("yyyy-MM-dd", Locale.US).format(parsed)
                } else {
                    null
                }
            }
        }.getOrNull()
    }

    private fun readChunk(
        resolver: android.content.ContentResolver,
        uri: Uri,
        offset: Long,
        maxBytes: Int,
    ): ByteArray {
        resolver.openInputStream(uri)?.use { stream ->
            var skipped = 0L
            while (skipped < offset) {
                val result = stream.skip(offset - skipped)
                if (result <= 0) {
                    val one = stream.read()
                    if (one < 0) return ByteArray(0)
                    skipped += 1
                } else {
                    skipped += result
                }
            }
            val buffer = ByteArray(maxBytes)
            var total = 0
            while (total < maxBytes) {
                val read = stream.read(buffer, total, maxBytes - total)
                if (read <= 0) break
                total += read
            }
            return if (total == buffer.size) buffer else buffer.copyOf(total)
        }
        return ByteArray(0)
    }

    companion object {
        const val TAG = "upload"
        const val KEY_URI = "uri"
        const val KEY_BASE_URL = "baseUrl"
        const val KEY_TOKEN = "token"
        const val KEY_SECTION = "section"
        const val KEY_FILE_NAME = "fileName"
        const val KEY_UPLOADED = "uploaded"
        const val KEY_TOTAL = "total"
        const val KEY_ERROR = "error"
    }
}
