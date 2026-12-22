package com.smartview.player.data.protocol

import com.google.gson.Gson
import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.smartview.player.data.db.CategoryEntity
import com.smartview.player.data.db.ChannelEntity
import com.smartview.player.data.db.ContentType
import com.smartview.player.data.db.EpgProgramEntity
import com.smartview.player.data.db.EpisodeEntity
import com.smartview.player.data.db.MediaItemEntity
import com.smartview.player.data.db.PlaylistEntity
import com.smartview.player.data.network.ResolvedStream
import com.smartview.player.data.network.StreamError
import com.smartview.player.data.security.ParentalManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.ConcurrentHashMap

/**
 * Stalker / Ministra Portal API client supporting MAC address, Device ID,
 * Device ID2, Serial Number, Signature, automatic token refresh, VOD/Series
 * strict separation, EPG, catch-up, and stream link resolution.
 */
class StalkerClient(
    private val httpClient: OkHttpClient,
    private val gson: Gson = Gson()
) {
    // Remembers the working endpoint path per normalized user URL (e.g. /portal.php vs /server/load.php)
    private val discoveredEndpoints = ConcurrentHashMap<String, String>()

    private fun cleanRawUrl(rawUrl: String): String {
        val cleaned = rawUrl.trim().substringBefore("?").substringBefore("#").trimEnd('/')
        return if (cleaned.startsWith("http://", ignoreCase = true) || cleaned.startsWith("https://", ignoreCase = true)) {
            cleaned
        } else {
            "http://$cleaned"
        }
    }

    fun normalizePortalEndpoint(rawUrl: String): String {
        val key = cleanRawUrl(rawUrl)
        discoveredEndpoints[key]?.let { return it }
        return candidateEndpoints(rawUrl).first()
    }

    /**
     * Generates all standard Stalker / Ministra API endpoint candidates for [rawUrl]
     * in priority order so portals using `/server/load.php`, `/stalker_portal/server/load.php`,
     * `/c/server/load.php`, etc. never fail with HTTP 404.
     */
    fun candidateEndpoints(rawUrl: String): List<String> {
        val withScheme = cleanRawUrl(rawUrl)
        val candidates = LinkedHashSet<String>()

        if (withScheme.endsWith(".php", ignoreCase = true)) {
            candidates.add(withScheme)
        }

        val stripped = withScheme
            .replace(Regex("/index\\.html?$", RegexOption.IGNORE_CASE), "")
            .trimEnd('/')
        val base = when {
            stripped.endsWith("/c", ignoreCase = true) -> stripped.dropLast(2).trimEnd('/')
            stripped.endsWith(".php", ignoreCase = true) -> stripped.substringBeforeLast("/").trimEnd('/')
            else -> stripped
        }
        val cleanBase = base.removeSuffix("/server").trimEnd('/')

        val parsed = withScheme.toHttpUrlOrNull()
        val origin = if (parsed != null) {
            val defaultPort = (parsed.scheme == "http" && parsed.port == 80) ||
                (parsed.scheme == "https" && parsed.port == 443)
            if (defaultPort) "${parsed.scheme}://${parsed.host}" else "${parsed.scheme}://${parsed.host}:${parsed.port}"
        } else {
            cleanBase
        }

        // Subpath-aware candidates first
        listOf(cleanBase, origin).distinct().forEach { root ->
            if (root.isBlank()) return@forEach
            candidates.add("$root/portal.php")
            candidates.add("$root/server/load.php")
            candidates.add("$root/stalker_portal/server/load.php")
            candidates.add("$root/c/server/load.php")
            candidates.add("$root/c/portal.php")
            candidates.add("$root/stalker_portal/portal.php")
            candidates.add("$root/load.php")
        }

        return candidates.toList()
    }

    private fun buildCookie(playlist: PlaylistEntity, token: String = ""): String {
        val mac = URLEncoder.encode(playlist.macAddress.trim(), "UTF-8")
        val tz = URLEncoder.encode(TimeZone.getDefault().id, "UTF-8")
        val base = "mac=$mac; stb_lang=en; timezone=$tz"
        return if (token.isNotBlank()) "$base; adid=${playlist.deviceId.take(16)}" else base
    }

    private fun baseHeaders(
        playlist: PlaylistEntity,
        token: String,
        endpoint: String = normalizePortalEndpoint(playlist.serverUrl)
    ): Map<String, String> {
        val portalOrigin = endpoint
            .substringBefore("/server/load.php")
            .substringBefore("/portal.php")
            .substringBefore("/load.php")
            .removeSuffix("/c")
            .trimEnd('/')
        val referrer = "$portalOrigin/c/"
        val ua = playlist.userAgent.ifBlank {
            "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3"
        }
        return buildMap {
            put("User-Agent", ua)
            put("X-User-Agent", "Model: MAG250; Link: WiFi")
            put("Cookie", buildCookie(playlist, token))
            put("Referer", referrer)
            put("Accept", "application/json, */*")
            if (token.isNotBlank()) {
                put("Authorization", "Bearer $token")
            }
        }
    }

    private suspend fun executeJson(
        playlist: PlaylistEntity,
        token: String,
        params: Map<String, String>,
        endpointOverride: String? = null
    ): JsonObject = withContext(Dispatchers.IO) {
        val endpoint = endpointOverride ?: normalizePortalEndpoint(playlist.serverUrl)
        val httpUrl = endpoint.toHttpUrlOrNull()
            ?: throw StreamError.InvalidResponse("Invalid Stalker Portal URL: ${playlist.serverUrl}")
        val builder = httpUrl.newBuilder()
        params.forEach { (k, v) -> builder.addQueryParameter(k, v) }
        builder.addQueryParameter("JsHttpRequest", "1-xml")

        val reqBuilder = Request.Builder().url(builder.build()).get()
        baseHeaders(playlist, token, endpoint).forEach { (k, v) -> reqBuilder.header(k, v) }

        try {
            httpClient.newCall(reqBuilder.build()).execute().use { resp ->
                when (resp.code) {
                    401 -> throw StreamError.Unauthorized("Stalker session unauthorized (HTTP 401)")
                    403 -> throw StreamError.Forbidden("Stalker portal returned HTTP 403")
                    404 -> throw StreamError.NotFound("Stalker endpoint not found (HTTP 404) at $endpoint")
                    405 -> throw StreamError.NotFound("Endpoint rejected GET (HTTP 405) at $endpoint")
                    in 500..599 -> throw StreamError.Server(resp.code, "Portal server error (HTTP ${resp.code})")
                }
                val body = resp.body?.string().orEmpty().trim()
                if (body.isEmpty()) {
                    throw StreamError.Unauthorized("Empty portal response — session may be expired")
                }
                if (body.equals("Authorization failed.", ignoreCase = true)) {
                    throw StreamError.Unauthorized("Portal authorization failed")
                }
                try {
                    gson.fromJson(body, JsonObject::class.java)
                        ?: throw StreamError.InvalidResponse("Invalid JSON from portal")
                } catch (e: Exception) {
                    if (body.contains("Authorization failed", ignoreCase = true)) {
                        throw StreamError.Unauthorized("Portal authorization failed")
                    }
                    throw StreamError.InvalidResponse("Malformed portal JSON response")
                }
            }
        } catch (e: SocketTimeoutException) {
            throw StreamError.Timeout("Stalker portal timed out")
        } catch (e: StreamError) {
            throw e
        } catch (e: IOException) {
            throw StreamError.Network("Network error contacting portal: ${e.message}", e)
        }
    }

    /**
     * Performs Stalker handshake across all standard endpoint paths (automatically
     * resolving HTTP 404 differences like `/portal.php` vs `/server/load.php` vs
     * `/stalker_portal/server/load.php`) + sends MAC, Device ID, Device ID2,
     * Serial Number, and Signature.
     */
    suspend fun handshake(playlist: PlaylistEntity): String {
        val rawKey = cleanRawUrl(playlist.serverUrl)
        val candidates = buildList {
            discoveredEndpoints[rawKey]?.let { add(it) }
            candidateEndpoints(playlist.serverUrl).forEach { if (!contains(it)) add(it) }
        }

        val handshakeParams = mapOf(
            "type" to "stb",
            "action" to "handshake",
            "token" to playlist.authToken.ifBlank { "" },
            "prehash" to "0"
        )

        var workingEndpoint: String? = null
        var js: JsonObject? = null
        var lastError: Throwable? = null
        val tried = mutableListOf<String>()

        for (candidate in candidates) {
            tried.add(candidate.substringAfter("://").substringAfter("/", "/"))
            val attempt = runCatching { executeJson(playlist, "", handshakeParams, endpointOverride = candidate) }
            if (attempt.isSuccess) {
                val obj = attempt.getOrThrow().getAsJsonObject("js")
                val tk = obj?.str("token").orEmpty()
                if (obj != null && tk.isNotBlank()) {
                    workingEndpoint = candidate
                    js = obj
                    break
                } else {
                    lastError = StreamError.Unauthorized("Handshake returned empty token at $candidate")
                }
            } else {
                val err = attempt.exceptionOrNull()
                lastError = err
                // Continue probing alternate paths on 404/405/HTML/non-JSON responses
                if (err is StreamError.NotFound || err is StreamError.InvalidResponse) {
                    continue
                }
                // Stop immediately on real network timeout, unreachable host, or explicit 401/403
                if (err is StreamError.Forbidden || err is StreamError.Unauthorized || err is StreamError.Timeout || err is StreamError.Network) {
                    throw err
                }
            }
        }

        val resolvedEndpoint = workingEndpoint ?: run {
            discoveredEndpoints.remove(rawKey)
            val detail = tried.distinct().take(6).joinToString(", ")
            throw StreamError.NotFound(
                "Stalker endpoint not found (HTTP 404). Tried: $detail. ${lastError?.message.orEmpty()}".trim()
            )
        }
        val handshakeJs = js ?: throw StreamError.InvalidResponse("Handshake missing 'js' object")
        val token = handshakeJs.str("token")
        discoveredEndpoints[rawKey] = resolvedEndpoint

        // Send device profile identifiers when available
        val metrics = JsonObject().apply {
            addProperty("mac", playlist.macAddress.trim())
            addProperty("sn", playlist.serialNumber.trim())
            addProperty("model", "MAG254")
            addProperty("type", "STB")
            addProperty("uid", playlist.deviceId.trim())
            addProperty("device_id", playlist.deviceId.trim())
            addProperty("device_id2", playlist.deviceId2.trim())
            addProperty("signature", playlist.signature.trim())
            addProperty("random", handshakeJs.str("random"))
        }
        runCatching {
            executeJson(
                playlist = playlist,
                token = token,
                endpointOverride = resolvedEndpoint,
                params = mapOf(
                    "type" to "stb",
                    "action" to "get_profile",
                    "hd" to "1",
                    "ver" to "ImageDescription: 0.2.18-r14-pub-250; ImageDate: Fri Jan 15 15:20:44 EET 2016; PORTAL version: 5.1.0; API Version: JS API version: 328;",
                    "num_banks" to "2",
                    "sn" to playlist.serialNumber.trim(),
                    "stb_type" to "MAG254",
                    "client_type" to "STB",
                    "image_version" to "218",
                    "video_out" to "hdmi",
                    "device_id" to playlist.deviceId.trim(),
                    "device_id2" to playlist.deviceId2.trim(),
                    "signature" to playlist.signature.trim(),
                    "auth_second_step" to "1",
                    "hw_version" to "1.7-BD-00",
                    "not_valid_token" to "0",
                    "metrics" to gson.toJson(metrics),
                    "hw_version_2" to playlist.deviceId.trim(),
                    "timestamp" to (System.currentTimeMillis() / 1000L).toString(),
                    "api_signature" to "262"
                )
            )
        }
        return token
    }

    suspend fun getLiveCategories(playlist: PlaylistEntity, token: String): List<CategoryEntity> {
        val resp = executeJson(playlist, token, mapOf("type" to "itv", "action" to "get_genres"))
        val arr = resp.getAsJsonArray("js") ?: return emptyList()
        return arr.mapIndexedNotNull { idx, el ->
            val obj = el.asJsonObjectOrNull() ?: return@mapIndexedNotNull null
            val id = obj.str("id")
            val title = obj.str("title")
            if (id.isBlank() || id == "*" || title.isBlank()) return@mapIndexedNotNull null
            CategoryEntity(
                playlistId = playlist.id,
                remoteId = id,
                name = title,
                contentType = ContentType.LIVE,
                sortOrder = idx,
                isAdult = obj.int("censored") == 1 || ParentalManager.looksAdult(title)
            )
        }
    }

    suspend fun getAllLiveChannels(playlist: PlaylistEntity, token: String): List<ChannelEntity> {
        val resp = executeJson(
            playlist,
            token,
            mapOf("type" to "itv", "action" to "get_all_channels", "force_ch_link_check" to "")
        )
        val data = resp.getAsJsonObject("js")?.getAsJsonArray("data") ?: return emptyList()
        return data.mapIndexedNotNull { idx, el ->
            val obj = el.asJsonObjectOrNull() ?: return@mapIndexedNotNull null
            val id = obj.str("id")
            val name = obj.str("name")
            if (id.isBlank() || name.isBlank()) return@mapIndexedNotNull null
            val num = obj.int("number").takeIf { it > 0 } ?: (idx + 1)
            val archiveDays = if (obj.int("enable_tv_archive") == 1) {
                obj.int("tv_archive_duration").let { dur ->
                    if (dur >= 24) dur / 24 else 3
                }
            } else {
                0
            }
            ChannelEntity(
                playlistId = playlist.id,
                remoteId = id,
                number = num,
                name = name,
                normalizedName = name.lowercase(Locale.ROOT),
                categoryId = obj.str("tv_genre_id"),
                logoUrl = resolveLogoUrl(playlist, obj.str("logo")),
                cmd = obj.str("cmd"),
                epgChannelId = obj.str("xmltv_id").ifBlank { id },
                tvArchiveDays = archiveDays,
                isAdult = obj.int("censored") == 1 || ParentalManager.looksAdult(name),
                sortOrder = idx
            )
        }
    }

    suspend fun getVodCategories(playlist: PlaylistEntity, token: String, type: String): List<CategoryEntity> {
        val resp = executeJson(playlist, token, mapOf("type" to type, "action" to "get_categories"))
        val arr = resp.getAsJsonArray("js") ?: return emptyList()
        val contentType = if (type == "series") ContentType.SERIES else ContentType.MOVIE
        return arr.mapIndexedNotNull { idx, el ->
            val obj = el.asJsonObjectOrNull() ?: return@mapIndexedNotNull null
            val id = obj.str("id")
            val title = obj.str("title")
            if (id.isBlank() || id == "*" || title.isBlank()) return@mapIndexedNotNull null
            CategoryEntity(
                playlistId = playlist.id,
                remoteId = id,
                name = title,
                contentType = contentType,
                sortOrder = idx,
                isAdult = obj.int("censored") == 1 || ParentalManager.looksAdult(title)
            )
        }
    }

    /**
     * Streams paginated Stalker VOD/Series items into [onBatch] so large catalogs
     * can be imported with low RAM usage. Deduplicates page loops for portals
     * that ignore the `p` parameter.
     */
    suspend fun fetchCatalogPaged(
        playlist: PlaylistEntity,
        token: String,
        stalkerType: String, // "vod" or "series"
        categoryId: String? = null,
        maxPages: Int = 500,
        onBatch: suspend (List<MediaItemEntity>) -> Unit
    ): Int {
        val contentType = if (stalkerType == "series") ContentType.SERIES else ContentType.MOVIE
        var page = 1
        var totalImported = 0
        var totalItems = Int.MAX_VALUE
        var pageSize = 14
        var lastFirstId = ""

        while (page <= maxPages && totalImported < totalItems) {
            val params = buildMap {
                put("type", stalkerType)
                put("action", "get_ordered_list")
                put("sortby", "added")
                put("p", page.toString())
                if (!categoryId.isNullOrBlank()) {
                    put("category", categoryId)
                }
            }
            val resp = executeJson(playlist, token, params)
            val js = resp.getAsJsonObject("js") ?: break
            val reportedTotal = js.int("total_items")
            if (reportedTotal > 0) totalItems = reportedTotal
            val maxItems = js.int("max_page_items")
            if (maxItems > 0) pageSize = maxItems
            val arr = js.getAsJsonArray("data") ?: break
            if (arr.size() == 0) break

            val firstId = arr[0].asJsonObjectOrNull()?.str("id").orEmpty()
            if (firstId.isNotBlank() && firstId == lastFirstId) break
            lastFirstId = firstId

            val batch = arr.mapNotNull { el ->
                val obj = el.asJsonObjectOrNull() ?: return@mapNotNull null
                val id = obj.str("id")
                val title = obj.str("name").ifBlank { obj.str("o_name") }
                if (id.isBlank() || title.isBlank()) return@mapNotNull null
                val isSeriesItem = obj.int("is_series") == 1 || stalkerType == "series"
                // Enforce strict separation between Movies and Series
                val resolvedType = if (isSeriesItem) ContentType.SERIES else ContentType.MOVIE
                if (resolvedType != contentType) return@mapNotNull null

                MediaItemEntity(
                    playlistId = playlist.id,
                    remoteId = id,
                    contentType = contentType,
                    title = title,
                    categoryId = obj.str("category_id"),
                    posterUrl = resolveLogoUrl(playlist, obj.str("screenshot_uri")),
                    year = obj.str("year"),
                    rating = obj.str("rating_imdb").ifBlank { obj.str("rating_kinopoisk") },
                    plot = obj.str("description"),
                    cast = obj.str("actors"),
                    director = obj.str("director"),
                    genre = obj.str("genres_str"),
                    durationSeconds = obj.int("time") * 60,
                    cmd = obj.str("cmd"),
                    isAdult = obj.int("censored") == 1 || ParentalManager.looksAdult(title),
                    addedAt = parseAddedTimestamp(obj.str("added"))
                )
            }
            if (batch.isNotEmpty()) {
                onBatch(batch)
                totalImported += batch.size
            }
            if (arr.size() < pageSize) break
            page++
        }
        return totalImported
    }

    suspend fun getSeriesEpisodes(
        playlist: PlaylistEntity,
        token: String,
        seriesRemoteId: String
    ): List<EpisodeEntity> {
        val episodes = mutableListOf<EpisodeEntity>()
        val seasonsResp = runCatching {
            executeJson(
                playlist,
                token,
                mapOf(
                    "type" to "series",
                    "action" to "get_ordered_list",
                    "movie_id" to seriesRemoteId,
                    "season_id" to "0",
                    "episode_id" to "0",
                    "p" to "1"
                )
            )
        }.getOrElse {
            executeJson(
                playlist,
                token,
                mapOf(
                    "type" to "vod",
                    "action" to "get_ordered_list",
                    "movie_id" to seriesRemoteId,
                    "p" to "1"
                )
            )
        }
        val seasonData = seasonsResp.getAsJsonObject("js")?.getAsJsonArray("data") ?: return emptyList()
        seasonData.forEachIndexed { sIdx, sEl ->
            val sObj = sEl.asJsonObjectOrNull() ?: return@forEachIndexed
            val seasonId = sObj.str("id")
            val seasonNum = sObj.int("season_number").takeIf { it > 0 } ?: (sIdx + 1)
            val epSeries = sObj.getAsJsonArray("series")
            if (epSeries != null && epSeries.size() > 0) {
                val cmd = sObj.str("cmd")
                epSeries.forEach { epVal ->
                    val epNum = runCatching { epVal.asInt }.getOrDefault(0)
                    if (epNum > 0) {
                        episodes.add(
                            EpisodeEntity(
                                playlistId = playlist.id,
                                seriesRemoteId = seriesRemoteId,
                                seasonNumber = seasonNum,
                                episodeNumber = epNum,
                                remoteId = "${seriesRemoteId}_${seasonId}_$epNum",
                                title = "Episode $epNum",
                                cmd = cmd,
                                streamExtension = "ts"
                            )
                        )
                    }
                }
            } else if (seasonId.isNotBlank() && sObj.int("is_season") == 1) {
                // Two-step Stalker fetch: query episodes inside this season
                val epResp = runCatching {
                    executeJson(
                        playlist,
                        token,
                        mapOf(
                            "type" to "series",
                            "action" to "get_ordered_list",
                            "movie_id" to seriesRemoteId,
                            "season_id" to seasonId,
                            "episode_id" to "0",
                            "p" to "1"
                        )
                    )
                }.getOrNull()
                val epData = epResp?.getAsJsonObject("js")?.getAsJsonArray("data")
                epData?.forEachIndexed { eIdx, eEl ->
                    val eObj = eEl.asJsonObjectOrNull() ?: return@forEachIndexed
                    val epNum = eObj.int("series_number").takeIf { it > 0 } ?: (eIdx + 1)
                    val epId = eObj.str("id").ifBlank { "${seriesRemoteId}_${seasonId}_$epNum" }
                    episodes.add(
                        EpisodeEntity(
                            playlistId = playlist.id,
                            seriesRemoteId = seriesRemoteId,
                            seasonNumber = seasonNum,
                            episodeNumber = epNum,
                            remoteId = epId,
                            title = eObj.str("name").ifBlank { "Episode $epNum" },
                            plot = eObj.str("description"),
                            cmd = eObj.str("cmd").ifBlank { sObj.str("cmd") },
                            durationSeconds = eObj.int("time") * 60
                        )
                    )
                }
            } else {
                // Single-level episode object fallback
                val epNum = sObj.int("series_number").takeIf { it > 0 } ?: (sIdx + 1)
                episodes.add(
                    EpisodeEntity(
                        playlistId = playlist.id,
                        seriesRemoteId = seriesRemoteId,
                        seasonNumber = 1,
                        episodeNumber = epNum,
                        remoteId = seasonId.ifBlank { "${seriesRemoteId}_1_$epNum" },
                        title = sObj.str("name").ifBlank { "Episode $epNum" },
                        plot = sObj.str("description"),
                        cmd = sObj.str("cmd"),
                        durationSeconds = sObj.int("time") * 60
                    )
                )
            }
        }
        return episodes
    }

    suspend fun getShortEpg(
        playlist: PlaylistEntity,
        token: String,
        channelRemoteId: String,
        epgChannelId: String
    ): List<EpgProgramEntity> {
        val resp = executeJson(
            playlist,
            token,
            mapOf(
                "type" to "itv",
                "action" to "get_short_epg",
                "ch_id" to channelRemoteId,
                "size" to "15"
            )
        )
        val arr = resp.getAsJsonArray("js") ?: return emptyList()
        return arr.mapNotNull { el ->
            val obj = el.asJsonObjectOrNull() ?: return@mapNotNull null
            val start = obj.long("start_timestamp") * 1000L
            val end = obj.long("stop_timestamp") * 1000L
            val title = obj.str("name")
            if (start <= 0 || end <= start || title.isBlank()) return@mapNotNull null
            EpgProgramEntity(
                playlistId = playlist.id,
                epgChannelId = epgChannelId,
                channelRemoteId = channelRemoteId,
                title = title,
                description = obj.str("descr"),
                startTimeMs = start,
                endTimeMs = end,
                hasArchive = obj.int("mark_archive") == 1,
                catchupId = obj.str("id")
            )
        }
    }

    /**
     * Resolves a Stalker VOD movie stream. Attempts direct `create_link` with [rawCmd],
     * and if blank or rejected by the portal, falls back to a two-step `movie_id`
     * file lookup before calling `create_link`.
     */
    suspend fun resolveAndCreateMovieLink(
        playlist: PlaylistEntity,
        token: String,
        movieRemoteId: String,
        rawCmd: String
    ): ResolvedStream {
        if (rawCmd.isNotBlank()) {
            val direct = runCatching { createLink(playlist, token, "vod", rawCmd) }
            if (direct.isSuccess) return direct.getOrThrow()
            val err = direct.exceptionOrNull()
            // Re-throw auth errors immediately so caller refreshes token first
            if (err is StreamError.Unauthorized || err is StreamError.Forbidden) throw err
        }

        // Two-step fallback: query file entry via movie_id
        val fileResp = executeJson(
            playlist,
            token,
            mapOf(
                "type" to "vod",
                "action" to "get_ordered_list",
                "movie_id" to movieRemoteId,
                "p" to "1"
            )
        )
        val firstFile = fileResp.getAsJsonObject("js")
            ?.getAsJsonArray("data")
            ?.firstOrNull()
            ?.asJsonObjectOrNull()
            ?: throw StreamError.NotFound("No playable movie file returned by portal")

        val fileCmd = firstFile.str("cmd").ifBlank {
            val fileId = firstFile.str("id")
            if (fileId.isNotBlank()) "/media/file_$fileId.mpg" else ""
        }
        if (fileCmd.isBlank()) {
            throw StreamError.InvalidResponse("Portal file lookup returned an empty cmd")
        }
        return createLink(playlist, token, "vod", fileCmd)
    }

    suspend fun createLink(
        playlist: PlaylistEntity,
        token: String,
        type: String, // "itv" or "vod"
        cmd: String,
        episodeNumber: Int? = null
    ): ResolvedStream {
        val params = buildMap {
            put("type", type)
            put("action", "create_link")
            put("cmd", cmd)
            put("forced_storage", "undefined")
            put("disable_ad", "0")
            put("download", "0")
            if (episodeNumber != null && episodeNumber > 0) {
                put("series", episodeNumber.toString())
            }
        }
        val resp = executeJson(playlist, token, params)
        val rawCmd = resp.getAsJsonObject("js")?.str("cmd").orEmpty().trim()
        val url = extractPlayableUrl(rawCmd)
        if (url.isBlank()) {
            throw StreamError.InvalidResponse("Portal did not return a playable stream URL")
        }
        val headers = baseHeaders(playlist, token).filterKeys {
            it.equals("User-Agent", ignoreCase = true) ||
                it.equals("X-User-Agent", ignoreCase = true) ||
                it.equals("Cookie", ignoreCase = true) ||
                it.equals("Referer", ignoreCase = true)
        }
        return ResolvedStream(
            url = url,
            headers = headers,
            isLive = type == "itv"
        )
    }

    suspend fun createCatchupLink(
        playlist: PlaylistEntity,
        token: String,
        channelRemoteId: String,
        programId: String,
        startTimestampSec: Long
    ): ResolvedStream {
        val params = mapOf(
            "type" to "tv_archive",
            "action" to "create_link",
            "cmd" to "auto /media/$programId.mpg",
            "ch_id" to channelRemoteId,
            "start_timestamp" to startTimestampSec.toString()
        )
        val resp = executeJson(playlist, token, params)
        val rawCmd = resp.getAsJsonObject("js")?.str("cmd").orEmpty().trim()
        val url = extractPlayableUrl(rawCmd)
        if (url.isBlank()) {
            throw StreamError.NotFound("Catch-up stream unavailable for this program")
        }
        val headers = baseHeaders(playlist, token).filterKeys {
            it.equals("User-Agent", ignoreCase = true) ||
                it.equals("Cookie", ignoreCase = true) ||
                it.equals("Referer", ignoreCase = true)
        }
        return ResolvedStream(url = url, headers = headers, isLive = false)
    }

    private fun extractPlayableUrl(rawCmd: String): String {
        if (rawCmd.isBlank()) return ""
        val cleaned = rawCmd
            .removePrefix("ffmpeg ")
            .removePrefix("ffrt ")
            .removePrefix("ffrt2 ")
            .removePrefix("ffrt3 ")
            .removePrefix("ffrt4 ")
            .trim()
        val token = cleaned.split(Regex("\\s+")).firstOrNull {
            it.startsWith("http://", ignoreCase = true) ||
                it.startsWith("https://", ignoreCase = true) ||
                it.startsWith("rtsp://", ignoreCase = true)
        }
        return token?.trim().orEmpty()
    }

    private fun resolveLogoUrl(playlist: PlaylistEntity, path: String): String {
        val trimmed = path.trim()
        if (trimmed.isBlank()) return ""
        if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed
        val endpoint = normalizePortalEndpoint(playlist.serverUrl)
        val origin = endpoint
            .substringBefore("/server/load.php")
            .substringBefore("/portal.php")
            .substringBefore("/load.php")
            .removeSuffix("/c")
            .trimEnd('/')
        return "$origin/${trimmed.trimStart('/')}"
    }

    private fun parseAddedTimestamp(raw: String): Long {
        if (raw.isBlank()) return 0L
        return runCatching {
            val fmt = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)
            fmt.timeZone = TimeZone.getTimeZone("UTC")
            fmt.parse(raw)?.time ?: 0L
        }.getOrDefault(0L)
    }
}

internal fun JsonElement.asJsonObjectOrNull(): JsonObject? =
    if (isJsonObject) asJsonObject else null

internal fun JsonObject.str(key: String): String {
    val el = get(key) ?: return ""
    if (el.isJsonNull) return ""
    return runCatching { el.asString }.getOrDefault("")
}

internal fun JsonObject.int(key: String): Int {
    val el = get(key) ?: return 0
    if (el.isJsonNull) return 0
    return runCatching { el.asInt }.getOrElse {
        runCatching { el.asString.toInt() }.getOrDefault(0)
    }
}

internal fun JsonObject.long(key: String): Long {
    val el = get(key) ?: return 0L
    if (el.isJsonNull) return 0L
    return runCatching { el.asLong }.getOrElse {
        runCatching { el.asString.toLong() }.getOrDefault(0L)
    }
}

internal fun JsonObject.getAsJsonArrayOrEmpty(key: String): JsonArray {
    val el = get(key) ?: return JsonArray()
    return if (el.isJsonArray) el.asJsonArray else JsonArray()
}
