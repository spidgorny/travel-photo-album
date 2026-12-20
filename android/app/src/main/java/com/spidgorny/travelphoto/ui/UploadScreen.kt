package com.spidgorny.travelphoto.ui

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import coil.compose.AsyncImage
import com.spidgorny.travelphoto.data.ApiClient
import com.spidgorny.travelphoto.data.AppSettings
import com.spidgorny.travelphoto.data.UploadCheckFile
import com.spidgorny.travelphoto.data.UploadCheckRequest
import com.spidgorny.travelphoto.upload.UploadWorker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

private val supportedUploadExtensions = setOf("jpg", "jpeg", "png", "webp", "heic", "heif")

private data class LocalPhoto(
    val uri: Uri,
    val fileName: String,
    val sizeBytes: Long,
    val timestampMs: Long,
    val day: String,
)

@Composable
fun UploadScreen(
    settings: AppSettings,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    val api = remember(settings.baseUrl, settings.uploadToken) {
        ApiClient(settings.baseUrl, settings.uploadToken)
    }
    val uniqueWorkName = remember(settings.sectionName) { "upload-queue:${settings.sectionName}" }
    var permissionGranted by remember { mutableStateOf(hasPhotoPermission(context)) }
    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestMultiplePermissions(),
    ) {
        permissionGranted = hasPhotoPermission(context)
    }

    var scanning by remember { mutableStateOf(false) }
    var scanMessage by remember { mutableStateOf("") }
    var scanError by remember { mutableStateOf("") }
    var scannedOnce by remember { mutableStateOf(false) }
    var rescanToken by remember { mutableStateOf(0) }
    var localPhotos by remember { mutableStateOf<List<LocalPhoto>>(emptyList()) }
    var pendingPhotos by remember { mutableStateOf<List<LocalPhoto>>(emptyList()) }
    var latestPending by remember { mutableStateOf<LocalPhoto?>(null) }

    var uploadActive by remember { mutableStateOf(false) }
    var uploadTriggered by remember { mutableStateOf(false) }
    var uploadTotal by remember { mutableStateOf(0) }
    var uploadDone by remember { mutableStateOf(0) }
    var uploadFailed by remember { mutableStateOf(0) }
    var uploadCurrentFile by remember { mutableStateOf("") }
    var uploadCurrentBytes by remember { mutableStateOf(0L) }
    var uploadCurrentTotal by remember { mutableStateOf(0L) }
    var uploadErrorMessage by remember { mutableStateOf("") }
    var lastUploadSummary by remember { mutableStateOf("") }

    LaunchedEffect(Unit) {
        if (!permissionGranted) {
            permissionLauncher.launch(requiredPhotoPermissions())
        }
    }

    LaunchedEffect(permissionGranted, settings.sectionName, settings.baseUrl, rescanToken) {
        if (!permissionGranted) return@LaunchedEffect
        scanning = true
        scanError = ""
        scanMessage = "Reading /DCIM/Camera…"
        try {
            val photos = withContext(Dispatchers.IO) { loadCameraPhotos(context) }
            localPhotos = photos
            if (photos.isEmpty()) {
                pendingPhotos = emptyList()
                latestPending = null
            } else {
                scanMessage = "Comparing ${photos.size} photos with the server…"
                val result = api.checkUploads(
                    UploadCheckRequest(
                        section = settings.sectionName,
                        files = photos.map { UploadCheckFile(it.fileName, it.sizeBytes) },
                    ),
                )
                val pending = photos.filterIndexed { index, _ ->
                    result.statuses.getOrNull(index) != true
                }
                pendingPhotos = pending
                latestPending = pending.firstOrNull()
            }
            scannedOnce = true
        } catch (caught: Exception) {
            scanError = caught.message ?: "Failed to check photos"
        } finally {
            scanning = false
        }
    }

    LaunchedEffect(uniqueWorkName) {
        val workManager = WorkManager.getInstance(context)
        while (true) {
            val infos = runCatching {
                workManager.getWorkInfosForUniqueWork(uniqueWorkName).get()
            }.getOrDefault(emptyList())
            val active = infos.any {
                it.state == WorkInfo.State.RUNNING ||
                    it.state == WorkInfo.State.ENQUEUED ||
                    it.state == WorkInfo.State.BLOCKED
            }
            val done = infos.count { it.state == WorkInfo.State.SUCCEEDED }
            val failed = infos.filter { it.state == WorkInfo.State.FAILED }
            uploadActive = active
            uploadTotal = infos.size
            uploadDone = done
            uploadFailed = failed.size
            if (active) {
                val running = infos.firstOrNull { it.state == WorkInfo.State.RUNNING }
                uploadCurrentFile = running?.progress?.getString(UploadWorker.KEY_FILE_NAME).orEmpty()
                uploadCurrentBytes = running?.progress?.getLong(UploadWorker.KEY_UPLOADED, 0L) ?: 0L
                uploadCurrentTotal = running?.progress?.getLong(UploadWorker.KEY_TOTAL, 0L) ?: 0L
            } else {
                uploadCurrentFile = ""
                uploadCurrentBytes = 0L
                uploadCurrentTotal = 0L
                if (failed.isNotEmpty()) {
                    uploadErrorMessage = failed.last().outputData
                        .getString(UploadWorker.KEY_ERROR)
                        ?: "Upload failed"
                }
            }
            if (uploadTriggered && !active && infos.isNotEmpty()) {
                uploadTriggered = false
                lastUploadSummary = if (failed.isEmpty()) {
                    "Uploaded $done photo" + if (done == 1) "" else "s"
                } else {
                    "Uploaded $done, failed ${failed.size}"
                }
                rescanToken += 1
            }
            if (!active && infos.isEmpty()) {
                uploadTotal = 0
                uploadDone = 0
                uploadFailed = 0
            }
            delay(700)
        }
    }

    fun startUpload() {
        val photos = pendingPhotos
        if (photos.isEmpty() || uploadActive || scanning) return
        val workManager = WorkManager.getInstance(context)
        val requests = photos.map { photo ->
            OneTimeWorkRequestBuilder<UploadWorker>()
                .setInputData(
                    Data.Builder()
                        .putString(UploadWorker.KEY_URI, photo.uri.toString())
                        .putString(UploadWorker.KEY_BASE_URL, settings.baseUrl)
                        .putString(UploadWorker.KEY_TOKEN, settings.uploadToken)
                        .putString(UploadWorker.KEY_SECTION, settings.sectionName)
                        .build(),
                )
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build(),
                )
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 5, TimeUnit.SECONDS)
                .addTag(UploadWorker.TAG)
                .build()
        }
        if (requests.isEmpty()) return
        var continuation = workManager.beginUniqueWork(
            uniqueWorkName,
            ExistingWorkPolicy.KEEP,
            requests.first(),
        )
        requests.drop(1).forEach { continuation = continuation.then(it) }
        uploadTriggered = true
        uploadErrorMessage = ""
        lastUploadSummary = ""
        uploadActive = true
        uploadTotal = requests.size
        uploadDone = 0
        uploadFailed = 0
        continuation.enqueue()
    }

    Column(modifier = Modifier.fillMaxSize()) {
        if (!permissionGranted) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.padding(24.dp),
                ) {
                    Text(
                        "Photo access required",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "Allow access to photos so the app can scan /DCIM/Camera and compare it with the server.",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.height(16.dp))
                    Button(onClick = { permissionLauncher.launch(requiredPhotoPermissions()) }) {
                        Text("Grant access")
                    }
                }
            }
        } else if (scanning) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.padding(24.dp),
                ) {
                    CircularProgressIndicator()
                    Spacer(Modifier.height(16.dp))
                    Text(
                        "Checking /DCIM/Camera",
                        style = MaterialTheme.typography.titleMedium,
                    )
                    if (scanMessage.isNotBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Text(
                            scanMessage,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "Target: ${settings.sectionName}",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        } else if (scanError.isNotBlank() && !scannedOnce) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.padding(24.dp),
                ) {
                    Text(scanError, color = MaterialTheme.colorScheme.error)
                    Spacer(Modifier.height(12.dp))
                    Button(onClick = { rescanToken += 1 }) { Text("Retry") }
                }
            }
        } else {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
            ) {
                Text(
                    "Upload to ${settings.sectionName}",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(4.dp))
                when {
                    localPhotos.isEmpty() -> {
                        Text(
                            "No supported photos found in /DCIM/Camera",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    pendingPhotos.isEmpty() -> {
                        Text(
                            "All ${localPhotos.size} photos from /DCIM/Camera are already on the server",
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                    else -> {
                        Text(
                            "${pendingPhotos.size} photo" + (if (pendingPhotos.size == 1) "" else "s") +
                                " not uploaded yet",
                            style = MaterialTheme.typography.titleLarge,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.SemiBold,
                        )
                        latestPending?.let { latest ->
                            Text(
                                "Latest not uploaded: ${latest.fileName} · ${latest.day}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Text(
                            "${localPhotos.size - pendingPhotos.size} of ${localPhotos.size} already on server",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                if (lastUploadSummary.isNotBlank()) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        lastUploadSummary,
                        color = MaterialTheme.colorScheme.primary,
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
                if (uploadErrorMessage.isNotBlank()) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        uploadErrorMessage,
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
                if (scanError.isNotBlank() && scannedOnce) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        scanError,
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
                if (pendingPhotos.isNotEmpty()) {
                    Spacer(Modifier.height(10.dp))
                    Button(
                        onClick = { startUpload() },
                        enabled = !uploadActive && !scanning,
                    ) {
                        Text(
                            if (uploadActive) "Uploading…" else
                                "Upload ${pendingPhotos.size} photo" + (if (pendingPhotos.size == 1) "" else "s"),
                        )
                    }
                }
                if (uploadActive || uploadTriggered) {
                    Spacer(Modifier.height(10.dp))
                    val progress = if (uploadTotal > 0) {
                        uploadDone.toFloat() / uploadTotal.toFloat()
                    } else {
                        0f
                    }
                    LinearProgressIndicator(
                        progress = { progress.coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(4.dp))
                    val displayCurrent = (uploadDone + 1).coerceAtMost(uploadTotal.coerceAtLeast(1))
                    Text(
                        "Uploading $displayCurrent of $uploadTotal" +
                            if (uploadCurrentFile.isNotBlank()) " · $uploadCurrentFile" else "",
                        style = MaterialTheme.typography.labelMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (uploadCurrentTotal > 0L) {
                        val pct = ((uploadCurrentBytes * 100.0) / uploadCurrentTotal)
                            .roundToInt()
                            .coerceIn(0, 100)
                        Text(
                            "$pct% · ${formatBytes(uploadCurrentBytes)} / ${formatBytes(uploadCurrentTotal)}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            LazyColumn(modifier = Modifier.fillMaxSize()) {
                itemsIndexed(pendingPhotos, key = { _, photo -> photo.uri.toString() }) { index, photo ->
                    if (index == 0 || pendingPhotos[index - 1].day != photo.day) {
                        Text(
                            text = photo.day,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 6.dp),
                        )
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        AsyncImage(
                            model = photo.uri,
                            contentDescription = photo.fileName,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier
                                .size(52.dp)
                                .background(Color(0xFF1E293B)),
                        )
                        Spacer(Modifier.width(10.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = photo.fileName,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.bodyMedium,
                            )
                            Text(
                                text = "${photo.day} · ${formatBytes(photo.sizeBytes)}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun requiredPhotoPermissions(): Array<String> =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
    } else {
        arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
    }

private fun hasPhotoPermission(context: Context): Boolean =
    requiredPhotoPermissions().all { permission ->
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
    }

private fun loadCameraPhotos(context: Context): List<LocalPhoto> {
    val resolver = context.contentResolver
    val collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
    val projection = mutableListOf(
        MediaStore.Images.Media._ID,
        MediaStore.Images.Media.DISPLAY_NAME,
        MediaStore.Images.Media.SIZE,
        MediaStore.Images.Media.DATE_TAKEN,
        MediaStore.Images.Media.DATE_MODIFIED,
    )
    val pathColumn: String
    val selection: String
    val selectionArgs: Array<String>
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        pathColumn = MediaStore.Images.Media.RELATIVE_PATH
        projection.add(pathColumn)
        selection = "$pathColumn LIKE ?"
        selectionArgs = arrayOf("DCIM/Camera%")
    } else {
        @Suppress("DEPRECATION")
        pathColumn = MediaStore.Images.Media.DATA
        @Suppress("DEPRECATION")
        projection.add(pathColumn)
        @Suppress("DEPRECATION")
        selection = "$pathColumn LIKE ?"
        selectionArgs = arrayOf("%/DCIM/Camera/%")
    }
    val photos = mutableListOf<LocalPhoto>()
    resolver.query(
        collection,
        projection.toTypedArray(),
        selection,
        selectionArgs,
        null,
    )?.use { cursor ->
        val idIndex = cursor.getColumnIndexOrThrow(MediaStore.Images.Media._ID)
        val nameIndex = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.DISPLAY_NAME)
        val sizeIndex = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.SIZE)
        val takenIndex = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.DATE_TAKEN)
        val modifiedIndex = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.DATE_MODIFIED)
        val pathIndex = cursor.getColumnIndexOrThrow(pathColumn)
        while (cursor.moveToNext()) {
            val rawPath = cursor.getString(pathIndex) ?: continue
            val path = rawPath.replace('\\', '/')
            val inCamera = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val trimmed = path.trimEnd('/')
                trimmed.equals("DCIM/Camera", ignoreCase = true) ||
                    trimmed.startsWith("DCIM/Camera/", ignoreCase = true)
            } else {
                path.contains("/DCIM/Camera/", ignoreCase = true)
            }
            if (!inCamera) continue
            val name = cursor.getString(nameIndex) ?: continue
            val extension = name.substringAfterLast('.', "").lowercase(Locale.US)
            if (extension !in supportedUploadExtensions) continue
            val id = cursor.getLong(idIndex)
            val size = if (cursor.isNull(sizeIndex)) 0L else cursor.getLong(sizeIndex)
            val taken = if (cursor.isNull(takenIndex)) 0L else cursor.getLong(takenIndex)
            val modifiedSeconds = if (cursor.isNull(modifiedIndex)) 0L else cursor.getLong(modifiedIndex)
            val timestamp = when {
                taken > 0L -> taken
                modifiedSeconds > 0L -> modifiedSeconds * 1000L
                else -> 0L
            }
            val day = if (timestamp > 0L) {
                Instant.ofEpochMilli(timestamp)
                    .atZone(ZoneId.systemDefault())
                    .toLocalDate()
                    .toString()
            } else {
                "undated"
            }
            photos.add(
                LocalPhoto(
                    uri = ContentUris.withAppendedId(collection, id),
                    fileName = name,
                    sizeBytes = size,
                    timestampMs = timestamp,
                    day = day,
                ),
            )
        }
    }
    return photos.sortedWith(
        compareByDescending<LocalPhoto> { it.timestampMs }
            .thenByDescending { it.fileName },
    )
}

private fun formatBytes(bytes: Long): String = when {
    bytes >= 1_000_000_000L -> String.format(Locale.US, "%.2f GB", bytes / 1_000_000_000.0)
    bytes >= 1_000_000L -> String.format(Locale.US, "%.1f MB", bytes / 1_000_000.0)
    bytes >= 1_000L -> String.format(Locale.US, "%.0f KB", bytes / 1_000.0)
    else -> "$bytes B"
}
