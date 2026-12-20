package com.spidgorny.travelphoto.ui

import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items as gridItems
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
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
import com.spidgorny.travelphoto.data.DaySummaryDto
import com.spidgorny.travelphoto.data.absoluteUrl
import kotlinx.coroutines.launch
import java.time.YearMonth

private data class YearBucket(val year: String, val count: Int)

@Composable
fun DayOverviewScreen(
    api: ApiClient,
    settings: AppSettings,
    bounds: BoundsResponse?,
    onBack: () -> Unit,
    onOpenDay: (String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val gridState = rememberLazyGridState()
    var currentBounds by remember(bounds) { mutableStateOf(bounds) }
    var selectedYear by remember { mutableStateOf<String?>(null) }
    var selectedMonth by remember { mutableStateOf<String?>(null) }
    var days by remember { mutableStateOf<List<DaySummaryDto>>(emptyList()) }
    var nextCursor by remember { mutableStateOf<String?>(null) }
    var total by remember { mutableStateOf(0) }
    var loading by remember { mutableStateOf(false) }
    var loadingMore by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }

    LaunchedEffect(settings.sectionName, settings.baseUrl) {
        if (currentBounds == null) {
            runCatching { api.loadBounds(settings.sectionName) }
                .onSuccess { currentBounds = it }
        }
    }

    val yearBuckets = remember(currentBounds) {
        currentBounds?.buckets
            ?.groupBy { it.month.take(4) }
            ?.map { (year, buckets) -> YearBucket(year, buckets.sumOf { it.count }) }
            ?.sortedByDescending { it.year }
            ?: emptyList()
    }
    val monthBuckets = remember(currentBounds, selectedYear) {
        val all = currentBounds?.buckets ?: emptyList()
        val year = selectedYear
        if (year == null) all else all.filter { it.month.startsWith("$year-") }
    }

    fun rangeForFilter(): Pair<String?, String?> {
        val month = selectedMonth
        if (month != null) {
            return runCatching {
                val yearMonth = YearMonth.parse(month)
                "${yearMonth}-01" to yearMonth.atEndOfMonth().toString()
            }.getOrDefault(null to null)
        }
        val year = selectedYear
        if (year != null) return "$year-01-01" to "$year-12-31"
        return null to null
    }

    suspend fun loadFirstPage() {
        if (loading) return
        loading = true
        error = ""
        days = emptyList()
        nextCursor = null
        total = 0
        try {
            val (from, to) = rangeForFilter()
            val page = api.loadDays(
                section = settings.sectionName,
                from = from,
                to = to,
                limit = 100,
            )
            days = page.days
            nextCursor = page.nextCursor
            total = page.total
            gridState.scrollToItem(0)
        } catch (caught: Exception) {
            error = caught.message ?: "Failed to load day overview"
            days = emptyList()
            nextCursor = null
            total = 0
        } finally {
            loading = false
        }
    }

    suspend fun loadMore() {
        val cursor = nextCursor ?: return
        if (loadingMore || loading) return
        loadingMore = true
        try {
            val (from, to) = rangeForFilter()
            val page = api.loadDays(
                section = settings.sectionName,
                cursor = cursor,
                from = from,
                to = to,
                limit = 100,
            )
            days = days + page.days
            nextCursor = page.nextCursor
            total = page.total
        } catch (caught: Exception) {
            error = caught.message ?: "Failed to load more days"
        } finally {
            loadingMore = false
        }
    }

    LaunchedEffect(settings.sectionName, settings.baseUrl, selectedYear, selectedMonth) {
        loadFirstPage()
    }

    BackHandler(onBack = onBack)
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = 120.dp),
        state = gridState,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(4.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        item(
            key = "overview-header",
            span = { GridItemSpan(maxLineSpan) },
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 8.dp, vertical = 6.dp),
            ) {
                Text(
                    "$total day" + (if (total == 1) "" else "s") + " · one cover per day",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                )
                if (currentBounds != null) {
                    LazyRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        contentPadding = PaddingValues(vertical = 2.dp),
                    ) {
                        item {
                            FilterChip(
                                selected = selectedYear == null,
                                onClick = {
                                    selectedYear = null
                                    selectedMonth = null
                                },
                                label = { Text("All years") },
                            )
                        }
                        items(yearBuckets, key = { it.year }) { bucket ->
                            val active = selectedYear == bucket.year
                            FilterChip(
                                selected = active,
                                onClick = {
                                    val next = if (active) null else bucket.year
                                    selectedYear = next
                                    val month = selectedMonth
                                    if (month != null && (next == null || !month.startsWith("$next-"))) {
                                        selectedMonth = null
                                    }
                                },
                                label = { Text("${bucket.year} · ${bucket.count}") },
                            )
                        }
                    }
                    LazyRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        contentPadding = PaddingValues(vertical = 2.dp),
                    ) {
                        item {
                            FilterChip(
                                selected = selectedMonth == null,
                                onClick = { selectedMonth = null },
                                label = { Text("All months") },
                            )
                        }
                        items(monthBuckets, key = { it.month }) { bucket ->
                            val active = selectedMonth == bucket.month
                            FilterChip(
                                selected = active,
                                onClick = {
                                    val next = if (active) null else bucket.month
                                    selectedMonth = next
                                    if (next != null) selectedYear = next.take(4)
                                },
                                label = { Text("${bucket.month} · ${bucket.count}") },
                            )
                        }
                    }
                }
            }
        }

        when {
            loading && days.isEmpty() -> {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(32.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        CircularProgressIndicator()
                    }
                }
            }
            error.isNotBlank() && days.isEmpty() -> {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(24.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier.padding(24.dp),
                        ) {
                            Text(error, color = MaterialTheme.colorScheme.error)
                            Spacer(Modifier.height(12.dp))
                            Button(onClick = { scope.launch { loadFirstPage() } }) {
                                Text("Retry")
                            }
                        }
                    }
                }
            }
            days.isEmpty() -> {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(24.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            "No days with photos in this range",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            else -> {
                gridItems(days, key = { it.date }) { day ->
                    DayCoverTile(day = day, settings = settings, onClick = { onOpenDay(day.date) })
                }
                if (nextCursor != null) {
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        LaunchedEffect(nextCursor) { loadMore() }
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
                if (error.isNotBlank() && days.isNotEmpty()) {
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
}

@Composable
private fun DayCoverTile(
    day: DaySummaryDto,
    settings: AppSettings,
    onClick: () -> Unit,
) {
    val context = LocalContext.current
    val cover = day.cover
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .aspectRatio(1f)
            .background(Color(0xFF1E293B))
            .clickable(onClick = onClick),
    ) {
        if (cover != null && cover.thumbnailUrl.isNotBlank()) {
            AsyncImage(
                model = ImageRequest.Builder(context)
                    .data(settings.absoluteUrl(cover.thumbnailUrl))
                    .crossfade(true)
                    .build(),
                contentDescription = "Day ${day.date}",
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        }
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth()
                .background(Color.Black.copy(alpha = 0.62f))
                .padding(horizontal = 6.dp, vertical = 4.dp),
        ) {
            Text(
                text = day.date,
                color = Color.White,
                fontWeight = FontWeight.SemiBold,
                fontSize = 13.sp,
            )
            Text(
                text = "${day.count} item" + if (day.count == 1) "" else "s",
                color = Color.White.copy(alpha = 0.82f),
                fontSize = 10.sp,
            )
        }
        if (cover?.mediaKind == "video") {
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
