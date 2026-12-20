package com.spidgorny.travelphoto.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.spidgorny.travelphoto.data.ApiClient
import com.spidgorny.travelphoto.data.AppSettings
import com.spidgorny.travelphoto.data.SectionDto
import kotlinx.coroutines.launch

@Composable
fun SettingsScreen(
    settings: AppSettings,
    onSaved: (AppSettings) -> Unit,
    onCancel: (() -> Unit)? = null,
) {
    val scope = rememberCoroutineScope()
    var baseUrl by remember(settings.baseUrl) {
        mutableStateOf(settings.baseUrl.ifBlank { "http://192.168.1.210:4567" })
    }
    var token by remember(settings.uploadToken) { mutableStateOf(settings.uploadToken) }
    var sections by remember { mutableStateOf<List<SectionDto>>(emptyList()) }
    var selectedSection by remember(settings.sectionName) { mutableStateOf(settings.sectionName) }
    var menuOpen by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }

    fun loadSections(testConnection: Boolean = false) {
        if (busy) return
        busy = true
        error = ""
        status = ""
        scope.launch {
            try {
                val api = ApiClient(baseUrl, token)
                if (testConnection) {
                    api.healthCheck()
                    status = "Connection OK"
                }
                val loaded = api.loadSections()
                sections = loaded
                if (loaded.isNotEmpty() && loaded.none { it.name == selectedSection }) {
                    selectedSection = loaded.first().name
                }
                if (testConnection) status = "Connection OK · ${loaded.size} section(s)"
            } catch (caught: Exception) {
                error = caught.message ?: "Connection failed"
            } finally {
                busy = false
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text("Server settings", style = MaterialTheme.typography.headlineSmall)
        Text(
            "LAN-only photo server. Enter the server URL and choose the collection to browse and upload into.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        OutlinedTextField(
            value = baseUrl,
            onValueChange = { baseUrl = it },
            label = { Text("Server URL") },
            placeholder = { Text("http://192.168.1.210:4567") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = token,
            onValueChange = { token = it },
            label = { Text("Upload token (optional)") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(
                onClick = { loadSections(testConnection = true) },
                enabled = !busy && baseUrl.isNotBlank(),
            ) {
                Text("Connect & load sections")
            }
            if (busy) CircularProgressIndicator(modifier = Modifier.height(24.dp))
        }
        Column {
            OutlinedButton(
                onClick = { menuOpen = true },
                enabled = sections.isNotEmpty(),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(selectedSection.ifBlank { "Select a collection" })
            }
            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                sections.forEach { section ->
                    DropdownMenuItem(
                        text = { Text("${section.name} (#${section.id})") },
                        onClick = {
                            selectedSection = section.name
                            menuOpen = false
                        },
                    )
                }
            }
        }
        if (error.isNotBlank()) {
            Text(error, color = MaterialTheme.colorScheme.error)
        }
        if (status.isNotBlank()) {
            Text(status, color = MaterialTheme.colorScheme.primary)
        }
        Spacer(Modifier.height(4.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(
                onClick = {
                    val match = sections.find { it.name == selectedSection }
                    onSaved(
                        AppSettings(
                            baseUrl = baseUrl.trim().trimEnd('/'),
                            uploadToken = token.trim(),
                            sectionName = selectedSection,
                            sectionId = match?.id ?: settings.sectionId,
                        ),
                    )
                },
                enabled = baseUrl.isNotBlank() && selectedSection.isNotBlank() && !busy,
            ) {
                Text("Save")
            }
            if (onCancel != null) {
                TextButton(onClick = onCancel) { Text("Cancel") }
            }
        }
    }
}
