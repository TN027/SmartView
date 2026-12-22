package com.smartview.player.data.security

object ParentalManager {
    private const val SESSION_UNLOCK_MS = 15 * 60 * 1000L

    @Volatile
    private var unlockedUntilMs: Long = 0L

    private val adultKeywords = listOf(
        "adult", "xxx", "18+", "erotic", "nsfw", "porn", "for adults", "playboy", "brazzers", "redlight"
    )

    fun isUnlocked(): Boolean = System.currentTimeMillis() < unlockedUntilMs

    fun unlockTemporarily() {
        unlockedUntilMs = System.currentTimeMillis() + SESSION_UNLOCK_MS
    }

    fun lockNow() {
        unlockedUntilMs = 0L
    }

    fun shouldShowAdult(settings: SettingsRepository): Boolean {
        if (!settings.parentalEnabled) return true
        if (!settings.hideAdultWhenLocked) return true
        return isUnlocked()
    }

    fun isLockedContent(settings: SettingsRepository, isAdult: Boolean): Boolean {
        return isAdult && settings.parentalEnabled && !isUnlocked()
    }

    fun looksAdult(name: String): Boolean {
        val lower = name.lowercase()
        return adultKeywords.any { lower.contains(it) }
    }
}
