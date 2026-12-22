package com.smartview.player

import android.app.Application
import com.smartview.player.data.db.SmartViewDatabase
import com.smartview.player.data.network.HttpClientFactory
import com.smartview.player.data.repository.PlaylistRepository
import com.smartview.player.data.security.SettingsRepository

class SmartViewApp : Application() {
    lateinit var database: SmartViewDatabase
        private set
    lateinit var settings: SettingsRepository
        private set
    lateinit var repository: PlaylistRepository
        private set

    override fun onCreate() {
        super.onCreate()
        instance = this
        settings = SettingsRepository(this)
        database = SmartViewDatabase.getInstance(this)
        val okHttp = HttpClientFactory.create(settings)
        repository = PlaylistRepository(database, okHttp, settings)
    }

    companion object {
        lateinit var instance: SmartViewApp
            private set
    }
}
