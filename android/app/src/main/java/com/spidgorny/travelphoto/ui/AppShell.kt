package com.spidgorny.travelphoto.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import com.spidgorny.travelphoto.data.AppSettings
import com.spidgorny.travelphoto.data.SettingsStore

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppShell(
    store: SettingsStore,
    settings: AppSettings,
    onSettingsChange: (AppSettings) -> Unit,
) {
    val configured = settings.baseUrl.isNotBlank() && settings.sectionName.isNotBlank()
    var showSettings by remember { mutableStateOf(!configured) }
    var showUpload by remember { mutableStateOf(false) }
    var viewerVisible by remember { mutableStateOf(false) }
    val topBarScrollBehavior = TopAppBarDefaults.enterAlwaysScrollBehavior(
        canScroll = { !showSettings && !viewerVisible && configured },
    )
    LaunchedEffect(viewerVisible) {
        if (!viewerVisible) {
            topBarScrollBehavior.state.heightOffset = 0f
        }
    }
    LaunchedEffect(configured) {
        if (!configured) showUpload = false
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
                    navigationIcon = {
                        if (showUpload && !showSettings) {
                            IconButton(onClick = { showUpload = false }) {
                                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                            }
                        }
                    },
                    title = {
                        Column {
                            Text(
                                when {
                                    showSettings -> "Settings"
                                    showUpload -> "Upload from phone"
                                    else -> "Travel Photo Album"
                                },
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
                        if (!showSettings && !showUpload && configured) {
                            IconButton(onClick = { showUpload = true }) {
                                Icon(Icons.Default.Upload, contentDescription = "Upload photos")
                            }
                        }
                        if (configured && !showUpload) {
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
            } else if (showUpload) {
                UploadScreen(
                    settings = settings,
                    onBack = { showUpload = false },
                )
            } else {
                GalleryScreen(
                    settings = settings,
                    onViewerVisibilityChange = { viewerVisible = it },
                )
            }
        }
    }
}
