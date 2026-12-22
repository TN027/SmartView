package com.smartview.player.data.security

import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import java.security.MessageDigest
import java.security.SecureRandom

enum class BufferPreset(val label: String, val minBufferMs: Int, val maxBufferMs: Int, val startPlaybackMs: Int, val rebufferMs: Int) {
    LOW_LATENCY("Low Latency (Fast Zap)", 8_000, 20_000, 800, 1_500),
    BALANCED("Balanced", 15_000, 45_000, 1_500, 3_000),
    HIGH_STABILITY("High Stability", 30_000, 90_000, 2_500, 5_000)
}

enum class PreferredPlayer(val label: String) {
    INTERNAL("SmartView (ExoPlayer)"),
    VLC("VLC"),
    MX_PLAYER("MX Player")
}

class SettingsRepository(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("smartview_settings", Context.MODE_PRIVATE)

    var bufferPreset: BufferPreset
        get() = runCatching {
            BufferPreset.valueOf(prefs.getString(KEY_BUFFER_PRESET, BufferPreset.LOW_LATENCY.name)!!)
        }.getOrDefault(BufferPreset.LOW_LATENCY)
        set(value) = prefs.edit().putString(KEY_BUFFER_PRESET, value.name).apply()

    var preferredPlayer: PreferredPlayer
        get() = runCatching {
            PreferredPlayer.valueOf(prefs.getString(KEY_PREFERRED_PLAYER, PreferredPlayer.INTERNAL.name)!!)
        }.getOrDefault(PreferredPlayer.INTERNAL)
        set(value) = prefs.edit().putString(KEY_PREFERRED_PLAYER, value.name).apply()

    var autoNextEpisode: Boolean
        get() = prefs.getBoolean(KEY_AUTO_NEXT_EP, true)
        set(value) = prefs.edit().putBoolean(KEY_AUTO_NEXT_EP, value).apply()

    var multiViewDefaultCount: Int
        get() = prefs.getInt(KEY_MULTIVIEW_COUNT, 4).coerceIn(2, 4)
        set(value) = prefs.edit().putInt(KEY_MULTIVIEW_COUNT, value.coerceIn(2, 4)).apply()

    var customUserAgent: String
        get() = prefs.getString(KEY_USER_AGENT, DEFAULT_USER_AGENT).orEmpty().ifBlank { DEFAULT_USER_AGENT }
        set(value) = prefs.edit().putString(KEY_USER_AGENT, value.trim()).apply()

    var epgOffsetHours: Int
        get() = prefs.getInt(KEY_EPG_OFFSET_HOURS, 0).coerceIn(-12, 12)
        set(value) = prefs.edit().putInt(KEY_EPG_OFFSET_HOURS, value.coerceIn(-12, 12)).apply()

    var parentalEnabled: Boolean
        get() = prefs.getBoolean(KEY_PARENTAL_ENABLED, false)
        set(value) = prefs.edit().putBoolean(KEY_PARENTAL_ENABLED, value).apply()

    var hideAdultWhenLocked: Boolean
        get() = prefs.getBoolean(KEY_HIDE_ADULT, true)
        set(value) = prefs.edit().putBoolean(KEY_HIDE_ADULT, value).apply()

    fun hasParentalPin(): Boolean = !prefs.getString(KEY_PIN_HASH, null).isNullOrBlank()

    fun setParentalPin(pin: String) {
        val salt = ByteArray(16).also { SecureRandom().nextBytes(it) }
        val saltB64 = Base64.encodeToString(salt, Base64.NO_WRAP)
        val hash = sha256(saltB64 + pin)
        prefs.edit()
            .putString(KEY_PIN_SALT, saltB64)
            .putString(KEY_PIN_HASH, hash)
            .apply()
    }

    fun verifyParentalPin(pin: String): Boolean {
        val salt = prefs.getString(KEY_PIN_SALT, null) ?: return false
        val expected = prefs.getString(KEY_PIN_HASH, null) ?: return false
        return MessageDigest.isEqual(sha256(salt + pin).toByteArray(), expected.toByteArray())
    }

    private fun sha256(input: String): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }

    companion object {
        const val DEFAULT_USER_AGENT = "SmartView/1.0 (Android TV; ExoPlayer)"
        private const val KEY_BUFFER_PRESET = "buffer_preset"
        private const val KEY_PREFERRED_PLAYER = "preferred_player"
        private const val KEY_AUTO_NEXT_EP = "auto_next_ep"
        private const val KEY_MULTIVIEW_COUNT = "multiview_count"
        private const val KEY_USER_AGENT = "user_agent"
        private const val KEY_EPG_OFFSET_HOURS = "epg_offset_hours"
        private const val KEY_PARENTAL_ENABLED = "parental_enabled"
        private const val KEY_HIDE_ADULT = "hide_adult"
        private const val KEY_PIN_SALT = "pin_salt"
        private const val KEY_PIN_HASH = "pin_hash"
    }
}
