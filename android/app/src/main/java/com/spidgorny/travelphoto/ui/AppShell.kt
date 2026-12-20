package com.spidgorny.travelphoto.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Upload
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.spidgorny.travelphoto.data.AppSettings
import com.spidgorny.travelphoto.data.SettingsStore
import com.spidgorny.travelphoto.upload.UploadWorker
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.TimeUnit

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppShell(
    store: SettingsStore,
    settings: AppSettings,
    onSettingsChange: (AppSettings) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val configured = settings.baseUrl.isNotBlank() && settings.sectionName.isNotBlank()
    var showSettings by remember { mutableStateOf(!configured) }
    var uploadStatus by remember { mutableStateOf("") }
    var viewerVisible by remember { mutableStateOf(false) }
    val topBarScrollBehavior = TopAppBarDefaults.enterAlwaysScrollBehavior(
        canScroll = { !showSettings && !viewerVisible && configured },
    )
    LaunchedEffect(viewerVisible) {
        if (!viewerVisible) {
            topBarScrollBehavior.state.heightOffset = 0f
        }
    }

    val picker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris: List<Uri> ->
        if (uris.isEmpty() || !configured) return@rememberLauncherForActivityResult
        val workManager = WorkManager.getInstance(context)
        uris.forEach { uri ->
            runCatching {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION,
                )
            }
            val request = OneTimeWorkRequestBuilder<UploadWorker>()
                .setInputData(
                    Data.Builder()
                        .putString(UploadWorker.KEY_URI, uri.toString())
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
            workManager.enqueueUniqueWork(
                "upload:${uri}:${settings.sectionName}",
                ExistingWorkPolicy.KEEP,
                request,
            )
        }
        uploadStatus = "Queued ${uris.size} upload${if (uris.size == 1) "" else "s"}"
    }

    LaunchedEffect(configured) {
        if (!configured) return@LaunchedEffect
        val workManager = WorkManager.getInstance(context)
        while (true) {
            val infos = runCatching {
                workManager.getWorkInfosByTag(UploadWorker.TAG).get()
            }.getOrDefault(emptyList())
            val active = infos.count {
                it.state == WorkInfo.State.ENQUEUED ||
                    it.state == WorkInfo.State.RUNNING ||
                    it.state == WorkInfo.State.BLOCKED
            }
            val succeeded = infos.count { it.state == WorkInfo.State.SUCCEEDED }
            val failed = infos.filter { it.state == WorkInfo.State.FAILED }
            uploadStatus = when {
                active > 0 -> "Uploading: $active active · $succeeded done" +
                    if (failed.isNotEmpty()) " · ${failed.size} failed" else ""
                failed.isNotEmpty() -> {
                    val error = failed.last().outputData.getString(UploadWorker.KEY_ERROR)
                    "Upload failed: ${error ?: "unknown error"}"
                }
                succeeded > 0 -> "Uploads complete: $succeeded"
                else -> ""
            }
            delay(1500)
        }
    }

    Scaffold(
        modifier = Modifier.nestedScroll(topBarScrollBehavior.nestedScrollConnection),
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            if (!viewerVisible) {
                TopAppBar(
                    scrollBehavior = topBarScrollBehavior,
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.colorScheme.surface,
                    ),
                    title = {
                        Column {
                            Text(
                                if (showSettings) "Settings" else "Travel Photo Album",
                                style = MaterialTheme.typography.titleMedium,
                            )
                            if (!showSettings && configured) {
                                Text(
                                    settings.sectionName,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    },
                    actions = {
                        if (!showSettings && configured) {
                            IconButton(onClick = { picker.launch(arrayOf("image/*")) }) {
                                Icon(Icons.Default.Upload, contentDescription = "Upload photos")
                            }
                        }
                        if (configured) {
                            IconButton(onClick = { showSettings = !showSettings }) {
                                Icon(Icons.Default.Settings, contentDescription = "Settings")
                            }
                        }
                    },
                )
            }
        },
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            if (showSettings || !configured) {
                SettingsScreen(
                    settings = settings,
                    onSaved = {
                        onSettingsChange(it)
                        showSettings = false
                    },
                    onCancel = if (configured) {
                        { showSettings = false }
                    } else {
                        null
                    },
                )
            } else {
                Column(modifier = Modifier.fillMaxSize()) {
                    if (uploadStatus.isNotBlank() && !viewerVisible) {
                        Text(
                            uploadStatus,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 6.dp),
                        )
                    }
                    GalleryScreen(
                        settings = settings,
                        onViewerVisibilityChange = { viewerVisible = it },
                    )
                }
            }
        }
    }
}
