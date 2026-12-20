package com.spidgorny.travelphoto.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Upload
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.unit.dp
import com.spidgorny.travelphoto.data.ApiClient
import com.spidgorny.travelphoto.data.AppSettings
import com.spidgorny.travelphoto.data.SectionDto
import com.spidgorny.travelphoto.data.SettingsStore
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppShell(
    store: SettingsStore,
    settings: AppSettings,
    onSettingsChange: (AppSettings) -> Unit,
) {
    val configured = settings.baseUrl.isNotBlank() && settings.sectionName.isNotBlank()
    val scope = rememberCoroutineScope()
    var showSettings by remember { mutableStateOf(!configured) }
    var showUpload by remember { mutableStateOf(false) }
    var showOverview by remember { mutableStateOf(false) }
    var viewerVisible by remember { mutableStateOf(false) }
    var sections by remember { mutableStateOf<List<SectionDto>>(emptyList()) }
    var sectionsLoading by remember { mutableStateOf(false) }
    var sectionsError by remember { mutableStateOf("") }
    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val api = remember(settings.baseUrl, settings.uploadToken) {
        ApiClient(settings.baseUrl, settings.uploadToken)
    }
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
    LaunchedEffect(settings.baseUrl, settings.uploadToken) {
        if (settings.baseUrl.isBlank()) {
            sections = emptyList()
            sectionsError = ""
            return@LaunchedEffect
        }
        sectionsLoading = true
        sectionsError = ""
        try {
            sections = api.loadSections()
        } catch (caught: Exception) {
            sectionsError = caught.message ?: "Failed to load sections"
        } finally {
            sectionsLoading = false
        }
    }
    LaunchedEffect(drawerState.isOpen) {
        if (!drawerState.isOpen || settings.baseUrl.isBlank()) return@LaunchedEffect
        sectionsLoading = true
        sectionsError = ""
        try {
            sections = api.loadSections()
        } catch (caught: Exception) {
            if (sections.isEmpty()) {
                sectionsError = caught.message ?: "Failed to load sections"
            }
        } finally {
            sectionsLoading = false
        }
    }

    ModalNavigationDrawer(
        drawerState = drawerState,
        gesturesEnabled = !viewerVisible,
        drawerContent = {
            ModalDrawerSheet {
                Spacer(Modifier.height(16.dp))
                Column(modifier = Modifier.padding(horizontal = 24.dp)) {
                    Text(
                        "Travel Photo Album",
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Text(
                        settings.sectionName.ifBlank { "No collection selected" },
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Spacer(Modifier.height(12.dp))
                NavigationDrawerItem(
                    label = { Text(if (showOverview) "Day details" else "Day overview") },
                    selected = showOverview,
                    icon = {
                        Icon(
                            if (showOverview) Icons.AutoMirrored.Filled.ArrowBack
                            else Icons.Default.CalendarMonth,
                            contentDescription = null,
                        )
                    },
                    onClick = {
                        showOverview = !showOverview
                        showUpload = false
                        showSettings = false
                        scope.launch { drawerState.close() }
                    },
                    modifier = Modifier.padding(horizontal = 12.dp),
                )
                HorizontalDivider(modifier = Modifier.padding(vertical = 10.dp))
                Text(
                    "Collections",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(horizontal = 28.dp, vertical = 6.dp),
                )
                when {
                    sectionsLoading && sections.isEmpty() -> {
                        Text(
                            "Loading sections…",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 28.dp, vertical = 12.dp),
                        )
                    }
                    sectionsError.isNotBlank() && sections.isEmpty() -> {
                        Text(
                            sectionsError,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.padding(horizontal = 28.dp, vertical = 12.dp),
                        )
                    }
                    sections.isEmpty() -> {
                        Text(
                            "No configured sections",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 28.dp, vertical = 12.dp),
                        )
                    }
                    else -> {
                        LazyColumn(modifier = Modifier.weight(1f)) {
                            items(sections, key = { it.id }) { section ->
                                NavigationDrawerItem(
                                    label = { Text(section.name) },
                                    selected = section.name == settings.sectionName,
                                    icon = {
                                        Icon(Icons.Default.Folder, contentDescription = null)
                                    },
                                    onClick = {
                                        if (section.name != settings.sectionName || section.id != settings.sectionId) {
                                            onSettingsChange(
                                                settings.copy(
                                                    sectionName = section.name,
                                                    sectionId = section.id,
                                                ),
                                            )
                                        }
                                        showOverview = false
                                        showSettings = false
                                        showUpload = false
                                        scope.launch { drawerState.close() }
                                    },
                                    modifier = Modifier.padding(horizontal = 12.dp),
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
        },
    ) {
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
                                    Icon(
                                        Icons.AutoMirrored.Filled.ArrowBack,
                                        contentDescription = "Back",
                                    )
                                }
                            } else if (configured) {
                                IconButton(onClick = { scope.launch { drawerState.open() } }) {
                                    Icon(Icons.Default.Menu, contentDescription = "Open menu")
                                }
                            }
                        },
                        title = {
                            Column {
                                Text(
                                    when {
                                        showSettings -> "Settings"
                                        showUpload -> "Upload from phone"
                                        showOverview -> "Day overview"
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
                            showOverview = false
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
                    key(settings.sectionName, settings.baseUrl, settings.uploadToken) {
                        GalleryScreen(
                            settings = settings,
                            showOverview = showOverview,
                            onShowOverviewChange = { showOverview = it },
                            onViewerVisibilityChange = { viewerVisible = it },
                        )
                    }
                }
            }
        }
    }
}
