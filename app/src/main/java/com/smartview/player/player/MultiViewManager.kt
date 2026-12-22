package com.smartview.player.player

import android.content.Context
import android.media.MediaCodecList
import androidx.annotation.OptIn
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import com.smartview.player.data.db.ChannelEntity
import com.smartview.player.data.network.ResolvedStream
import com.smartview.player.data.security.BufferPreset
import com.smartview.player.data.security.SettingsRepository

/**
 * Manages 2 to 4 simultaneous ExoPlayer instances for Multi-View.
 * Routes audio exclusively to the currently focused tile and respects device
 * decoder limits gracefully.
 */
class MultiViewManager(
    private val context: Context,
    private val settings: SettingsRepository,
    private val onTileError: (slotIndex: Int, message: String, shouldRefresh: Boolean) -> Unit
) {
    private val players = arrayOfNulls<ExoPlayer>(MAX_SLOTS)
    val channels = arrayOfNulls<ChannelEntity>(MAX_SLOTS)
    var activeAudioSlot: Int = 0
        private set

    fun estimatedMaxHardwareDecoders(): Int {
        return runCatching {
            val list = MediaCodecList(MediaCodecList.REGULAR_CODECS)
            val max = list.codecInfos
                .filter { !it.isEncoder && it.supportedTypes.any { t -> t.equals("video/avc", true) } }
                .mapNotNull { info ->
                    runCatching {
                        info.getCapabilitiesForType("video/avc").maxSupportedInstances
                    }.getOrNull()
                }
                .maxOrNull() ?: MAX_SLOTS
            max.coerceIn(2, MAX_SLOTS)
        }.getOrDefault(MAX_SLOTS)
    }

    fun getOrCreatePlayer(slotIndex: Int, headers: Map<String, String> = emptyMap()): ExoPlayer {
        require(slotIndex in 0 until MAX_SLOTS)
        players[slotIndex]?.let { return it }

        // Use low-latency buffer profile in multi-view to keep RAM/bandwidth efficient
        val (player, _) = PlayerFactory.createExoPlayer(
            context = context,
            settings = settings,
            headers = headers,
            presetOverride = BufferPreset.LOW_LATENCY
        )
        player.volume = if (slotIndex == activeAudioSlot) 1f else 0f
        player.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                val failure = PlayerFactory.classifyPlaybackError(error)
                onTileError(slotIndex, failure.message, failure.shouldRefreshSession)
            }
        })
        players[slotIndex] = player
        return player
    }

    @OptIn(UnstableApi::class)
    fun playInSlot(slotIndex: Int, channel: ChannelEntity, stream: ResolvedStream) {
        channels[slotIndex] = channel
        val player = getOrCreatePlayer(slotIndex, stream.headers)
        player.setMediaSource(PlayerFactory.buildMediaSource(context, settings, stream))
        player.prepare()
        player.playWhenReady = true
        updateAudioFocus(activeAudioSlot)
    }

    fun updateAudioFocus(slotIndex: Int) {
        activeAudioSlot = slotIndex.coerceIn(0, MAX_SLOTS - 1)
        for (i in 0 until MAX_SLOTS) {
            players[i]?.volume = if (i == activeAudioSlot) 1f else 0f
        }
    }

    fun releaseSlot(slotIndex: Int) {
        if (slotIndex !in 0 until MAX_SLOTS) return
        players[slotIndex]?.release()
        players[slotIndex] = null
        channels[slotIndex] = null
    }

    fun releaseInactiveSlots(activeCount: Int) {
        for (i in activeCount until MAX_SLOTS) {
            releaseSlot(i)
        }
    }

    fun pauseAll() {
        players.forEach { it?.pause() }
    }

    fun resumeAll() {
        players.forEach { it?.play() }
    }

    fun releaseAll() {
        for (i in 0 until MAX_SLOTS) {
            releaseSlot(i)
        }
    }

    companion object {
        const val MAX_SLOTS = 4
    }
}
