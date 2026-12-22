package com.smartview.player.data.db

import androidx.room.Dao
import androidx.room.Delete
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.Update
import kotlinx.coroutines.flow.Flow

@Dao
interface PlaylistDao {
    @Query("SELECT * FROM playlists ORDER BY isActive DESC, id ASC")
    fun observeAll(): Flow<List<PlaylistEntity>>

    @Query("SELECT * FROM playlists ORDER BY isActive DESC, id ASC")
    suspend fun getAll(): List<PlaylistEntity>

    @Query("SELECT * FROM playlists WHERE isActive = 1 LIMIT 1")
    suspend fun getActive(): PlaylistEntity?

    @Query("SELECT * FROM playlists WHERE isActive = 1 LIMIT 1")
    fun observeActive(): Flow<PlaylistEntity?>

    @Query("SELECT * FROM playlists WHERE id = :id LIMIT 1")
    suspend fun getById(id: Long): PlaylistEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(playlist: PlaylistEntity): Long

    @Update
    suspend fun update(playlist: PlaylistEntity)

    @Delete
    suspend fun delete(playlist: PlaylistEntity)

    @Query("UPDATE playlists SET isActive = 0")
    suspend fun clearActive()

    @Query("UPDATE playlists SET isActive = 1 WHERE id = :id")
    suspend fun markActive(id: Long)

    @Transaction
    suspend fun setActive(id: Long) {
        clearActive()
        markActive(id)
    }

    @Query("UPDATE playlists SET authToken = :token, tokenExpiryMs = :expiryMs WHERE id = :id")
    suspend fun updateToken(id: Long, token: String, expiryMs: Long)

    @Query("UPDATE playlists SET lastSyncedAt = :timestamp WHERE id = :id")
    suspend fun updateLastSynced(id: Long, timestamp: Long)
}

@Dao
interface CategoryDao {
    @Query(
        "SELECT * FROM categories " +
            "WHERE playlistId = :playlistId AND contentType = :contentType " +
            "AND (:includeAdult = 1 OR isAdult = 0) " +
            "ORDER BY isHindi DESC, sortOrder ASC, name COLLATE NOCASE ASC"
    )
    suspend fun getCategories(playlistId: Long, contentType: String, includeAdult: Boolean): List<CategoryEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(categories: List<CategoryEntity>)

    @Query("DELETE FROM categories WHERE playlistId = :playlistId AND contentType = :contentType")
    suspend fun deleteByType(playlistId: Long, contentType: String)

    @Query("DELETE FROM categories WHERE playlistId = :playlistId")
    suspend fun deleteByPlaylist(playlistId: Long)
}

@Dao
interface ChannelDao {
    @Query(
        "SELECT * FROM channels " +
            "WHERE playlistId = :playlistId " +
            "AND (:includeAdult = 1 OR isAdult = 0) " +
            "ORDER BY sortOrder ASC, number ASC LIMIT :limit OFFSET :offset"
    )
    suspend fun getAllPaged(playlistId: Long, includeAdult: Boolean, limit: Int, offset: Int): List<ChannelEntity>

    @Query(
        "SELECT * FROM channels " +
            "WHERE playlistId = :playlistId AND categoryId = :categoryId " +
            "AND (:includeAdult = 1 OR isAdult = 0) " +
            "ORDER BY sortOrder ASC, number ASC LIMIT :limit OFFSET :offset"
    )
    suspend fun getByCategoryPaged(
        playlistId: Long,
        categoryId: String,
        includeAdult: Boolean,
        limit: Int,
        offset: Int
    ): List<ChannelEntity>

    @Query(
        "SELECT * FROM channels " +
            "WHERE playlistId = :playlistId AND isFavorite = 1 " +
            "AND (:includeAdult = 1 OR isAdult = 0) " +
            "ORDER BY sortOrder ASC, number ASC"
    )
    suspend fun getFavorites(playlistId: Long, includeAdult: Boolean): List<ChannelEntity>

    @Query(
        "SELECT * FROM channels " +
            "WHERE playlistId = :playlistId AND normalizedName LIKE '%' || :query || '%' " +
            "AND (:includeAdult = 1 OR isAdult = 0) " +
            "ORDER BY number ASC LIMIT :limit"
    )
    suspend fun search(playlistId: Long, query: String, includeAdult: Boolean, limit: Int = 150): List<ChannelEntity>

    @Query("SELECT * FROM channels WHERE playlistId = :playlistId AND remoteId = :remoteId LIMIT 1")
    suspend fun getByRemoteId(playlistId: Long, remoteId: String): ChannelEntity?

    @Query("SELECT * FROM channels WHERE playlistId = :playlistId AND number = :number LIMIT 1")
    suspend fun getByNumber(playlistId: Long, number: Int): ChannelEntity?

    @Query("SELECT COUNT(*) FROM channels WHERE playlistId = :playlistId")
    suspend fun count(playlistId: Long): Int

    @Query("UPDATE channels SET isFavorite = :favorite WHERE playlistId = :playlistId AND remoteId = :remoteId")
    suspend fun setFavorite(playlistId: Long, remoteId: String, favorite: Boolean)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(channels: List<ChannelEntity>)

    @Query("DELETE FROM channels WHERE playlistId = :playlistId")
    suspend fun deleteByPlaylist(playlistId: Long)
}

@Dao
interface MediaItemDao {
    @Query(
        "SELECT * FROM media_items " +
            "WHERE playlistId = :playlistId AND contentType = :contentType " +
            "AND (:includeAdult = 1 OR isAdult = 0) " +
            "ORDER BY isHindi DESC, addedAt DESC, title COLLATE NOCASE ASC LIMIT :limit OFFSET :offset"
    )
    suspend fun getAllPaged(
        playlistId: Long,
        contentType: String,
        includeAdult: Boolean,
        limit: Int,
        offset: Int
    ): List<MediaItemEntity>

    @Query(
        "SELECT * FROM media_items " +
            "WHERE playlistId = :playlistId AND contentType = :contentType AND categoryId = :categoryId " +
            "AND (:includeAdult = 1 OR isAdult = 0) " +
            "ORDER BY isHindi DESC, addedAt DESC, title COLLATE NOCASE ASC LIMIT :limit OFFSET :offset"
    )
    suspend fun getByCategoryPaged(
        playlistId: Long,
        contentType: String,
        categoryId: String,
        includeAdult: Boolean,
        limit: Int,
        offset: Int
    ): List<MediaItemEntity>

    @Query(
        "SELECT * FROM media_items " +
            "WHERE playlistId = :playlistId AND contentType = :contentType AND isFavorite = 1 " +
            "AND (:includeAdult = 1 OR isAdult = 0) " +
            "ORDER BY isHindi DESC, title COLLATE NOCASE ASC LIMIT :limit OFFSET :offset"
    )
    suspend fun getFavoritesPaged(
        playlistId: Long,
        contentType: String,
        includeAdult: Boolean,
        limit: Int,
        offset: Int
    ): List<MediaItemEntity>

    /**
     * Sub-50ms FTS4 full-text search across 200,000-300,000 Movies or Series.
     * Strictly scoped to [contentType] (MOVIE or SERIES), Hindi prioritized first.
     */
    @Query(
        "SELECT m.* FROM media_items m " +
            "INNER JOIN media_items_fts f ON m.rowid = f.rowid " +
            "WHERE media_items_fts MATCH :ftsQuery " +
            "AND m.playlistId = :playlistId " +
            "AND m.contentType = :contentType " +
            "AND (:includeAdult = 1 OR m.isAdult = 0) " +
            "ORDER BY m.isHindi DESC, m.title COLLATE NOCASE ASC LIMIT :limit"
    )
    suspend fun searchFts(
        playlistId: Long,
        contentType: String,
        ftsQuery: String,
        includeAdult: Boolean,
        limit: Int = 150
    ): List<MediaItemEntity>

    @Query("SELECT COUNT(*) FROM media_items WHERE playlistId = :playlistId AND contentType = :contentType AND categoryId = :categoryId")
    suspend fun countByCategory(playlistId: Long, contentType: String, categoryId: String): Int

    @Query(
        "SELECT * FROM media_items " +
            "WHERE playlistId = :playlistId AND contentType = :contentType AND remoteId = :remoteId LIMIT 1"
    )
    suspend fun getByRemoteId(playlistId: Long, contentType: String, remoteId: String): MediaItemEntity?

    @Query("SELECT COUNT(*) FROM media_items WHERE playlistId = :playlistId AND contentType = :contentType")
    suspend fun count(playlistId: Long, contentType: String): Int

    @Query(
        "UPDATE media_items SET isFavorite = :favorite " +
            "WHERE playlistId = :playlistId AND contentType = :contentType AND remoteId = :remoteId"
    )
    suspend fun setFavorite(playlistId: Long, contentType: String, remoteId: String, favorite: Boolean)

    @Query(
        "UPDATE media_items SET plot = :plot, cast = :cast, director = :director, genre = :genre, " +
            "backdropUrl = :backdropUrl, year = :year, rating = :rating, durationSeconds = :durationSeconds " +
            "WHERE playlistId = :playlistId AND contentType = :contentType AND remoteId = :remoteId"
    )
    suspend fun updateDetails(
        playlistId: Long,
        contentType: String,
        remoteId: String,
        plot: String,
        cast: String,
        director: String,
        genre: String,
        backdropUrl: String,
        year: String,
        rating: String,
        durationSeconds: Int
    )

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(items: List<MediaItemEntity>)

    @Query("DELETE FROM media_items WHERE playlistId = :playlistId AND contentType = :contentType")
    suspend fun deleteByType(playlistId: Long, contentType: String)

    @Query("DELETE FROM media_items WHERE playlistId = :playlistId")
    suspend fun deleteByPlaylist(playlistId: Long)
}

@Dao
interface EpisodeDao {
    @Query(
        "SELECT * FROM episodes " +
            "WHERE playlistId = :playlistId AND seriesRemoteId = :seriesRemoteId " +
            "ORDER BY seasonNumber ASC, episodeNumber ASC"
    )
    suspend fun getBySeries(playlistId: Long, seriesRemoteId: String): List<EpisodeEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(episodes: List<EpisodeEntity>)

    @Query("DELETE FROM episodes WHERE playlistId = :playlistId AND seriesRemoteId = :seriesRemoteId")
    suspend fun deleteForSeries(playlistId: Long, seriesRemoteId: String)

    @Query("DELETE FROM episodes WHERE playlistId = :playlistId")
    suspend fun deleteByPlaylist(playlistId: Long)
}

@Dao
interface EpgDao {
    @Query(
        "SELECT * FROM epg_programs " +
            "WHERE playlistId = :playlistId " +
            "AND (epgChannelId = :epgChannelId OR channelRemoteId = :channelRemoteId) " +
            "AND endTimeMs > :windowStartMs AND startTimeMs < :windowEndMs " +
            "ORDER BY startTimeMs ASC"
    )
    suspend fun getProgramsForWindow(
        playlistId: Long,
        epgChannelId: String,
        channelRemoteId: String,
        windowStartMs: Long,
        windowEndMs: Long
    ): List<EpgProgramEntity>

    @Query(
        "SELECT * FROM epg_programs " +
            "WHERE playlistId = :playlistId " +
            "AND (epgChannelId = :epgChannelId OR channelRemoteId = :channelRemoteId) " +
            "AND startTimeMs <= :nowMs AND endTimeMs > :nowMs " +
            "ORDER BY startTimeMs ASC LIMIT 1"
    )
    suspend fun getCurrentProgram(
        playlistId: Long,
        epgChannelId: String,
        channelRemoteId: String,
        nowMs: Long
    ): EpgProgramEntity?

    @Query(
        "SELECT * FROM epg_programs " +
            "WHERE playlistId = :playlistId " +
            "AND (epgChannelId = :epgChannelId OR channelRemoteId = :channelRemoteId) " +
            "AND startTimeMs >= :afterMs " +
            "ORDER BY startTimeMs ASC LIMIT 1"
    )
    suspend fun getNextProgram(
        playlistId: Long,
        epgChannelId: String,
        channelRemoteId: String,
        afterMs: Long
    ): EpgProgramEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAll(programs: List<EpgProgramEntity>)

    @Query("DELETE FROM epg_programs WHERE playlistId = :playlistId AND endTimeMs < :cutoffMs")
    suspend fun pruneOld(playlistId: Long, cutoffMs: Long)

    @Query("DELETE FROM epg_programs WHERE playlistId = :playlistId")
    suspend fun deleteByPlaylist(playlistId: Long)
}
