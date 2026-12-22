package com.smartview.player.data.db

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase

@Database(
    entities = [
        PlaylistEntity::class,
        CategoryEntity::class,
        ChannelEntity::class,
        MediaItemEntity::class,
        MediaItemFtsEntity::class,
        EpisodeEntity::class,
        EpgProgramEntity::class
    ],
    version = 1,
    exportSchema = false
)
abstract class SmartViewDatabase : RoomDatabase() {
    abstract fun playlistDao(): PlaylistDao
    abstract fun categoryDao(): CategoryDao
    abstract fun channelDao(): ChannelDao
    abstract fun mediaItemDao(): MediaItemDao
    abstract fun episodeDao(): EpisodeDao
    abstract fun epgDao(): EpgDao

    companion object {
        @Volatile
        private var instance: SmartViewDatabase? = null

        fun getInstance(context: Context): SmartViewDatabase {
            return instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    SmartViewDatabase::class.java,
                    "smartview_catalog.db"
                )
                    .setJournalMode(JournalMode.WRITE_AHEAD_LOGGING)
                    .fallbackToDestructiveMigration()
                    .build()
                    .also { instance = it }
            }
        }
    }
}
