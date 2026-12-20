package com.spidgorny.travelphoto.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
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
import androidx.compose.foundation.lazy.grid.items as gridItems
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInParent
import androidx.compose.ui.layout.onGloballyPositioned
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
import kotlin.math.abs

@Composable
fun GalleryScreen(
    settings: AppSettings,
    showOverview: Boolean,
    onShowOverviewChange: (Boolean) -> Unit,
    onViewerVisibilityChange: (Boolean) -> Unit = {},
) {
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
    var pendingDay by remember { mutableStateOf<String?>(null) }
    val gridState = rememberLazyGridState()
    var galleryHeaderBounds by remember { mutableStateOf<Rect?>(null) }
    val cells = remember(items) { buildGalleryCells(items) }

    LaunchedEffect(viewerIndex != null) {
        onViewerVisibilityChange(viewerIndex != null)
    }
    DisposableEffect(Unit) {
        onDispose { onViewerVisibilityChange(false) }
    }

    fun rangeForMonth(month: String?): Pair<String?, String?> {
        if (month == null) return null to null
        return runCatching {
            val yearMonth = YearMonth.parse(month)
            "${yearMonth}-01" to yearMonth.atEndOfMonth().toString()
        }.getOrDefault(null to null)
    }

    fun gridIndexForDay(list: List<MediaItemDto>, date: String): Int {
        val flatIndex = list.indexOfFirst { it.date == date }
        if (flatIndex < 0) return -1
        val headersBefore = list.subList(0, flatIndex).map { it.date }.distinct().size
        val galleryHeaderOffset = if (bounds != null) 1 else 0
        return flatIndex + headersBefore + galleryHeaderOffset
    }

    suspend fun loadNextPageAwait(): Boolean {
        val cursor = nextCursor
        if (cursor == null || loadingMore) return false
        loadingMore = true
        return try {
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
            true
        } catch (caught: Exception) {
            error = caught.message ?: "Failed to load more"
            false
        } finally {
            loadingMore = false
        }
    }

    fun loadNextPage() {
        if (nextCursor == null || loadingMore || loading) return
        scope.launch { loadNextPageAwait() }
    }

    suspend fun scrollToDay(date: String) {
        var snapshot = items
        while (snapshot.none { it.date == date } && nextCursor != null) {
            val lastDate = snapshot.lastOrNull()?.date ?: break
            if (lastDate != "undated" && lastDate < date) break
            if (!loadNextPageAwait()) break
            snapshot = items
        }
        val index = gridIndexForDay(snapshot, date)
        if (index >= 0) {
            gridState.scrollToItem(index)
        }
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
                gridState.scrollToItem(0)
                val target = pendingDay
                if (target != null) {
                    scrollToDay(target)
                    pendingDay = null
                }
            } catch (caught: Exception) {
                error = caught.message ?: "Failed to load gallery"
                items = emptyList()
                nextCursor = null
                pendingDay = null
            } finally {
                loading = false
            }
        }
    }

    fun targetDay(list: List<MediaItemDto>, currentDate: String, direction: Int): String? {
        val dates = list.map { it.date }.distinct()
        val currentPosition = dates.indexOf(currentDate)
        if (currentPosition < 0) return null
        val targetPosition = currentPosition + direction
        return if (targetPosition in dates.indices) dates[targetPosition] else null
    }

    suspend fun navigateDay(direction: Int) {
        if (loading || items.isEmpty()) return
        var snapshot = items
        val galleryHeaderOffset = if (bounds != null) 1 else 0
        val currentIndex = (gridState.firstVisibleItemIndex - galleryHeaderOffset)
            .coerceIn(0, snapshot.lastIndex)
        val currentDate = snapshot[currentIndex].date
        var targetDate = targetDay(snapshot, currentDate, direction)
        while (targetDate == null && direction > 0 && nextCursor != null) {
            if (!loadNextPageAwait()) break
            snapshot = items
            targetDate = targetDay(snapshot, currentDate, direction)
        }
        if (targetDate == null) return
        val targetIndex = gridIndexForDay(snapshot, targetDate)
        if (targetIndex >= 0) {
            gridState.animateScrollToItem(targetIndex)
        }
    }

    val onDaySwipe = rememberUpdatedState<(Int) -> Unit> { direction ->
        scope.launch { navigateDay(direction) }
    }

    val galleryHeaderOffset = if (bounds != null) 1 else 0
    val visibleDay by remember(cells, galleryHeaderOffset) {
        derivedStateOf {
            val cellIndex = (gridState.firstVisibleItemIndex - galleryHeaderOffset)
                .coerceIn(0, (cells.size - 1).coerceAtLeast(0))
            cells.getOrNull(cellIndex)?.date
        }
    }

    LaunchedEffect(settings.sectionName, settings.baseUrl) {
        pendingDay = null
    }

    LaunchedEffect(showOverview) {
        if (showOverview) {
            viewerIndex = null
        }
    }

    LaunchedEffect(settings.sectionName, settings.baseUrl, selectedMonth) {
        loadFirstPage()
    }

    Box(modifier = Modifier.fillMaxSize()) {
        if (showOverview) {
            DayOverviewScreen(
                api = api,
                settings = settings,
                bounds = bounds,
                onBack = { onShowOverviewChange(false) },
                onOpenDay = { date ->
                    val month = date.take(7)
                    pendingDay = date
                    onShowOverviewChange(false)
                    if (selectedMonth != month) {
                        selectedMonth = month
                    } else {
                        scope.launch {
                            val target = pendingDay
                            pendingDay = null
                            if (target != null) scrollToDay(target)
                        }
                    }
                },
            )
        } else if (loading && items.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        } else if (error.isNotBlank() && items.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.padding(24.dp),
                ) {
                    Text(error, color = MaterialTheme.colorScheme.error)
                    Spacer(Modifier.height(12.dp))
                    androidx.compose.material3.Button(onClick = { loadFirstPage() }) { Text("Retry") }
                }
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 110.dp),
                state = gridState,
                modifier = Modifier
                    .fillMaxSize()
                    .pointerInput(Unit) {
                        val threshold = 72.dp.toPx()
                        awaitEachGesture {
                            val down = awaitFirstDown(
                                requireUnconsumed = false,
                                pass = PointerEventPass.Initial,
                            )
                            if (galleryHeaderBounds?.contains(down.position) == true) {
                                return@awaitEachGesture
                            }
                            val pointerId = down.id
                            var dx = 0f
                            var dy = 0f
                            var decided = false
                            var horizontal = false
                            while (true) {
                                val event = awaitPointerEvent(PointerEventPass.Initial)
                                val change = event.changes.firstOrNull { it.id == pointerId } ?: break
                                if (!change.pressed) break
                                val delta = change.position - change.previousPosition
                                dx += delta.x
                                dy += delta.y
                                if (!decided) {
                                    val absX = abs(dx)
                                    val absY = abs(dy)
                                    if (absX > threshold && absX > absY) {
                                        decided = true
                                        horizontal = true
                                    } else if (absY > threshold && absY >= absX) {
                                        break
                                    }
                                }
                                if (decided && horizontal) {
                                    change.consume()
                                }
                            }
                            if (decided && horizontal) {
                                when {
                                    dx <= -threshold -> onDaySwipe.value(1)
                                    dx >= threshold -> onDaySwipe.value(-1)
                                }
                            }
                        }
                    },
                contentPadding = PaddingValues(4.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                val currentBounds = bounds
                if (currentBounds != null) {
                    item(
                        key = "gallery-header",
                        span = { GridItemSpan(maxLineSpan) },
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .onGloballyPositioned { coordinates ->
                                    galleryHeaderBounds = coordinates.boundsInParent()
                                }
                                .padding(horizontal = 8.dp, vertical = 6.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    "Day ${visibleDay ?: "—"}",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                                Text(
                                    "Swipe ← → to change day",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            if (currentBounds.buckets.isNotEmpty()) {
                                LazyRow(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    contentPadding = PaddingValues(vertical = 4.dp),
                                ) {
                                    item {
                                        FilterChip(
                                            selected = selectedMonth == null,
                                            onClick = {
                                                pendingDay = null
                                                selectedMonth = null
                                            },
                                            label = { Text("All · ${currentBounds.total}") },
                                        )
                                    }
                                    items(currentBounds.buckets, key = { it.month }) { bucket ->
                                        FilterChip(
                                            selected = selectedMonth == bucket.month,
                                            onClick = {
                                                pendingDay = null
                                                selectedMonth = if (selectedMonth == bucket.month) null else bucket.month
                                            },
                                            label = { Text("${bucket.month} · ${bucket.count}") },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                gridItems(
                    items = cells,
                    key = { it.key },
                    span = { cell ->
                        if (cell.isHeader) GridItemSpan(maxLineSpan) else GridItemSpan(1)
                    },
                ) { cell ->
                    val item = cell.item
                    if (item == null) {
                        Text(
                            text = cell.date,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 4.dp, vertical = 6.dp),
                        )
                    } else {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .aspectRatio(1f)
                                .background(Color(0xFF1E293B))
                                .clickable { viewerIndex = cell.itemIndex },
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

            val openIndex = viewerIndex
            if (openIndex != null && items.isNotEmpty()) {
                PhotoViewer(
                    items = items,
                    initialIndex = openIndex.coerceIn(0, items.lastIndex),
                    settings = settings,
                    api = api,
                    onClose = { viewerIndex = null },
                )
            }
        }
    }
}

private data class GalleryCell(
    val key: String,
    val date: String,
    val item: MediaItemDto? = null,
    val itemIndex: Int = -1,
) {
    val isHeader: Boolean get() = item == null
}

private fun buildGalleryCells(items: List<MediaItemDto>): List<GalleryCell> = buildList {
    var lastDate: String? = null
    items.forEachIndexed { index, item ->
        if (item.date != lastDate) {
            add(GalleryCell(key = "day:${item.date}", date = item.date))
            lastDate = item.date
        }
        add(
            GalleryCell(
                key = "photo:${item.filePath}",
                date = item.date,
                item = item,
                itemIndex = index,
            ),
        )
    }
}
