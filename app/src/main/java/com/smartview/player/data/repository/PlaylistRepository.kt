package com.smartview.player.data.repository

import com.smartview.player.data.db.CategoryEntity
import com.smartview.player.data.db.ChannelEntity
import com.smartview.player.data.db.ContentType
import com.smartview.player.data.db.EpgProgramEntity
import com.smartview.player.data.db.EpisodeEntity
import com.smartview.player.data.db.MediaItemEntity
import com.smartview.player.data.db.PlaylistEntity
import com.smartview.player.data.db.PlaylistType
import com.smartview.player.data.db.SmartViewDatabase
import com.smartview.player.data.network.ResolvedStream
import com.smartview.player.data.network.StreamError
import com.smartview.player.data.network.SyncProgress
import com.smartview.player.data.protocol.M3uParser
import com.smartview.player.data.protocol.StalkerClient
import com.smartview.player.data.protocol.XmltvParser
import com.smartview.player.data.protocol.XtreamClient
import com.smartview.player.data.protocol.int
import com.smartview.player.data.protocol.str
import com.smartview.player.data.security.ParentalManager
import com.smartview.player.data.security.SettingsRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.OkHttpClient
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

class PlaylistRepository(
    private val db: SmartViewDatabase,
    okHttpClient: OkHttpClient,
    private val settings: SettingsRepository
) {
    private val stalker = StalkerClient(okHttpClient)
    private val xtream = XtreamClient(okHttpClient)
    private val m3u = M3uParser(okHttpClient)
    private val xmltv = XmltvParser(okHttpClient)
    private val tokenMutex = Mutex()
    // Tracks next remote Stalker page per "$playlistId|$contentType|$categoryId" (null = exhausted)
    private val nextPageByKey = ConcurrentHashMap<String, Int>()
    private val exhaustedKeys = ConcurrentHashMap.newKeySet<String>()

    private fun pageKey(playlistId: Long, contentType: String, categoryId: String?): String {
        val cat = if (categoryId.isNullOrBlank() || categoryId == ALL_CAT) ALL_CAT else categoryId
        return "$playlistId|$contentType|$cat"
    }

    private fun clearPaginationForPlaylist(playlistId: Long) {
        val prefix = "$playlistId|"
        nextPageByKey.keys.removeAll { it.startsWith(prefix) }
        exhaustedKeys.removeAll { it.startsWith(prefix) }
    }

    fun observePlaylists(): Flow<List<PlaylistEntity>> = db.playlistDao().observeAll()
    fun observeActivePlaylist(): Flow<PlaylistEntity?> = db.playlistDao().observeActive()
    suspend fun getActivePlaylist(): PlaylistEntity? = db.playlistDao().getActive()
    suspend fun getPlaylistById(id: Long): PlaylistEntity? = db.playlistDao().getById(id)

    suspend fun saveAndActivatePlaylist(playlist: PlaylistEntity): Long {
        val id = db.playlistDao().insert(playlist.copy(isActive = true))
        db.playlistDao().setActive(id)
        return id
    }

    suspend fun setActivePlaylist(id: Long) = db.playlistDao().setActive(id)

    suspend fun deletePlaylist(playlist: PlaylistEntity) {
        db.epgDao().deleteByPlaylist(playlist.id)
        db.episodeDao().deleteByPlaylist(playlist.id)
        db.mediaItemDao().deleteByPlaylist(playlist.id)
        db.channelDao().deleteByPlaylist(playlist.id)
        db.categoryDao().deleteByPlaylist(playlist.id)
        db.playlistDao().delete(playlist)
        val remaining = db.playlistDao().getAll()
        if (remaining.isNotEmpty() && remaining.none { it.isActive }) {
            db.playlistDao().setActive(remaining.first().id)
        }
    }

    suspend fun testConnection(playlist: PlaylistEntity): String {
        return when (playlist.type) {
            PlaylistType.STALKER -> {
                val token = stalker.handshake(playlist)
                if (playlist.id > 0) db.playlistDao().updateToken(playlist.id, token, System.currentTimeMillis() + 30 * 60_000L)
                "Connected to Stalker Portal"
            }

            PlaylistType.XTREAM -> {
                val status = xtream.authenticate(playlist)
                "Xtream Account: $status"
            }

            else -> {
                if (!playlist.serverUrl.startsWith("http://") && !playlist.serverUrl.startsWith("https://")) {
                    throw StreamError.InvalidResponse("Enter a valid http:// or https:// M3U URL")
                }
                "M3U URL ready to sync"
            }
        }
    }

    /**
     * Single-flight Stalker token refresh used automatically on HTTP 401/403 or session expiry.
     */
    private suspend fun ensureStalkerToken(playlist: PlaylistEntity, forceRefresh: Boolean = false): String {
        return tokenMutex.withLock {
            val latest = db.playlistDao().getById(playlist.id) ?: playlist
            val valid = latest.authToken.isNotBlank() && System.currentTimeMillis() < latest.tokenExpiryMs
            if (!forceRefresh && valid) return@withLock latest.authToken
            val fresh = stalker.handshake(latest)
            db.playlistDao().updateToken(latest.id, fresh, System.currentTimeMillis() + 25 * 60_000L)
            fresh
        }
    }

    private suspend fun <T> withStalkerAuth(
        playlist: PlaylistEntity,
        block: suspend (token: String) -> T
    ): T {
        val token = ensureStalkerToken(playlist, forceRefresh = false)
        return try {
            block(token)
        } catch (e: StreamError) {
            if (e is StreamError.Unauthorized || e is StreamError.Forbidden) {
                val refreshed = ensureStalkerToken(playlist, forceRefresh = true)
                block(refreshed)
            } else {
                throw e
            }
        }
    }

    fun syncPlaylist(playlistId: Long): Flow<SyncProgress> = flow {
        val playlist = db.playlistDao().getById(playlistId)
        if (playlist == null) {
            emit(SyncProgress("Playlist not found", done = true, error = "Playlist not found"))
            return@flow
        }
        try {
            when (playlist.type) {
                PlaylistType.STALKER -> {
                    clearPaginationForPlaylist(playlist.id)
                    emit(SyncProgress("Authenticating Stalker Portal…"))
                    val token = ensureStalkerToken(playlist, forceRefresh = true)

                    emit(SyncProgress("Syncing Live TV categories…"))
                    val liveCats = stalker.getLiveCategories(playlist, token)
                    db.categoryDao().deleteByType(playlist.id, ContentType.LIVE)
                    db.categoryDao().upsertAll(liveCats)

                    emit(SyncProgress("Syncing Live TV channels…"))
                    val channels = stalker.getAllLiveChannels(playlist, token)
                    db.channelDao().deleteByPlaylist(playlist.id)
                    channels.chunked(1500).forEach { db.channelDao().upsertAll(it) }

                    // Fetch ALL VOD + Series categories and strictly separate them
                    emit(SyncProgress("Syncing Movie & Series categories…", channels.size))
                    val rawVodCats = stalker.getVodCategories(playlist, token, "vod")
                    val rawSeriesCats = stalker.getVodCategories(playlist, token, "series")
                    val combinedCats = (rawVodCats + rawSeriesCats)
                        .distinctBy { "${it.contentType}|${it.remoteId}" }
                    val movieCats = combinedCats.filter { it.contentType == ContentType.MOVIE }
                    val seriesCats = combinedCats.filter { it.contentType == ContentType.SERIES }
                    val catNameLookup = combinedCats.associate { it.remoteId to it.name }

                    db.categoryDao().deleteByType(playlist.id, ContentType.MOVIE)
                    db.categoryDao().deleteByType(playlist.id, ContentType.SERIES)
                    db.categoryDao().upsertAll(movieCats)
                    db.categoryDao().upsertAll(seriesCats)

                    // Clear old cached VOD items so strict separation + Hindi priority apply cleanly
                    db.mediaItemDao().deleteByType(playlist.id, ContentType.MOVIE)
                    db.mediaItemDao().deleteByType(playlist.id, ContentType.SERIES)

                    var movieCount = 0
                    var seriesCount = 0

                    // Step 1: Preload ~250-300 Hindi Movie items FIRST
                    emit(SyncProgress("Loading Hindi Movies first…", channels.size))
                    val hindiMovieCats = movieCats.filter { it.isHindi }.take(3)
                    for (cat in hindiMovieCats) {
                        if (movieCount >= INITIAL_VOD_TARGET) break
                        val res = runCatching {
                            stalker.fetchCatalogBatch(
                                playlist = playlist,
                                token = token,
                                stalkerType = "vod",
                                categoryId = cat.remoteId,
                                categoryNameLookup = catNameLookup,
                                startPage = 1,
                                maxPages = 10
                            )
                        }.getOrNull() ?: continue
                        if (res.items.isNotEmpty()) {
                            db.mediaItemDao().upsertAll(res.items)
                            movieCount += res.items.count { it.contentType == ContentType.MOVIE }
                            seriesCount += res.items.count { it.contentType == ContentType.SERIES }
                        }
                        if (res.nextPage != null) {
                            nextPageByKey[pageKey(playlist.id, ContentType.MOVIE, cat.remoteId)] = res.nextPage
                        } else {
                            exhaustedKeys.add(pageKey(playlist.id, ContentType.MOVIE, cat.remoteId))
                        }
                    }

                    // Top up Movies to ~250-300 from ALL VOD feed (strictly routed into MOVIE vs SERIES)
                    if (movieCount < INITIAL_VOD_TARGET) {
                        val neededPages = ((INITIAL_VOD_TARGET - movieCount) / 14).coerceIn(6, 22)
                        val res = runCatching {
                            stalker.fetchCatalogBatch(
                                playlist = playlist,
                                token = token,
                                stalkerType = "vod",
                                categoryId = null,
                                categoryNameLookup = catNameLookup,
                                startPage = 1,
                                maxPages = neededPages
                            )
                        }.getOrNull()
                        if (res != null) {
                            if (res.items.isNotEmpty()) {
                                db.mediaItemDao().upsertAll(res.items)
                                movieCount += res.items.count { it.contentType == ContentType.MOVIE }
                                seriesCount += res.items.count { it.contentType == ContentType.SERIES }
                            }
                            if (res.nextPage != null) {
                                nextPageByKey[pageKey(playlist.id, ContentType.MOVIE, ALL_CAT)] = res.nextPage
                            } else {
                                exhaustedKeys.add(pageKey(playlist.id, ContentType.MOVIE, ALL_CAT))
                            }
                        }
                    }

                    // Step 2: Preload ~250-300 Hindi Series items FIRST
                    emit(SyncProgress("Loading Hindi Series first ($movieCount Movies)…", channels.size + movieCount))
                    val hindiSeriesCats = seriesCats.filter { it.isHindi }.take(3)
                    for (cat in hindiSeriesCats) {
                        if (seriesCount >= INITIAL_VOD_TARGET) break
                        val res = runCatching {
                            stalker.fetchCatalogBatch(
                                playlist = playlist,
                                token = token,
                                stalkerType = "series",
                                categoryId = cat.remoteId,
                                categoryNameLookup = catNameLookup,
                                startPage = 1,
                                maxPages = 10
                            )
                        }.getOrNull() ?: continue
                        if (res.items.isNotEmpty()) {
                            db.mediaItemDao().upsertAll(res.items)
                            seriesCount += res.items.count { it.contentType == ContentType.SERIES }
                        }
                        if (res.nextPage != null) {
                            nextPageByKey[pageKey(playlist.id, ContentType.SERIES, cat.remoteId)] = res.nextPage
                        } else {
                            exhaustedKeys.add(pageKey(playlist.id, ContentType.SERIES, cat.remoteId))
                        }
                    }

                    if (seriesCount < INITIAL_VOD_TARGET) {
                        val neededPages = ((INITIAL_VOD_TARGET - seriesCount) / 14).coerceIn(6, 22)
                        val res = runCatching {
                            stalker.fetchCatalogBatch(
                                playlist = playlist,
                                token = token,
                                stalkerType = "series",
                                categoryId = null,
                                categoryNameLookup = catNameLookup,
                                startPage = 1,
                                maxPages = neededPages
                            )
                        }.getOrNull()
                        if (res != null) {
                            if (res.items.isNotEmpty()) {
                                db.mediaItemDao().upsertAll(res.items)
                                seriesCount += res.items.count { it.contentType == ContentType.SERIES }
                            }
                            if (res.nextPage != null) {
                                nextPageByKey[pageKey(playlist.id, ContentType.SERIES, ALL_CAT)] = res.nextPage
                            } else {
                                exhaustedKeys.add(pageKey(playlist.id, ContentType.SERIES, ALL_CAT))
                            }
                        }
                    }

                    db.playlistDao().updateLastSynced(playlist.id, System.currentTimeMillis())
                    emit(
                        SyncProgress(
                            "Ready: ${channels.size} Live, $movieCount Movies, $seriesCount Series (scroll down to load more)",
                            channels.size + movieCount + seriesCount,
                            done = true
                        )
                    )
                }

                PlaylistType.XTREAM -> {
                    emit(SyncProgress("Checking Xtream account…"))
                    xtream.authenticate(playlist)

                    emit(SyncProgress("Syncing Live TV…"))
                    val liveCats = xtream.getCategories(playlist, "get_live_categories", ContentType.LIVE)
                    val channels = xtream.getLiveStreams(playlist)
                    db.categoryDao().deleteByType(playlist.id, ContentType.LIVE)
                    db.categoryDao().upsertAll(liveCats)
                    db.channelDao().deleteByPlaylist(playlist.id)
                    channels.chunked(2000).forEach { db.channelDao().upsertAll(it) }

                    emit(SyncProgress("Syncing Movies (${channels.size} Live)…", channels.size))
                    val vodCats = xtream.getCategories(playlist, "get_vod_categories", ContentType.MOVIE)
                    val movies = xtream.getMovies(playlist)
                    db.categoryDao().deleteByType(playlist.id, ContentType.MOVIE)
                    db.categoryDao().upsertAll(vodCats)
                    db.mediaItemDao().deleteByType(playlist.id, ContentType.MOVIE)
                    movies.chunked(2000).forEach { db.mediaItemDao().upsertAll(it) }

                    emit(SyncProgress("Syncing Series (${movies.size} Movies)…", channels.size + movies.size))
                    val seriesCats = xtream.getCategories(playlist, "get_series_categories", ContentType.SERIES)
                    val series = xtream.getSeries(playlist)
                    db.categoryDao().deleteByType(playlist.id, ContentType.SERIES)
                    db.categoryDao().upsertAll(seriesCats)
                    db.mediaItemDao().deleteByType(playlist.id, ContentType.SERIES)
                    series.chunked(2000).forEach { db.mediaItemDao().upsertAll(it) }

                    val epgUrl = playlist.epgUrl.ifBlank { xtream.xmltvUrl(playlist) }
                    emit(SyncProgress("Loading XMLTV TV Guide…", channels.size + movies.size + series.size))
                    runCatching {
                        db.epgDao().pruneOld(playlist.id, System.currentTimeMillis() - 7L * 24 * 3600 * 1000L)
                        xmltv.parseAndImport(playlist.id, epgUrl, settings.epgOffsetHours) { batch ->
                            db.epgDao().insertAll(batch)
                        }
                    }

                    db.playlistDao().updateLastSynced(playlist.id, System.currentTimeMillis())
                    emit(
                        SyncProgress(
                            "Done: ${channels.size} Live, ${movies.size} Movies, ${series.size} Series",
                            channels.size + movies.size + series.size,
                            done = true
                        )
                    )
                }

                else -> {
                    emit(SyncProgress("Downloading & parsing M3U playlist…"))
                    db.categoryDao().deleteByPlaylist(playlist.id)
                    db.channelDao().deleteByPlaylist(playlist.id)
                    db.mediaItemDao().deleteByPlaylist(playlist.id)

                    val result = m3u.parseAndImport(
                        playlistId = playlist.id,
                        playlistUrl = playlist.serverUrl,
                        userAgent = playlist.userAgent.ifBlank { settings.customUserAgent },
                        onCategories = { db.categoryDao().upsertAll(it) },
                        onChannels = { db.channelDao().upsertAll(it) },
                        onMovies = { db.mediaItemDao().upsertAll(it) },
                        onSeries = { db.mediaItemDao().upsertAll(it) }
                    )

                    val epgUrl = playlist.epgUrl.ifBlank { result.detectedEpgUrl }
                    if (epgUrl.isNotBlank()) {
                        emit(SyncProgress("Importing EPG guide…", result.liveCount + result.movieCount + result.seriesCount))
                        runCatching {
                            xmltv.parseAndImport(playlist.id, epgUrl, settings.epgOffsetHours) { batch ->
                                db.epgDao().insertAll(batch)
                            }
                        }
                    }

                    db.playlistDao().updateLastSynced(playlist.id, System.currentTimeMillis())
                    emit(
                        SyncProgress(
                            "Done: ${result.liveCount} Live, ${result.movieCount} Movies, ${result.seriesCount} Series",
                            result.liveCount + result.movieCount + result.seriesCount,
                            done = true
                        )
                    )
                }
            }
        } catch (e: Exception) {
            emit(SyncProgress("Sync failed", done = true, error = e.message ?: "Unknown sync error"))
        }
    }

    // Categories & Catalog queries (strict MOVIE / SERIES separation)
    suspend fun getCategories(playlistId: Long, contentType: String): List<CategoryEntity> {
        return db.categoryDao().getCategories(playlistId, contentType, ParentalManager.shouldShowAdult(settings))
    }

    suspend fun getChannels(playlistId: Long, categoryId: String?, limit: Int = 200, offset: Int = 0): List<ChannelEntity> {
        val includeAdult = ParentalManager.shouldShowAdult(settings)
        return when {
            categoryId == FAVORITES_CAT -> db.channelDao().getFavorites(playlistId, includeAdult)
            categoryId.isNullOrBlank() || categoryId == ALL_CAT -> db.channelDao().getAllPaged(playlistId, includeAdult, limit, offset)
            else -> db.channelDao().getByCategoryPaged(playlistId, categoryId, includeAdult, limit, offset)
        }
    }

    suspend fun getChannelByRemoteId(playlistId: Long, remoteId: String): ChannelEntity? =
        db.channelDao().getByRemoteId(playlistId, remoteId)

    suspend fun getChannelByNumber(playlistId: Long, number: Int): ChannelEntity? =
        db.channelDao().getByNumber(playlistId, number)

    suspend fun getMediaItems(
        playlistId: Long,
        contentType: String,
        categoryId: String?,
        limit: Int = 120,
        offset: Int = 0
    ): List<MediaItemEntity> {
        val includeAdult = ParentalManager.shouldShowAdult(settings)
        return when {
            categoryId == FAVORITES_CAT -> db.mediaItemDao().getFavoritesPaged(playlistId, contentType, includeAdult, limit, offset)
            categoryId.isNullOrBlank() || categoryId == ALL_CAT -> db.mediaItemDao().getAllPaged(playlistId, contentType, includeAdult, limit, offset)
            else -> db.mediaItemDao().getByCategoryPaged(playlistId, contentType, categoryId, includeAdult, limit, offset)
        }
    }

    suspend fun getMediaItem(playlistId: Long, contentType: String, remoteId: String): MediaItemEntity? {
        val existing = db.mediaItemDao().getByRemoteId(playlistId, contentType, remoteId) ?: return null
        val playlist = db.playlistDao().getById(playlistId) ?: return existing
        if (contentType == ContentType.MOVIE && playlist.type == PlaylistType.XTREAM && existing.plot.isBlank()) {
            runCatching {
                val info = xtream.getVodInfo(playlist, remoteId)
                if (info != null) {
                    db.mediaItemDao().updateDetails(
                        playlistId = playlistId,
                        contentType = contentType,
                        remoteId = remoteId,
                        plot = info.str("plot"),
                        cast = info.str("cast"),
                        director = info.str("director"),
                        genre = info.str("genre"),
                        backdropUrl = info.str("movie_image"),
                        year = info.str("releasedate").take(4),
                        rating = info.str("rating"),
                        durationSeconds = info.int("duration_secs")
                    )
                    return db.mediaItemDao().getByRemoteId(playlistId, contentType, remoteId) ?: existing
                }
            }
        }
        return existing
    }

    suspend fun getSeriesEpisodes(playlistId: Long, seriesRemoteId: String): List<EpisodeEntity> {
        val cached = db.episodeDao().getBySeries(playlistId, seriesRemoteId)
        if (cached.isNotEmpty()) return cached
        val playlist = db.playlistDao().getById(playlistId) ?: return emptyList()
        val fetched = when (playlist.type) {
            PlaylistType.XTREAM -> xtream.getSeriesEpisodes(playlist, seriesRemoteId)
            PlaylistType.STALKER -> withStalkerAuth(playlist) { token ->
                stalker.getSeriesEpisodes(playlist, token, seriesRemoteId)
            }
            else -> {
                // M3U series direct-play fallback: wrap the entry's stream URL as a playable episode
                val item = db.mediaItemDao().getByRemoteId(playlistId, ContentType.SERIES, seriesRemoteId)
                if (item != null && item.streamUrl.isNotBlank()) {
                    listOf(
                        EpisodeEntity(
                            playlistId = playlistId,
                            seriesRemoteId = seriesRemoteId,
                            seasonNumber = 1,
                            episodeNumber = 1,
                            remoteId = item.remoteId,
                            title = item.title,
                            plot = item.plot,
                            streamUrl = item.streamUrl,
                            streamExtension = item.streamExtension,
                            durationSeconds = item.durationSeconds,
                            stillUrl = item.posterUrl
                        )
                    )
                } else {
                    emptyList()
                }
            }
        }
        if (fetched.isNotEmpty()) {
            db.episodeDao().deleteForSeries(playlistId, seriesRemoteId)
            db.episodeDao().upsertAll(fetched)
        }
        return fetched
    }

    suspend fun countCachedMediaInCategory(playlistId: Long, contentType: String, categoryId: String): Int {
        return db.mediaItemDao().countByCategory(playlistId, contentType, categoryId)
    }

    /**
     * Fetches the next remote Stalker batch for lazy infinite scrolling across
     * 200,000-300,000 Movies or Series. Returns the number of newly imported items
     * matching [contentType], or 0 when exhausted / not applicable.
     */
    suspend fun fetchMoreRemoteMedia(
        playlistId: Long,
        contentType: String,
        categoryId: String?,
        maxPages: Int = 12
    ): Int {
        if (categoryId == FAVORITES_CAT) return 0
        val playlist = db.playlistDao().getById(playlistId) ?: return 0
        if (playlist.type != PlaylistType.STALKER) return 0

        val key = pageKey(playlistId, contentType, categoryId)
        if (exhaustedKeys.contains(key)) return 0

        val startPage = nextPageByKey[key] ?: 1
        val stalkerType = if (contentType == ContentType.SERIES) "series" else "vod"
        val remoteCat = if (categoryId.isNullOrBlank() || categoryId == ALL_CAT) null else categoryId
        val catLookup = db.categoryDao()
            .getCategories(playlistId, contentType, includeAdult = true)
            .associate { it.remoteId to it.name }

        val res = runCatching {
            withStalkerAuth(playlist) { token ->
                stalker.fetchCatalogBatch(
                    playlist = playlist,
                    token = token,
                    stalkerType = stalkerType,
                    categoryId = remoteCat,
                    categoryNameLookup = catLookup,
                    startPage = startPage,
                    maxPages = maxPages
                )
            }
        }.getOrElse {
            // If `type=series` endpoint fails on a mixed portal, fall back to `type=vod`
            if (stalkerType == "series") {
                runCatching {
                    withStalkerAuth(playlist) { token ->
                        stalker.fetchCatalogBatch(
                            playlist = playlist,
                            token = token,
                            stalkerType = "vod",
                            categoryId = remoteCat,
                            categoryNameLookup = catLookup,
                            startPage = startPage,
                            maxPages = maxPages
                        )
                    }
                }.getOrNull()
            } else {
                null
            }
        } ?: return 0

        if (res.items.isNotEmpty()) {
            db.mediaItemDao().upsertAll(res.items)
        }
        if (res.nextPage != null) {
            nextPageByKey[key] = res.nextPage
        } else {
            exhaustedKeys.add(key)
            nextPageByKey.remove(key)
        }
        return res.items.count { it.contentType == contentType }
    }

    // Fast hybrid search: local FTS4 (instant) + Stalker remote search across 200k-300k items
    suspend fun searchMedia(playlistId: Long, contentType: String, query: String, limit: Int = 150): List<MediaItemEntity> {
        val fts = toFtsPrefixQuery(query)
        val local = if (fts.isNotBlank()) {
            db.mediaItemDao().searchFts(
                playlistId = playlistId,
                contentType = contentType,
                ftsQuery = fts,
                includeAdult = ParentalManager.shouldShowAdult(settings),
                limit = limit
            )
        } else {
            emptyList()
        }

        val playlist = db.playlistDao().getById(playlistId)
        if (playlist?.type == PlaylistType.STALKER && query.trim().length >= 2) {
            val stalkerType = if (contentType == ContentType.SERIES) "series" else "vod"
            val catLookup = (
                db.categoryDao().getCategories(playlistId, ContentType.MOVIE, true) +
                    db.categoryDao().getCategories(playlistId, ContentType.SERIES, true)
                ).associate { it.remoteId to it.name }
            val remote = runCatching {
                withStalkerAuth(playlist) { token ->
                    stalker.fetchCatalogBatch(
                        playlist = playlist,
                        token = token,
                        stalkerType = stalkerType,
                        categoryNameLookup = catLookup,
                        searchQuery = query.trim(),
                        startPage = 1,
                        maxPages = 6
                    ).items
                }
            }.getOrDefault(emptyList())
            if (remote.isNotEmpty()) {
                db.mediaItemDao().upsertAll(remote)
            }
            val remoteMatches = remote.filter { it.contentType == contentType }
            val includeAdult = ParentalManager.shouldShowAdult(settings)
            return (local + remoteMatches)
                .filter { includeAdult || !it.isAdult }
                .distinctBy { it.remoteId }
                .sortedWith(compareByDescending<MediaItemEntity> { it.isHindi }.thenBy { it.title.lowercase(Locale.ROOT) })
                .take(limit)
        }
        return local
    }

    suspend fun searchChannels(playlistId: Long, query: String, limit: Int = 150): List<ChannelEntity> {
        val q = query.trim().lowercase(Locale.ROOT)
        if (q.length < 2) return emptyList()
        return db.channelDao().search(playlistId, q, ParentalManager.shouldShowAdult(settings), limit)
    }

    suspend fun toggleChannelFavorite(channel: ChannelEntity): Boolean {
        val next = !channel.isFavorite
        db.channelDao().setFavorite(channel.playlistId, channel.remoteId, next)
        return next
    }

    suspend fun toggleMediaFavorite(item: MediaItemEntity): Boolean {
        val next = !item.isFavorite
        db.mediaItemDao().setFavorite(item.playlistId, item.contentType, item.remoteId, next)
        return next
    }

    // EPG
    suspend fun getCurrentProgram(channel: ChannelEntity): EpgProgramEntity? {
        val now = System.currentTimeMillis()
        return db.epgDao().getCurrentProgram(channel.playlistId, channel.epgChannelId, channel.remoteId, now)
    }

    suspend fun getNextProgram(channel: ChannelEntity): EpgProgramEntity? {
        val now = System.currentTimeMillis()
        return db.epgDao().getNextProgram(channel.playlistId, channel.epgChannelId, channel.remoteId, now)
    }

    suspend fun getEpgWindow(channel: ChannelEntity, startMs: Long, endMs: Long): List<EpgProgramEntity> {
        var rows = db.epgDao().getProgramsForWindow(channel.playlistId, channel.epgChannelId, channel.remoteId, startMs, endMs)
        if (rows.isEmpty()) {
            val playlist = db.playlistDao().getById(channel.playlistId) ?: return emptyList()
            val fetched = runCatching {
                when (playlist.type) {
                    PlaylistType.XTREAM -> xtream.getShortEpg(playlist, channel.remoteId, channel.epgChannelId)
                    PlaylistType.STALKER -> withStalkerAuth(playlist) { token ->
                        stalker.getShortEpg(playlist, token, channel.remoteId, channel.epgChannelId)
                    }
                    else -> emptyList()
                }
            }.getOrDefault(emptyList())
            if (fetched.isNotEmpty()) {
                db.epgDao().insertAll(fetched)
                rows = db.epgDao().getProgramsForWindow(channel.playlistId, channel.epgChannelId, channel.remoteId, startMs, endMs)
            }
        }
        return rows
    }

    // Stream URL resolution with automatic Stalker token refresh on HTTP 403/401
    suspend fun resolveLiveStream(playlistId: Long, channelRemoteId: String, forceRefresh: Boolean = false): ResolvedStream {
        val playlist = db.playlistDao().getById(playlistId) ?: throw StreamError.NotFound("Playlist missing")
        val channel = db.channelDao().getByRemoteId(playlistId, channelRemoteId) ?: throw StreamError.NotFound("Channel missing")
        return when (playlist.type) {
            PlaylistType.STALKER -> {
                if (forceRefresh) ensureStalkerToken(playlist, forceRefresh = true)
                withStalkerAuth(playlist) { token ->
                    stalker.createLink(playlist, token, "itv", channel.cmd).copy(title = channel.name, isLive = true)
                }
            }
            else -> {
                if (channel.streamUrl.isBlank()) throw StreamError.InvalidResponse("Channel has no stream URL")
                ResolvedStream(
                    url = channel.streamUrl,
                    headers = mapOf("User-Agent" to playlist.userAgent.ifBlank { settings.customUserAgent }),
                    title = channel.name,
                    isLive = true
                )
            }
        }
    }

    suspend fun resolveMovieStream(playlistId: Long, movieRemoteId: String, forceRefresh: Boolean = false): ResolvedStream {
        val playlist = db.playlistDao().getById(playlistId) ?: throw StreamError.NotFound("Playlist missing")
        val item = db.mediaItemDao().getByRemoteId(playlistId, ContentType.MOVIE, movieRemoteId)
            ?: throw StreamError.NotFound("Movie missing")
        return when (playlist.type) {
            PlaylistType.STALKER -> {
                if (forceRefresh) ensureStalkerToken(playlist, forceRefresh = true)
                withStalkerAuth(playlist) { token ->
                    stalker.resolveAndCreateMovieLink(playlist, token, item.remoteId, item.cmd)
                        .copy(title = item.title, isLive = false)
                }
            }
            else -> {
                if (item.streamUrl.isBlank()) throw StreamError.InvalidResponse("Movie has no stream URL")
                ResolvedStream(
                    url = item.streamUrl,
                    headers = mapOf("User-Agent" to playlist.userAgent.ifBlank { settings.customUserAgent }),
                    title = item.title,
                    isLive = false
                )
            }
        }
    }

    suspend fun resolveEpisodeStream(
        playlistId: Long,
        episode: EpisodeEntity,
        forceRefresh: Boolean = false
    ): ResolvedStream {
        val playlist = db.playlistDao().getById(playlistId) ?: throw StreamError.NotFound("Playlist missing")
        return when (playlist.type) {
            PlaylistType.STALKER -> {
                if (forceRefresh) ensureStalkerToken(playlist, forceRefresh = true)
                withStalkerAuth(playlist) { token ->
                    val direct = runCatching {
                        stalker.createLink(playlist, token, "vod", episode.cmd, episode.episodeNumber)
                    }
                    val stream = if (direct.isSuccess) {
                        direct.getOrThrow()
                    } else {
                        val err = direct.exceptionOrNull()
                        if (err is StreamError.Unauthorized || err is StreamError.Forbidden) throw err
                        // Fallback for portals that expect episode cmd without the extra `series` parameter
                        stalker.createLink(playlist, token, "vod", episode.cmd)
                    }
                    stream.copy(title = "S${episode.seasonNumber}E${episode.episodeNumber} · ${episode.title}", isLive = false)
                }
            }
            else -> {
                if (episode.streamUrl.isBlank()) throw StreamError.InvalidResponse("Episode has no stream URL")
                ResolvedStream(
                    url = episode.streamUrl,
                    headers = mapOf("User-Agent" to playlist.userAgent.ifBlank { settings.customUserAgent }),
                    title = "S${episode.seasonNumber}E${episode.episodeNumber} · ${episode.title}",
                    isLive = false
                )
            }
        }
    }

    suspend fun resolveCatchupStream(
        playlistId: Long,
        channel: ChannelEntity,
        program: EpgProgramEntity
    ): ResolvedStream {
        val playlist = db.playlistDao().getById(playlistId) ?: throw StreamError.NotFound("Playlist missing")
        val durationMin = ((program.endTimeMs - program.startTimeMs) / 60_000L).toInt().coerceAtLeast(1)
        return when (playlist.type) {
            PlaylistType.XTREAM -> ResolvedStream(
                url = xtream.buildCatchupUrl(playlist, channel.remoteId, program.startTimeMs, durationMin),
                title = "${channel.name} · ${program.title}",
                isLive = false
            )
            PlaylistType.STALKER -> withStalkerAuth(playlist) { token ->
                stalker.createCatchupLink(playlist, token, channel.remoteId, program.catchupId, program.startTimeMs / 1000L)
                    .copy(title = "${channel.name} · ${program.title}", isLive = false)
            }
            else -> {
                if (channel.catchupSource.isNotBlank()) {
                    val url = channel.catchupSource
                        .replace("{utc}", (program.startTimeMs / 1000L).toString())
                        .replace("{lutc}", (System.currentTimeMillis() / 1000L).toString())
                        .replace("{duration}", (durationMin * 60).toString())
                    ResolvedStream(url = url, title = "${channel.name} · ${program.title}", isLive = false)
                } else {
                    throw StreamError.NotFound("Catch-up source not available for this channel")
                }
            }
        }
    }

    suspend fun getCatalogStats(playlistId: Long): Triple<Int, Int, Int> {
        return Triple(
            db.channelDao().count(playlistId),
            db.mediaItemDao().count(playlistId, ContentType.MOVIE),
            db.mediaItemDao().count(playlistId, ContentType.SERIES)
        )
    }

    private fun toFtsPrefixQuery(raw: String): String {
        val tokens = raw.trim()
            .replace(Regex("""[^\p{L}\p{N}\s]"""), " ")
            .split(Regex("""\s+"""))
            .filter { it.length >= 2 }
            .take(6)
        return tokens.joinToString(" ") { "$it*" }
    }

    companion object {
        const val ALL_CAT = "__ALL__"
        const val FAVORITES_CAT = "__FAVORITES__"
        const val INITIAL_VOD_TARGET = 260
    }
}
