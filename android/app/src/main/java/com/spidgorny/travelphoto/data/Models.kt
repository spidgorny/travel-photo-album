package com.spidgorny.travelphoto.data

import kotlinx.serialization.Serializable

@Serializable
data class SectionDto(val id: Int = 0, val name: String = "")

@Serializable
data class SectionsResponse(val sections: List<SectionDto> = emptyList())

@Serializable
data class MonthBucketDto(val month: String = "", val count: Int = 0)

@Serializable
data class BoundsResponse(
    val sectionId: Int = 0,
    val sectionName: String = "",
    val earliest: String? = null,
    val latest: String? = null,
    val total: Int = 0,
    val undated: Int = 0,
    val buckets: List<MonthBucketDto> = emptyList(),
)

@Serializable
data class MediaItemDto(
    val sectionId: Int = 0,
    val sectionName: String = "",
    val filePath: String = "",
    val fileName: String = "",
    val folder: String = "",
    val date: String = "",
    val mediaKind: String = "image",
    val width: Int? = null,
    val height: Int? = null,
    val mimeType: String = "",
    val sizeBytes: Long = 0,
    val thumbnailUrl: String = "",
    val imageUrl: String = "",
    val metaUrl: String = "",
)

@Serializable
data class MediaPageResponse(
    val sectionId: Int = 0,
    val sectionName: String = "",
    val items: List<MediaItemDto> = emptyList(),
    val total: Int = 0,
    val nextCursor: String? = null,
)

@Serializable
data class DayCoverDto(
    val filePath: String = "",
    val fileName: String = "",
    val mediaKind: String = "image",
    val thumbnailUrl: String = "",
    val imageUrl: String = "",
)

@Serializable
data class DaySummaryDto(
    val date: String = "",
    val count: Int = 0,
    val cover: DayCoverDto? = null,
)

@Serializable
data class DaysPageResponse(
    val sectionId: Int = 0,
    val sectionName: String = "",
    val days: List<DaySummaryDto> = emptyList(),
    val total: Int = 0,
    val nextCursor: String? = null,
)

@Serializable
data class UploadCheckFile(
    val fileName: String,
    val sizeBytes: Long,
)

@Serializable
data class UploadCheckRequest(
    val section: String,
    val files: List<UploadCheckFile>,
)

@Serializable
data class UploadCheckResponse(
    val sectionId: Int = 0,
    val sectionName: String = "",
    val total: Int = 0,
    val uploaded: Int = 0,
    val pending: Int = 0,
    val statuses: List<Boolean> = emptyList(),
)

@Serializable
data class UploadInitRequest(
    val section: String,
    val fileName: String,
    val totalSize: Long,
    val sha256: String? = null,
    val takenAt: String? = null,
)

@Serializable
data class UploadInitResponse(
    val uploadId: String,
    val sectionId: Int = 0,
    val sectionName: String = "",
    val fileName: String = "",
    val totalSize: Long = 0,
    val chunkSize: Int = 4 * 1024 * 1024,
    val offset: Long = 0,
    val takenAt: String? = null,
)

@Serializable
data class UploadStatusResponse(
    val uploadId: String = "",
    val sectionName: String = "",
    val fileName: String = "",
    val totalSize: Long = 0,
    val offset: Long = 0,
    val receivedBytes: Long = 0,
    val complete: Boolean = false,
    val takenAt: String? = null,
)

@Serializable
data class UploadChunkResponse(
    val uploadId: String = "",
    val offset: Long = 0,
    val receivedBytes: Long = 0,
    val totalSize: Long = 0,
    val complete: Boolean = false,
)

@Serializable
data class UploadCompleteRequest(val section: String)

@Serializable
data class UploadedAssetResponse(
    val status: String = "ok",
    val sectionId: Int = 0,
    val sectionName: String = "",
    val filePath: String = "",
    val fileName: String = "",
    val mimeType: String = "",
    val sizeBytes: Long = 0,
    val date: String? = null,
    val thumbnailUrl: String = "",
    val imageUrl: String = "",
    val metaUrl: String = "",
)
