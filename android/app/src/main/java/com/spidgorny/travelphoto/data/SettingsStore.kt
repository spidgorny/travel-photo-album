package com.spidgorny.travelphoto.data

import android.content.Context

data class AppSettings(
    val baseUrl: String = "",
    val uploadToken: String = "",
    val sectionName: String = "",
    val sectionId: Int = -1,
)

class SettingsStore(context: Context) {
    private val prefs = context.getSharedPreferences("travel_photo_settings", Context.MODE_PRIVATE)

    fun load(): AppSettings = AppSettings(
        baseUrl = prefs.getString("baseUrl", "") ?: "",
        uploadToken = prefs.getString("uploadToken", "") ?: "",
        sectionName = prefs.getString("sectionName", "") ?: "",
        sectionId = prefs.getInt("sectionId", -1),
    )

    fun save(settings: AppSettings) {
        prefs.edit()
            .putString("baseUrl", settings.baseUrl.trim().trimEnd('/'))
            .putString("uploadToken", settings.uploadToken.trim())
            .putString("sectionName", settings.sectionName.trim())
            .putInt("sectionId", settings.sectionId)
            .apply()
    }

    fun sessionPrefs() = prefs
}

fun AppSettings.absoluteUrl(path: String): String {
    if (path.startsWith("http://") || path.startsWith("https://")) return path
    val base = baseUrl.trim().trimEnd('/')
    return base + if (path.startsWith("/")) path else "/$path"
}
