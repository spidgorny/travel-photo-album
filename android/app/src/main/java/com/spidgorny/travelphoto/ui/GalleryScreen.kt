package com.spidgorny.travelphoto.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.spidgorny.travelphoto.data.ApiClient
import com.spidgorny.travelphoto.data.AppSettings
import com.spidgorny.travelphoto.data.BoundsResponse
import com.spidgorny.travelphoto.data.MediaItemDto
import com.spidgorny.travelphoto.data.absoluteUrl
import kotlinx.coroutines.launch
import java.time.YearMonth

@Composable
fun GalleryScreen(settings: AppSettings) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val api = remember(settings.baseUrl, settings.uploadToken) {
        ApiClient(settings.baseUrl, settings.uploadToken)
    }
    var bounds by remember { mutableStateOf<BoundsResponse?>(null) }
    var selectedMonth by remember { mutableStateOf<String?>(null) }
    var items by remember { mutableStateOf<List<MediaItemDto>>(emptyList()) }
    var nextCursor by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    var loadingMore by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var viewerIndex by remember { mutableStateOf<Int?>(null) }

    fun rangeForMonth(month: String?): Pair<String?, String?> {
        if (month == null) return null to null
        return runCatching {
            val yearMonth = YearMonth.parse(month)
            "${yearMonth}-01" to yearMonth.atEndOfMonth().toString()
        }.getOrDefault(null to null)
    }

    fun loadFirstPage() {
        if (loading) return
        loading = true
        error = ""
        viewerIndex = null
        scope.launch {
            try {
                val loadedBounds = api.loadBounds(settings.sectionName)
                bounds = loadedBounds
                val (from, to) = rangeForMonth(selectedMonth)
                val page = api.loadMedia(
                    section = settings.sectionName,
                    from = from,
                    to = to,
                    limit = 60,
                )
                items = page.items
                nextCursor = page.nextCursor
            } catch (caught: Exception) {
                error = caught.message ?: "Failed to load gallery"
                items = emptyList()
                nextCursor = null
            } finally {
                loading = false
            }
        }
    }

    fun loadNextPage() {
        val cursor = nextCursor
        if (cursor == null || loadingMore || loading) return
        loadingMore = true
        scope.launch {
            try {
                val (from, to) = rangeForMonth(selectedMonth)
                val page = api.loadMedia(
                    section = settings.sectionName,
                    cursor = cursor,
                    from = from,
                    to = to,
                    limit = 60,
                )
                items = items + page.items
                nextCursor = page.nextCursor
            } catch (caught: Exception) {
                error = caught.message ?: "Failed to load more"
            } finally {
                loadingMore = false
            }
        }
    }

    LaunchedEffect(settings.sectionName, settings.baseUrl, selectedMonth) {
        loadFirstPage()
    }

    Box(modifier = Modifier.fillMaxSize()) {
    Column(modifier = Modifier.fillMaxSize()) {
        val currentBounds = bounds
        if (currentBounds != null) {
            Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "${currentBounds.earliest ?: "—"}  →  ${currentBounds.latest ?: "—"}",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        "${currentBounds.total} item" + if (currentBounds.total == 1) "" else "s",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (currentBounds.buckets.isNotEmpty()) {
                    LazyRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        contentPadding = PaddingValues(vertical = 6.dp),
                    ) {
                        item {
                            FilterChip(
                                selected = selectedMonth == null,
                                onClick = { selectedMonth = null },
                                label = { Text("All") },
                            )
                        }
                        items(currentBounds.buckets, key = { it.month }) { bucket ->
                            FilterChip(
                                selected = selectedMonth == bucket.month,
                                onClick = {
                                    selectedMonth = if (selectedMonth == bucket.month) null else bucket.month
                                },
                                label = { Text("${bucket.month} · ${bucket.count}") },
                            )
                        }
                    }
                }
            }
        }

        if (loading && items.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        } else if (error.isNotBlank() && items.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(24.dp)) {
                    Text(error, color = MaterialTheme.colorScheme.error)
                    Spacer(Modifier.height(12.dp))
                    androidx.compose.material3.Button(onClick = { loadFirstPage() }) { Text("Retry") }
                }
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 110.dp),
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(4.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                itemsIndexed(items, key = { _, item -> item.filePath }) { index, item ->
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .aspectRatio(1f)
                            .background(Color(0xFF1E293B))
                            .clickable { viewerIndex = index },
                    ) {
                        AsyncImage(
                            model = ImageRequest.Builder(context)
                                .data(settings.absoluteUrl(item.thumbnailUrl))
                                .crossfade(true)
                                .build(),
                            contentDescription = item.fileName,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                        Text(
                            text = item.date,
                            color = Color.White,
                            fontSize = 9.sp,
                            modifier = Modifier
                                .align(Alignment.BottomStart)
                                .background(Color.Black.copy(alpha = 0.55f))
                                .padding(horizontal = 4.dp, vertical = 2.dp),
                        )
                        if (item.mediaKind == "video") {
                            Text(
                                text = "▶",
                                color = Color.White,
                                fontSize = 16.sp,
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .padding(4.dp),
                            )
                        }
                    }
                }
                if (nextCursor != null) {
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        LaunchedEffect(nextCursor) { loadNextPage() }
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(16.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            CircularProgressIndicator()
                        }
                    }
                }
                if (error.isNotBlank() && items.isNotEmpty()) {
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        Text(
                            error,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }
            }
        }
    }

    val openIndex = viewerIndex
    if (openIndex != null && items.isNotEmpty()) {
        PhotoViewer(
            items = items,
            initialIndex = openIndex.coerceIn(0, items.lastIndex),
            settings = settings,
            onClose = { viewerIndex = null },
        )
    }
    }
}
