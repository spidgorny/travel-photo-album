package com.spidgorny.travelphoto.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiException(val statusCode: Int, message: String) : IOException(message)

class ApiClient(private val baseUrl: String, private val uploadToken: String = "") {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .build()

    private fun url(path: String): String {
        val base = baseUrl.trim().trimEnd('/')
        if (base.isEmpty()) throw ApiException(0, "Server URL is not configured")
        return base + if (path.startsWith("/")) path else "/$path"
    }

    private fun buildRequest(path: String): Request.Builder =
        Request.Builder().url(url(path))

    private suspend fun executeText(request: Request): String = withContext(Dispatchers.IO) {
        client.newCall(request).execute().use { response ->
            val body = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val message = runCatching {
                    json.parseToJsonElement(body).let { element ->
                        val obj = element as? kotlinx.serialization.json.JsonObject
                        obj?.get("message")?.toString()?.trim('"') ?: body.take(300)
                    }
                }.getOrDefault(body.take(300))
                throw ApiException(response.code, "HTTP ${response.code}: $message")
            }
            body
        }
    }

    private suspend inline fun <reified T> getJson(path: String): T =
        json.decodeFromString(executeText(buildRequest(path).get().build()))

    suspend fun loadSections(): List<SectionDto> =
        getJson<SectionsResponse>("/api/sections").sections

    suspend fun loadBounds(section: String): BoundsResponse =
        getJson("/api/media/bounds?section=${encodeParam(section)}")

    suspend fun loadMedia(
        section: String,
        cursor: String? = null,
        from: String? = null,
        to: String? = null,
        limit: Int = 60,
    ): MediaPageResponse {
        val params = buildString {
            append("section=").append(encodeParam(section))
            append("&limit=").append(limit)
            if (!cursor.isNullOrBlank()) append("&cursor=").append(encodeParam(cursor))
            if (!from.isNullOrBlank()) append("&from=").append(encodeParam(from))
            if (!to.isNullOrBlank()) append("&to=").append(encodeParam(to))
        }
        return getJson("/api/media?$params")
    }

    suspend fun loadDays(
        section: String,
        cursor: String? = null,
        from: String? = null,
        to: String? = null,
        limit: Int = 100,
    ): DaysPageResponse {
        val params = buildString {
            append("section=").append(encodeParam(section))
            append("&limit=").append(limit)
            if (!cursor.isNullOrBlank()) append("&cursor=").append(encodeParam(cursor))
            if (!from.isNullOrBlank()) append("&from=").append(encodeParam(from))
            if (!to.isNullOrBlank()) append("&to=").append(encodeParam(to))
        }
        return getJson("/api/media/days?$params")
    }

    private fun uploadRequestBuilder(path: String): Request.Builder {
        val builder = buildRequest(path)
        if (uploadToken.isNotBlank()) {
            builder.header("X-Upload-Token", uploadToken.trim())
        }
        return builder
    }

    suspend fun checkUploads(request: UploadCheckRequest): UploadCheckResponse =
        json.decodeFromString(
            executeText(
                uploadRequestBuilder("/api/uploads/check")
                    .post(json.encodeToString(request).toRequestBody("application/json".toMediaType()))
                    .build(),
            ),
        )

    suspend fun initUpload(request: UploadInitRequest): UploadInitResponse =
        json.decodeFromString(
            executeText(
                uploadRequestBuilder("/api/uploads/init")
                    .post(json.encodeToString(request).toRequestBody("application/json".toMediaType()))
                    .build(),
            ),
        )

    suspend fun getUploadStatus(uploadId: String): UploadStatusResponse =
        json.decodeFromString(executeText(uploadRequestBuilder("/api/uploads/$uploadId").get().build()))

    suspend fun appendUploadChunk(uploadId: String, offset: Long, chunk: ByteArray): UploadChunkResponse {
        val request = uploadRequestBuilder("/api/uploads/$uploadId?offset=$offset")
            .put(chunk.toRequestBody("application/octet-stream".toMediaType()))
            .build()
        return json.decodeFromString(executeText(request))
    }

    suspend fun completeUpload(uploadId: String, section: String): UploadedAssetResponse =
        json.decodeFromString(
            executeText(
                uploadRequestBuilder("/api/uploads/$uploadId/complete")
                    .post(
                        json.encodeToString(UploadCompleteRequest(section))
                            .toRequestBody("application/json".toMediaType()),
                    )
                    .build(),
            ),
        )

    suspend fun healthCheck(): Boolean {
        val body = executeText(buildRequest("/api/health").get().build())
        return body.contains("\"ok\"") || body.contains("\"status\"")
    }

    suspend fun downloadMedia(path: String, target: File): File = withContext(Dispatchers.IO) {
        val request = buildRequest(path).get().build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val body = response.body?.string().orEmpty()
                throw ApiException(response.code, "HTTP ${response.code}: ${body.take(300)}")
            }
            val body = response.body ?: throw IOException("Empty response body")
            target.parentFile?.mkdirs()
            body.byteStream().use { input ->
                target.outputStream().use { output ->
                    input.copyTo(output)
                }
            }
        }
        target
    }

    private fun encodeParam(value: String): String =
        java.net.URLEncoder.encode(value, "UTF-8")
}
