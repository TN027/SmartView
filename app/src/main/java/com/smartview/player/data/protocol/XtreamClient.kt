package com.smartview.player.data.protocol

import com.google.gson.Gson
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.smartview.player.data.db.CategoryEntity
import com.smartview.player.data.db.ChannelEntity
import com.smartview.player.data.db.ContentType
import com.smartview.player.data.db.EpgProgramEntity
import com.smartview.player.data.db.EpisodeEntity
import com.smartview.player.data.db.MediaItemEntity
import com.smartview.player.data.db.PlaylistEntity
import com.smartview.player.data.network.StreamError
import com.smartview.player.data.security.ParentalManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.net.SocketTimeoutException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Standard Xtream Codes API client with strict separation between
 * Live TV, Movies (VOD), and Series, plus Catch-up / timeshift URLs.
 */
class XtreamClient(
    private val httpClient: OkHttpClient,
    private val gson: Gson = Gson()
) {

    fun normalizeBaseUrl(rawUrl: String): String {
        val cleaned = rawUrl.trim().trimEnd('/').removeSuffix("/player_api.php")
        return if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) {
            cleaned
        } else {
            "http://$cleaned"
        }
    }

    private suspend fun getBody(playlist: PlaylistEntity, action: String? = null, extra: Map<String, String> = emptyMap()): String =
        withContext(Dispatchers.IO) {
            val base = normalizeBaseUrl(playlist.serverUrl)
            val parsed = "$base/player_api.php".toHttpUrlOrNull()
                ?: throw StreamError.InvalidResponse("Invalid Xtream server URL")
            val urlBuilder = parsed.newBuilder()
                .addQueryParameter("username", playlist.username.trim())
                .addQueryParameter("password", playlist.password.trim())
            if (!action.isNullOrBlank()) urlBuilder.addQueryParameter("action", action)
            extra.forEach { (k, v) -> urlBuilder.addQueryParameter(k, v) }

            val req = Request.Builder().url(urlBuilder.build()).get().apply {
                if (playlist.userAgent.isNotBlank()) header("User-Agent", playlist.userAgent)
            }.build()

            try {
                httpClient.newCall(req).execute().use { resp ->
                    when (resp.code) {
                        401 -> throw StreamError.Unauthorized("Invalid Xtream credentials (HTTP 401)")
                        403 -> throw StreamError.Forbidden("Access denied by provider (HTTP 403)")
                        404 -> throw StreamError.NotFound("Xtream endpoint not found (HTTP 404)")
                        in 500..599 -> throw StreamError.Server(resp.code, "Server error (HTTP ${resp.code})")
                    }
                    resp.body?.string().orEmpty()
                }
            } catch (e: SocketTimeoutException) {
                throw StreamError.Timeout("Xtream server timed out")
            } catch (e: StreamError) {
                throw e
            } catch (e: IOException) {
                throw StreamError.Network("Network error: ${e.message}", e)
            }
        }

    suspend fun authenticate(playlist: PlaylistEntity): String {
        val body = getBody(playlist)
        val obj = runCatching { gson.fromJson(body, JsonObject::class.java) }.getOrNull()
            ?: throw StreamError.InvalidResponse("Invalid JSON returned by Xtream server")
        val user = obj.getAsJsonObject("user_info")
            ?: throw StreamError.Unauthorized("Missing user_info in authentication response")
        val auth = user.int("auth")
        if (auth != 1) {
            throw StreamError.Unauthorized("Account authentication failed")
        }
        val status = user.str("status")
        if (status.equals("Expired", ignoreCase = true) || status.equals("Disabled", ignoreCase = true)) {
            throw StreamError.Forbidden("Account status: $status")
        }
        return status.ifBlank { "Active" }
    }

    suspend fun getCategories(playlist: PlaylistEntity, action: String, contentType: String): List<CategoryEntity> {
        val body = getBody(playlist, action)
        val arr = runCatching { gson.fromJson(body, JsonArray::class.java) }.getOrNull() ?: return emptyList()
        return arr.mapIndexedNotNull { idx, el ->
            val obj = el.asJsonObjectOrNull() ?: return@mapIndexedNotNull null
            val id = obj.str("category_id")
            val name = obj.str("category_name")
            if (id.isBlank() || name.isBlank()) return@mapIndexedNotNull null
            CategoryEntity(
                playlistId = playlist.id,
                remoteId = id,
                name = name,
                contentType = contentType,
                sortOrder = idx,
                isAdult = ParentalManager.looksAdult(name),
                isHindi = CatalogClassifier.isHindi(name)
            )
        }
    }

    suspend fun getLiveStreams(playlist: PlaylistEntity): List<ChannelEntity> {
        val base = normalizeBaseUrl(playlist.serverUrl)
        val body = getBody(playlist, "get_live_streams")
        val arr = runCatching { gson.fromJson(body, JsonArray::class.java) }.getOrNull() ?: return emptyList()
        return arr.mapIndexedNotNull { idx, el ->
            val obj = el.asJsonObjectOrNull() ?: return@mapIndexedNotNull null
            val streamId = obj.str("stream_id")
            val name = obj.str("name")
            if (streamId.isBlank() || name.isBlank()) return@mapIndexedNotNull null
            val num = obj.int("num").takeIf { it > 0 } ?: (idx + 1)
            val streamUrl = "$base/live/${playlist.username.trim()}/${playlist.password.trim()}/$streamId.ts"
            ChannelEntity(
                playlistId = playlist.id,
                remoteId = streamId,
                number = num,
                name = name,
                normalizedName = name.lowercase(Locale.ROOT),
                categoryId = obj.str("category_id"),
                logoUrl = obj.str("stream_icon"),
                streamUrl = streamUrl,
                epgChannelId = obj.str("epg_channel_id").ifBlank { streamId },
                tvArchiveDays = if (obj.int("tv_archive") == 1) obj.int("tv_archive_duration").coerceAtLeast(1) else 0,
                isAdult = obj.int("is_adult") == 1 || ParentalManager.looksAdult(name),
                sortOrder = idx
            )
        }
    }

    suspend fun getMovies(playlist: PlaylistEntity): List<MediaItemEntity> {
        val base = normalizeBaseUrl(playlist.serverUrl)
        val body = getBody(playlist, "get_vod_streams")
        val arr = runCatching { gson.fromJson(body, JsonArray::class.java) }.getOrNull() ?: return emptyList()
        return arr.mapNotNull { el ->
            val obj = el.asJsonObjectOrNull() ?: return@mapNotNull null
            val streamId = obj.str("stream_id")
            val name = obj.str("name")
            if (streamId.isBlank() || name.isBlank()) return@mapNotNull null
            val ext = obj.str("container_extension").ifBlank { "mp4" }
            val streamUrl = "$base/movie/${playlist.username.trim()}/${playlist.password.trim()}/$streamId.$ext"
            MediaItemEntity(
                playlistId = playlist.id,
                remoteId = streamId,
                contentType = ContentType.MOVIE,
                title = name,
                categoryId = obj.str("category_id"),
                posterUrl = obj.str("stream_icon"),
                rating = obj.str("rating"),
                streamExtension = ext,
                streamUrl = streamUrl,
                isAdult = obj.int("is_adult") == 1 || ParentalManager.looksAdult(name),
                isHindi = CatalogClassifier.isHindi(name),
                addedAt = obj.long("added") * 1000L
            )
        }
    }

    suspend fun getSeries(playlist: PlaylistEntity): List<MediaItemEntity> {
        val body = getBody(playlist, "get_series")
        val arr = runCatching { gson.fromJson(body, JsonArray::class.java) }.getOrNull() ?: return emptyList()
        return arr.mapNotNull { el ->
            val obj = el.asJsonObjectOrNull() ?: return@mapNotNull null
            val id = obj.str("series_id")
            val name = obj.str("name")
            if (id.isBlank() || name.isBlank()) return@mapNotNull null
            val backdrops = obj.getAsJsonArrayOrEmpty("backdrop_path")
            val backdrop = if (backdrops.size() > 0) backdrops[0].asString else ""
            MediaItemEntity(
                playlistId = playlist.id,
                remoteId = id,
                contentType = ContentType.SERIES,
                title = name,
                categoryId = obj.str("category_id"),
                posterUrl = obj.str("cover"),
                backdropUrl = backdrop,
                year = obj.str("releaseDate").take(4),
                rating = obj.str("rating"),
                plot = obj.str("plot"),
                cast = obj.str("cast"),
                director = obj.str("director"),
                genre = obj.str("genre"),
                isAdult = ParentalManager.looksAdult(name),
                isHindi = CatalogClassifier.isHindi(name, obj.str("genre")),
                addedAt = obj.long("last_modified") * 1000L
            )
        }
    }

    suspend fun getVodInfo(playlist: PlaylistEntity, movieId: String): JsonObject? {
        val body = getBody(playlist, "get_vod_info", mapOf("vod_id" to movieId))
        return runCatching { gson.fromJson(body, JsonObject::class.java)?.getAsJsonObject("info") }.getOrNull()
    }

    suspend fun getSeriesEpisodes(playlist: PlaylistEntity, seriesId: String): List<EpisodeEntity> {
        val base = normalizeBaseUrl(playlist.serverUrl)
        val body = getBody(playlist, "get_series_info", mapOf("series_id" to seriesId))
        val root = runCatching { gson.fromJson(body, JsonObject::class.java) }.getOrNull() ?: return emptyList()
        val episodesObj = root.getAsJsonObject("episodes") ?: return emptyList()
        val result = mutableListOf<EpisodeEntity>()
        episodesObj.entrySet().forEach { (seasonKey, element) ->
            val seasonNum = seasonKey.toIntOrNull() ?: 1
            val epArray = if (element.isJsonArray) element.asJsonArray else return@forEach
            epArray.forEachIndexed { idx, epEl ->
                val ep = epEl.asJsonObjectOrNull() ?: return@forEachIndexed
                val epId = ep.str("id")
                if (epId.isBlank()) return@forEachIndexed
                val epNum = ep.int("episode_num").takeIf { it > 0 } ?: (idx + 1)
                val ext = ep.str("container_extension").ifBlank { "mp4" }
                val info = ep.getAsJsonObject("info")
                val url = "$base/series/${playlist.username.trim()}/${playlist.password.trim()}/$epId.$ext"
                result.add(
                    EpisodeEntity(
                        playlistId = playlist.id,
                        seriesRemoteId = seriesId,
                        seasonNumber = seasonNum,
                        episodeNumber = epNum,
                        remoteId = epId,
                        title = ep.str("title").ifBlank { "Episode $epNum" },
                        plot = info?.str("plot").orEmpty(),
                        streamUrl = url,
                        streamExtension = ext,
                        durationSeconds = info?.int("duration_secs") ?: 0,
                        airDate = info?.str("releasedate").orEmpty(),
                        stillUrl = info?.str("movie_image").orEmpty()
                    )
                )
            }
        }
        return result.sortedWith(compareBy({ it.seasonNumber }, { it.episodeNumber }))
    }

    suspend fun getShortEpg(playlist: PlaylistEntity, streamId: String, epgChannelId: String): List<EpgProgramEntity> {
        val body = getBody(playlist, "get_short_epg", mapOf("stream_id" to streamId, "limit" to "20"))
        val root = runCatching { gson.fromJson(body, JsonObject::class.java) }.getOrNull() ?: return emptyList()
        val arr = root.getAsJsonArray("epg_listings") ?: return emptyList()
        return arr.mapNotNull { el ->
            val obj = el.asJsonObjectOrNull() ?: return@mapNotNull null
            val start = obj.long("start_timestamp") * 1000L
            val end = obj.long("stop_timestamp") * 1000L
            val rawTitle = decodeBase64IfNeeded(obj.str("title"))
            val rawDesc = decodeBase64IfNeeded(obj.str("description"))
            if (start <= 0L || end <= start || rawTitle.isBlank()) return@mapNotNull null
            EpgProgramEntity(
                playlistId = playlist.id,
                epgChannelId = epgChannelId,
                channelRemoteId = streamId,
                title = rawTitle,
                description = rawDesc,
                startTimeMs = start,
                endTimeMs = end,
                hasArchive = obj.int("has_archive") == 1
            )
        }
    }

    fun buildCatchupUrl(
        playlist: PlaylistEntity,
        streamId: String,
        startTimeMs: Long,
        durationMinutes: Int
    ): String {
        val base = normalizeBaseUrl(playlist.serverUrl)
        val fmt = SimpleDateFormat("yyyy-MM-dd:HH-mm", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val startStr = fmt.format(Date(startTimeMs))
        val dur = durationMinutes.coerceAtLeast(1)
        return "$base/timeshift/${playlist.username.trim()}/${playlist.password.trim()}/$dur/$startStr/$streamId.ts"
    }

    fun xmltvUrl(playlist: PlaylistEntity): String {
        val base = normalizeBaseUrl(playlist.serverUrl)
        return "$base/xmltv.php?username=${playlist.username.trim()}&password=${playlist.password.trim()}"
    }

    private fun decodeBase64IfNeeded(value: String): String {
        if (value.isBlank()) return ""
        return runCatching {
            val decoded = android.util.Base64.decode(value, android.util.Base64.DEFAULT)
            val str = String(decoded, Charsets.UTF_8)
            if (str.all { it >= ' ' || it == '\n' || it == '\r' || it == '\t' } && str.isNotBlank()) str else value
        }.getOrDefault(value)
    }
}
