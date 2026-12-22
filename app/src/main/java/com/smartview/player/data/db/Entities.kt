package com.smartview.player.data.db

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.Fts4
import androidx.room.Index
import androidx.room.PrimaryKey

object PlaylistType {
    const val STALKER = "STALKER"
    const val XTREAM = "XTREAM"
    const val M3U = "M3U"
}

object ContentType {
    const val LIVE = "LIVE"
    const val MOVIE = "MOVIE"
    const val SERIES = "SERIES"
}

@Entity(tableName = "playlists")
data class PlaylistEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String,
    val type: String, // STALKER | XTREAM | M3U
    val serverUrl: String,
    val macAddress: String = "",
    val deviceId: String = "",
    val deviceId2: String = "",
    val serialNumber: String = "",
    val signature: String = "",
    val username: String = "",
    val password: String = "",
    val epgUrl: String = "",
    val userAgent: String = "",
    val isActive: Boolean = false,
    val authToken: String = "",
    val tokenExpiryMs: Long = 0L,
    val lastSyncedAt: Long = 0L
)

@Entity(
    tableName = "categories",
    indices = [
        Index(value = ["playlistId", "contentType", "remoteId"], unique = true),
        Index(value = ["playlistId", "contentType", "isHindi", "sortOrder"])
    ]
)
data class CategoryEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val playlistId: Long,
    val remoteId: String,
    val name: String,
    val contentType: String, // LIVE | MOVIE | SERIES
    val sortOrder: Int = 0,
    val isAdult: Boolean = false,
    val isHindi: Boolean = false
)

@Entity(
    tableName = "channels",
    indices = [
        Index(value = ["playlistId", "remoteId"], unique = true),
        Index(value = ["playlistId", "categoryId", "sortOrder"]),
        Index(value = ["playlistId", "isFavorite"]),
        Index(value = ["playlistId", "epgChannelId"]),
        Index(value = ["playlistId", "number"]),
        Index(value = ["playlistId", "normalizedName"])
    ]
)
data class ChannelEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val playlistId: Long,
    val remoteId: String,
    val number: Int,
    val name: String,
    val normalizedName: String,
    val categoryId: String,
    val logoUrl: String = "",
    val streamUrl: String = "",
    val cmd: String = "",
    val epgChannelId: String = "",
    val tvArchiveDays: Int = 0,
    val catchupSource: String = "",
    val isFavorite: Boolean = false,
    val isAdult: Boolean = false,
    val sortOrder: Int = 0
)

/**
 * Stores VOD items strictly separated by [contentType]:
 * either [ContentType.MOVIE] or [ContentType.SERIES].
 */
@Entity(
    tableName = "media_items",
    indices = [
        Index(value = ["playlistId", "contentType", "remoteId"], unique = true),
        Index(value = ["playlistId", "contentType", "categoryId"]),
        Index(value = ["playlistId", "contentType", "isFavorite"]),
        Index(value = ["playlistId", "contentType", "isHindi", "addedAt"]),
        Index(value = ["playlistId", "contentType", "title"])
    ]
)
data class MediaItemEntity(
    @PrimaryKey(autoGenerate = true)
    @ColumnInfo(name = "rowid")
    val rowId: Long = 0,
    val playlistId: Long,
    val remoteId: String,
    val contentType: String, // strictly MOVIE or SERIES
    val title: String,
    val categoryId: String,
    val posterUrl: String = "",
    val backdropUrl: String = "",
    val year: String = "",
    val rating: String = "",
    val plot: String = "",
    val cast: String = "",
    val director: String = "",
    val genre: String = "",
    val durationSeconds: Int = 0,
    val streamExtension: String = "mp4",
    val streamUrl: String = "",
    val cmd: String = "",
    val isFavorite: Boolean = false,
    val isAdult: Boolean = false,
    val isHindi: Boolean = false,
    val addedAt: Long = 0L
)

/**
 * SQLite FTS4 virtual index synced automatically by Room for instant search
 * across 200,000-300,000 movies and series.
 */
@Fts4(contentEntity = MediaItemEntity::class)
@Entity(tableName = "media_items_fts")
data class MediaItemFtsEntity(
    @PrimaryKey
    @ColumnInfo(name = "rowid")
    val rowId: Long,
    val title: String,
    val genre: String,
    val cast: String,
    val director: String,
    val contentType: String
)

@Entity(
    tableName = "episodes",
    indices = [
        Index(value = ["playlistId", "seriesRemoteId", "seasonNumber", "episodeNumber"], unique = true)
    ]
)
data class EpisodeEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val playlistId: Long,
    val seriesRemoteId: String,
    val seasonNumber: Int,
    val episodeNumber: Int,
    val remoteId: String,
    val title: String,
    val plot: String = "",
    val streamUrl: String = "",
    val streamExtension: String = "mp4",
    val cmd: String = "",
    val durationSeconds: Int = 0,
    val airDate: String = "",
    val stillUrl: String = ""
)

@Entity(
    tableName = "epg_programs",
    indices = [
        Index(value = ["playlistId", "epgChannelId", "startTimeMs", "endTimeMs"]),
        Index(value = ["playlistId", "channelRemoteId", "startTimeMs"])
    ]
)
data class EpgProgramEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val playlistId: Long,
    val epgChannelId: String,
    val channelRemoteId: String = "",
    val title: String,
    val description: String = "",
    val startTimeMs: Long,
    val endTimeMs: Long,
    val hasArchive: Boolean = false,
    val catchupId: String = ""
)
