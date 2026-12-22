package com.smartview.player.player

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import com.smartview.player.data.network.ResolvedStream
import com.smartview.player.data.security.BufferPreset
import com.smartview.player.data.security.SettingsRepository
import okhttp3.OkHttpClient
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit

data class TrackOption(
    val groupIndex: Int,
    val trackIndex: Int,
    val label: String,
    val selected: Boolean,
    val trackType: Int
)

sealed class PlaybackFailure(val message: String, val shouldRefreshSession: Boolean) {
    class Forbidden(message: String) : PlaybackFailure(message, true)
    class NotFound(message: String) : PlaybackFailure(message, false)
    class Timeout(message: String) : PlaybackFailure(message, false)
    class Generic(message: String) : PlaybackFailure(message, false)
}

@OptIn(UnstableApi::class)
object PlayerFactory {
    fun buildOkHttpForStreaming(userAgent: String): OkHttpClient {
        return OkHttpClient.Builder()
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(25, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .retryOnConnectionFailure(true)
            .addInterceptor { chain ->
                val req = chain.request()
                val next = if (req.header("User-Agent") == null) {
                    req.newBuilder().header("User-Agent", userAgent).build()
                } else {
                    req
                }
                chain.proceed(next)
            }
            .build()
    }

    fun createExoPlayer(
        context: Context,
        settings: SettingsRepository,
        headers: Map<String, String> = emptyMap(),
        presetOverride: BufferPreset? = null
    ): Pair<ExoPlayer, DefaultTrackSelector> {
        val preset = presetOverride ?: settings.bufferPreset
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                preset.minBufferMs,
                preset.maxBufferMs,
                preset.startPlaybackMs,
                preset.rebufferMs
            )
            .setPrioritizeTimeOverSizeThresholds(true)
            .build()

        val trackSelector = DefaultTrackSelector(context)
        val okHttp = buildOkHttpForStreaming(headers["User-Agent"] ?: settings.customUserAgent)
        val httpFactory = OkHttpDataSource.Factory(okHttp).apply {
            if (headers.isNotEmpty()) setDefaultRequestProperties(headers)
        }
        val dataSourceFactory = DefaultDataSource.Factory(context, httpFactory)
        val mediaSourceFactory = DefaultMediaSourceFactory(dataSourceFactory)

        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
            .build()

        val player = ExoPlayer.Builder(context)
            .setLoadControl(loadControl)
            .setTrackSelector(trackSelector)
            .setMediaSourceFactory(mediaSourceFactory)
            .setAudioAttributes(audioAttrs, false)
            .setHandleAudioBecomingNoisy(true)
            .build()

        return player to trackSelector
    }

    /**
     * Builds a per-stream MediaSource carrying exact provider headers (User-Agent,
     * Cookie, Referer, Authorization) so strict Stalker/Xtream CDNs do not return 403.
     */
    fun buildMediaSource(
        context: Context,
        settings: SettingsRepository,
        stream: ResolvedStream
    ): MediaSource {
        val ua = stream.headers["User-Agent"]?.takeIf { it.isNotBlank() } ?: settings.customUserAgent
        val okHttp = buildOkHttpForStreaming(ua)
        val httpFactory = OkHttpDataSource.Factory(okHttp)
            .setUserAgent(ua)
            .apply {
                if (stream.headers.isNotEmpty()) {
                    setDefaultRequestProperties(stream.headers)
                }
            }
        val dataSourceFactory = DefaultDataSource.Factory(context, httpFactory)
        return DefaultMediaSourceFactory(dataSourceFactory).createMediaSource(buildMediaItem(stream))
    }

    fun buildMediaItem(stream: ResolvedStream): MediaItem {
        val builder = MediaItem.Builder().setUri(Uri.parse(stream.url))
        if (stream.isLive) {
            builder.setLiveConfiguration(
                MediaItem.LiveConfiguration.Builder()
                    .setMaxPlaybackSpeed(1.02f)
                    .setMinPlaybackSpeed(0.98f)
                    .build()
            )
        }
        return builder.build()
    }

    fun classifyPlaybackError(error: PlaybackException): PlaybackFailure {
        val cause = error.cause
        if (cause is HttpDataSource.InvalidResponseCodeException) {
            return when (cause.responseCode) {
                401, 403 -> PlaybackFailure.Forbidden(
                    "HTTP ${cause.responseCode}: Access denied or session expired."
                )
                404 -> PlaybackFailure.NotFound(
                    "HTTP 404: Stream not found or currently offline."
                )
                else -> PlaybackFailure.Generic(
                    "Stream server returned HTTP ${cause.responseCode}."
                )
            }
        }
        if (cause is SocketTimeoutException || error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT) {
            return PlaybackFailure.Timeout("Stream connection timed out.")
        }
        if (error.errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED ||
            error.errorCode == PlaybackException.ERROR_CODE_DECODING_FAILED
        ) {
            return PlaybackFailure.Generic("Hardware video decoder unavailable or limit reached.")
        }
        return PlaybackFailure.Generic(error.message ?: "Unable to play this stream.")
    }

    fun extractTrackOptions(player: Player, trackType: Int): List<TrackOption> {
        val options = mutableListOf<TrackOption>()
        val groups: List<Tracks.Group> = player.currentTracks.groups
        groups.forEachIndexed { gIdx, group ->
            if (group.type == trackType) {
                for (tIdx in 0 until group.length) {
                    val format = group.getTrackFormat(tIdx)
                    val lang = format.language?.uppercase().orEmpty()
                    val label = format.label.orEmpty()
                    val desc = buildString {
                        if (label.isNotBlank()) append(label)
                        if (lang.isNotBlank()) {
                            if (isNotEmpty()) append(" · ")
                            append(lang)
                        }
                        if (trackType == C.TRACK_TYPE_AUDIO && format.channelCount > 0) {
                            if (isNotEmpty()) append(" ")
                            append("(${format.channelCount}ch)")
                        }
                        if (isBlank()) append("Track ${options.size + 1}")
                    }
                    options.add(
                        TrackOption(
                            groupIndex = gIdx,
                            trackIndex = tIdx,
                            label = desc,
                            selected = group.isTrackSelected(tIdx),
                            trackType = trackType
                        )
                    )
                }
            }
        }
        return options
    }

    fun selectTrack(player: Player, trackType: Int, groupIndex: Int, trackIndex: Int) {
        val group = player.currentTracks.groups.getOrNull(groupIndex) ?: return
        val params = player.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(trackType, false)
            .clearOverridesOfType(trackType)
            .addOverride(TrackSelectionOverride(group.mediaTrackGroup, trackIndex))
            .build()
        player.trackSelectionParameters = params
    }

    fun disableTrackType(player: Player, trackType: Int) {
        val params = player.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(trackType, true)
            .build()
        player.trackSelectionParameters = params
    }
}
