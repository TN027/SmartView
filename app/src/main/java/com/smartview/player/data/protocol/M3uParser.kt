package com.smartview.player.data.protocol

import com.smartview.player.data.db.CategoryEntity
import com.smartview.player.data.db.ChannelEntity
import com.smartview.player.data.db.ContentType
import com.smartview.player.data.db.MediaItemEntity
import com.smartview.player.data.network.StreamError
import com.smartview.player.data.security.ParentalManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.Locale

/**
 * Streaming M3U / M3U8 parser capable of ingesting 100k-300k entries
 * in constant memory with strict Live / Movie / Series separation.
 */
class M3uParser(private val httpClient: OkHttpClient) {

    data class ParseResult(
        val liveCount: Int,
        val movieCount: Int,
        val seriesCount: Int,
        val detectedEpgUrl: String
    )

    suspend fun parseAndImport(
        playlistId: Long,
        playlistUrl: String,
        userAgent: String,
        batchSize: Int = 2000,
        onCategories: suspend (List<CategoryEntity>) -> Unit,
        onChannels: suspend (List<ChannelEntity>) -> Unit,
        onMovies: suspend (List<MediaItemEntity>) -> Unit,
        onSeries: suspend (List<MediaItemEntity>) -> Unit
    ): ParseResult = withContext(Dispatchers.IO) {
        val req = Request.Builder().url(playlistUrl.trim()).get().apply {
            if (userAgent.isNotBlank()) header("User-Agent", userAgent)
        }.build()

        httpClient.newCall(req).execute().use { resp ->
            when (resp.code) {
                403 -> throw StreamError.Forbidden("M3U playlist rejected (HTTP 403)")
                404 -> throw StreamError.NotFound("M3U playlist not found (HTTP 404)")
                in 500..599 -> throw StreamError.Server(resp.code, "M3U server error (HTTP ${resp.code})")
            }
            val body = resp.body ?: throw StreamError.InvalidResponse("Empty M3U playlist body")
            BufferedReader(InputStreamReader(body.byteStream(), Charsets.UTF_8), 64 * 1024).use { reader ->
                val channels = ArrayList<ChannelEntity>(batchSize)
                val movies = ArrayList<MediaItemEntity>(batchSize)
                val series = ArrayList<MediaItemEntity>(batchSize)
                val seenCategories = LinkedHashMap<String, CategoryEntity>()

                var liveCount = 0
                var movieCount = 0
                var seriesCount = 0
                var detectedEpgUrl = ""

                var pendingExtInf: String? = null
                var lineNum = 0

                while (true) {
                    val rawLine = reader.readLine() ?: break
                    val line = rawLine.trim()
                    if (line.isEmpty()) continue

                    if (line.startsWith("#EXTM3U", ignoreCase = true)) {
                        detectedEpgUrl = extractAttr(line, "url-tvg")
                            .ifBlank { extractAttr(line, "x-tvg-url") }
                        continue
                    }

                    if (line.startsWith("#EXTINF:", ignoreCase = true)) {
                        pendingExtInf = line
                        continue
                    }

                    if (line.startsWith("#")) continue

                    // Stream URL line
                    val extInf = pendingExtInf ?: continue
                    pendingExtInf = null
                    lineNum++

                    val title = extInf.substringAfterLast(",").trim().ifBlank { "Item $lineNum" }
                    val group = extractAttr(extInf, "group-title").ifBlank { "General" }
                    val logo = extractAttr(extInf, "tvg-logo")
                    val tvgId = extractAttr(extInf, "tvg-id")
                    val catchupDays = extractAttr(extInf, "catchup-days").toIntOrNull() ?: 0
                    val catchupSource = extractAttr(extInf, "catchup-source")
                    val isAdult = ParentalManager.looksAdult(group) || ParentalManager.looksAdult(title)

                    val contentType = classifyEntry(line, group, title)
                    val catKey = "$contentType::$group"
                    if (!seenCategories.containsKey(catKey)) {
                        seenCategories[catKey] = CategoryEntity(
                            playlistId = playlistId,
                            remoteId = group,
                            name = group,
                            contentType = contentType,
                            sortOrder = seenCategories.size,
                            isAdult = ParentalManager.looksAdult(group),
                            isHindi = CatalogClassifier.isHindi(group)
                        )
                    }

                    val remoteId = "${lineNum}_${title.hashCode()}"
                    when (contentType) {
                        ContentType.SERIES -> {
                            seriesCount++
                            series.add(
                                MediaItemEntity(
                                    playlistId = playlistId,
                                    remoteId = remoteId,
                                    contentType = ContentType.SERIES,
                                    title = title,
                                    categoryId = group,
                                    posterUrl = logo,
                                    streamUrl = line,
                                    streamExtension = extractExt(line),
                                    isAdult = isAdult,
                                    isHindi = CatalogClassifier.isHindi(title, group),
                                    addedAt = System.currentTimeMillis() - lineNum
                                )
                            )
                            if (series.size >= batchSize) {
                                onSeries(ArrayList(series))
                                series.clear()
                            }
                        }

                        ContentType.MOVIE -> {
                            movieCount++
                            movies.add(
                                MediaItemEntity(
                                    playlistId = playlistId,
                                    remoteId = remoteId,
                                    contentType = ContentType.MOVIE,
                                    title = title,
                                    categoryId = group,
                                    posterUrl = logo,
                                    streamUrl = line,
                                    streamExtension = extractExt(line),
                                    isAdult = isAdult,
                                    isHindi = CatalogClassifier.isHindi(title, group),
                                    addedAt = System.currentTimeMillis() - lineNum
                                )
                            )
                            if (movies.size >= batchSize) {
                                onMovies(ArrayList(movies))
                                movies.clear()
                            }
                        }

                        else -> {
                            liveCount++
                            channels.add(
                                ChannelEntity(
                                    playlistId = playlistId,
                                    remoteId = remoteId,
                                    number = liveCount,
                                    name = title,
                                    normalizedName = title.lowercase(Locale.ROOT),
                                    categoryId = group,
                                    logoUrl = logo,
                                    streamUrl = line,
                                    epgChannelId = tvgId.ifBlank { title },
                                    tvArchiveDays = catchupDays,
                                    catchupSource = catchupSource,
                                    isAdult = isAdult,
                                    sortOrder = liveCount
                                )
                            )
                            if (channels.size >= batchSize) {
                                onChannels(ArrayList(channels))
                                channels.clear()
                            }
                        }
                    }
                }

                if (seenCategories.isNotEmpty()) onCategories(seenCategories.values.toList())
                if (channels.isNotEmpty()) onChannels(channels)
                if (movies.isNotEmpty()) onMovies(movies)
                if (series.isNotEmpty()) onSeries(series)

                ParseResult(liveCount, movieCount, seriesCount, detectedEpgUrl)
            }
        }
    }

    private fun classifyEntry(url: String, group: String, title: String): String {
        val u = url.lowercase(Locale.ROOT)
        val g = group.lowercase(Locale.ROOT)
        val t = title.lowercase(Locale.ROOT)

        if (u.contains("/series/") || CatalogClassifier.isSeriesTitle(t) || CatalogClassifier.isSeriesCategory(g)) {
            return ContentType.SERIES
        }
        if (u.contains("/movie/") || g.contains("movie") || g.contains("vod") || g.contains("cinema") ||
            u.endsWith(".mp4") || u.endsWith(".mkv") || u.endsWith(".avi")
        ) {
            return ContentType.MOVIE
        }
        return ContentType.LIVE
    }

    private fun extractAttr(line: String, key: String): String {
        val pattern = Regex("${Regex.escape(key)}=\"([^\"]*)\"", RegexOption.IGNORE_CASE)
        return pattern.find(line)?.groupValues?.getOrNull(1)?.trim().orEmpty()
    }

    private fun extractExt(url: String): String {
        val clean = url.substringBefore("?")
        val ext = clean.substringAfterLast(".", "mp4").lowercase(Locale.ROOT)
        return if (ext.length in 2..5) ext else "mp4"
    }

    companion object {
        private val seriesRegex = Regex("""\bs\d{1,2}\s*e\d{1,3}\b""", RegexOption.IGNORE_CASE)
    }
}
