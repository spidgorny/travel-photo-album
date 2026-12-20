package com.spidgorny.travelphoto

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import com.spidgorny.travelphoto.data.AppSettings
import com.spidgorny.travelphoto.data.SettingsStore
import com.spidgorny.travelphoto.ui.AppShell

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val store = SettingsStore(applicationContext)
        setContent {
            MaterialTheme(
                colorScheme = darkColorScheme(
                    primary = Color(0xFF7DD3FC),
                    secondary = Color(0xFFC4B5FD),
                    background = Color(0xFF0B1220),
                    surface = Color(0xFF111827),
                ),
            ) {
                var settings by remember { mutableStateOf(store.load()) }
                AppShell(
                    store = store,
                    settings = settings,
                    onSettingsChange = {
                        settings = it
                        store.save(it)
                    },
                )
            }
        }
    }
}
