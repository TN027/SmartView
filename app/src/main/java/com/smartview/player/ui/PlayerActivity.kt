package com.smartview.player.ui

import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.View
import android.widget.SeekBar
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import com.smartview.player.R
import com.smartview.player.SmartViewApp
import com.smartview.player.data.db.ChannelEntity
import com.smartview.player.data.db.EpgProgramEntity
import com.smartview.player.data.db.EpisodeEntity
import com.smartview.player.data.network.ResolvedStream
import com.smartview.player.data.network.StreamError
import com.smartview.player.data.security.PreferredPlayer
import com.smartview.player.databinding.ActivityPlayerBinding
import com.smartview.player.player.ExternalPlayerLauncher
import com.smartview.player.player.ExternalPlayerType
import com.smartview.player.player.PlayerFactory
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class PlayerActivity : AppCompatActivity() {

    private lateinit var binding: ActivityPlayerBinding
    private val app by lazy { SmartViewApp.instance }

    private var player: ExoPlayer? = null
    private var currentStream: ResolvedStream? = null
    private var mode: String = MODE_LIVE
    private var playlistId: Long = 0L

    // Live TV state
    private var liveChannels: List<ChannelEntity> = emptyList()
    private var currentChannelIndex: Int = 0
    private var categoryId: String? = null
    private var digitBuffer = StringBuilder()

    // VOD / Series state
    private var movieRemoteId: String = ""
    private var movieTitle: String = ""
    private var seriesRemoteId: String = ""
    private var seriesTitle: String = ""
    private var episodes: List<EpisodeEntity> = emptyList()
    private var currentEpisodeIndex: Int = 0

    // Catch-up state
    private var catchupChannelRemoteId: String = ""
    private var catchupTitle: String = ""
    private var catchupStartMs: Long = 0L
    private var catchupEndMs: Long = 0L
    private var catchupProgramId: String = ""

    private var sessionRetried = false
    private var strippedHeadersRetried = false
    private var aspectModeIndex = 0
    private val aspectModes = listOf(
        AspectRatioFrameLayout.RESIZE_MODE_FIT to "Fit",
        AspectRatioFrameLayout.RESIZE_MODE_FILL to "Stretch",
        AspectRatioFrameLayout.RESIZE_MODE_ZOOM to "Zoom"
    )

    private val handler = Handler(Looper.getMainLooper())
    private val clockFmt = SimpleDateFormat("HH:mm", Locale.getDefault())
    private var nextEpJob: Job? = null
    private var digitJob: Job? = null
    private var resolveJob: Job? = null

    private val hideOverlayRunnable = Runnable {
        binding.controlsOverlay.visibility = View.GONE
    }

    private val progressTicker = object : Runnable {
        override fun run() {
            val p = player
            if (p != null && mode != MODE_LIVE) {
                val dur = p.duration.coerceAtLeast(0L)
                val pos = p.currentPosition.coerceAtLeast(0L)
                if (dur > 0) {
                    binding.seekBar.max = 1000
                    binding.seekBar.progress = ((pos * 1000L) / dur).toInt().coerceIn(0, 1000)
                }
                binding.txtPosition.text = formatTime(pos)
                binding.txtDuration.text = formatTime(dur)
            }
            binding.txtPlayerClock.text = clockFmt.format(Date())
            handler.postDelayed(this, 1000L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityPlayerBinding.inflate(layoutInflater)
        setContentView(binding.root)

        mode = intent.getStringExtra(EXTRA_MODE) ?: MODE_LIVE
        playlistId = intent.getLongExtra(EXTRA_PLAYLIST_ID, 0L)
        categoryId = intent.getStringExtra(EXTRA_CATEGORY_ID)
        movieRemoteId = intent.getStringExtra(EXTRA_REMOTE_ID).orEmpty()
        movieTitle = intent.getStringExtra(EXTRA_TITLE).orEmpty()
        seriesRemoteId = intent.getStringExtra(EXTRA_SERIES_ID).orEmpty()
        seriesTitle = intent.getStringExtra(EXTRA_TITLE).orEmpty()
        currentEpisodeIndex = intent.getIntExtra(EXTRA_EPISODE_INDEX, 0)
        catchupChannelRemoteId = intent.getStringExtra(EXTRA_REMOTE_ID).orEmpty()
        catchupTitle = intent.getStringExtra(EXTRA_TITLE).orEmpty()
        catchupStartMs = intent.getLongExtra(EXTRA_CATCHUP_START, 0L)
        catchupEndMs = intent.getLongExtra(EXTRA_CATCHUP_END, 0L)
        catchupProgramId = intent.getStringExtra(EXTRA_CATCHUP_ID).orEmpty()

        initPlayer()
        setupControls()
        startInitialPlayback()
        handler.post(progressTicker)
    }

    private fun initPlayer() {
        val (exo, _) = PlayerFactory.createExoPlayer(this, app.settings)
        player = exo
        binding.playerView.player = exo
        exo.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                when (playbackState) {
                    Player.STATE_BUFFERING -> {
                        binding.loadingOverlay.visibility = View.VISIBLE
                        binding.txtLoadingMessage.setText(R.string.player_loading)
                    }
                    Player.STATE_READY -> {
                        binding.loadingOverlay.visibility = View.GONE
                        binding.errorOverlay.visibility = View.GONE
                        binding.btnPlayPause.text = if (exo.playWhenReady) "Pause" else "Play"
                    }
                    Player.STATE_ENDED -> {
                        binding.loadingOverlay.visibility = View.GONE
                        if (mode == MODE_SERIES && app.settings.autoNextEpisode && currentEpisodeIndex + 1 < episodes.size) {
                            startNextEpisodeCountdown()
                        }
                    }
                    Player.STATE_IDLE -> Unit
                }
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                binding.btnPlayPause.text = if (isPlaying) "Pause" else "Play"
            }

            override fun onPlayerError(error: PlaybackException) {
                val failure = PlayerFactory.classifyPlaybackError(error)
                if (failure.shouldRefreshSession && !sessionRetried) {
                    sessionRetried = true
                    showLoading(getString(R.string.player_refreshing_session))
                    resolveAndPlay(forceRefresh = true)
                } else if (!strippedHeadersRetried && currentStream != null) {
                    // Fallback for VOD CDNs that reject Stalker Cookie/Referer headers with 403/IO errors
                    strippedHeadersRetried = true
                    val base = currentStream!!
                    val cleanHeaders = base.headers.filterKeys { it.equals("User-Agent", ignoreCase = true) }
                    val fallbackStream = base.copy(headers = cleanHeaders)
                    currentStream = fallbackStream
                    player?.let { prepareStream(it, fallbackStream) }
                } else {
                    showError("${failure.message}\n${currentStream?.url?.let { u -> u.substringBefore("?").take(70) }.orEmpty()}".trim())
                }
            }
        })
    }

    private fun setupControls() {
        binding.txtLiveBadge.visibility = if (mode == MODE_LIVE) View.VISIBLE else View.GONE
        binding.seekRow.visibility = if (mode == MODE_LIVE) View.GONE else View.VISIBLE
        binding.btnRewind.visibility = if (mode == MODE_LIVE) View.GONE else View.VISIBLE
        binding.btnForward.visibility = if (mode == MODE_LIVE) View.GONE else View.VISIBLE

        binding.btnPlayPause.setOnClickListener {
            val p = player ?: return@setOnClickListener
            if (p.isPlaying) p.pause() else p.play()
            scheduleHideOverlay()
        }
        binding.btnRewind.setOnClickListener { seekBy(-10_000L) }
        binding.btnForward.setOnClickListener { seekBy(10_000L) }

        binding.seekBar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                if (fromUser) {
                    val dur = player?.duration?.coerceAtLeast(0L) ?: 0L
                    if (dur > 0) player?.seekTo((dur * progress) / 1000L)
                }
            }
            override fun onStartTrackingTouch(seekBar: SeekBar?) {
                handler.removeCallbacks(hideOverlayRunnable)
            }
            override fun onStopTrackingTouch(seekBar: SeekBar?) {
                scheduleHideOverlay()
            }
        })

        binding.btnTracks.setOnClickListener { showTracksDialog() }
        binding.btnAspect.setOnClickListener {
            aspectModeIndex = (aspectModeIndex + 1) % aspectModes.size
            val (rm, label) = aspectModes[aspectModeIndex]
            binding.playerView.resizeMode = rm
            binding.btnAspect.text = label
            scheduleHideOverlay()
        }
        binding.btnExternalVlc.setOnClickListener { openExternal(ExternalPlayerType.VLC) }
        binding.btnExternalMx.setOnClickListener { openExternal(ExternalPlayerType.MX_PLAYER) }
        binding.btnOpenVlc.setOnClickListener { openExternal(ExternalPlayerType.VLC) }
        binding.btnRetry.setOnClickListener {
            sessionRetried = false
            strippedHeadersRetried = false
            binding.errorOverlay.visibility = View.GONE
            resolveAndPlay(forceRefresh = true)
        }
        binding.btnBackError.setOnClickListener { finish() }
        binding.btnPlayNextNow.setOnClickListener { playNextEpisodeNow() }

        binding.playerView.setOnClickListener { toggleOverlay() }
    }

    private fun startInitialPlayback() {
        when (mode) {
            MODE_LIVE -> {
                val targetRemoteId = intent.getStringExtra(EXTRA_REMOTE_ID).orEmpty()
                lifecycleScope.launch {
                    val channels = withContext(Dispatchers.IO) {
                        app.repository.getChannels(playlistId, categoryId, limit = 1500, offset = 0)
                    }
                    liveChannels = channels
                    val idx = channels.indexOfFirst { it.remoteId == targetRemoteId }.coerceAtLeast(0)
                    currentChannelIndex = idx
                    resolveAndPlay(forceRefresh = false)
                }
            }

            MODE_SERIES -> {
                lifecycleScope.launch {
                    val eps = withContext(Dispatchers.IO) {
                        runCatching { app.repository.getSeriesEpisodes(playlistId, seriesRemoteId) }.getOrDefault(emptyList())
                    }
                    episodes = eps
                    if (episodes.isEmpty()) {
                        showError("No playable episodes found for this series.")
                    } else {
                        currentEpisodeIndex = currentEpisodeIndex.coerceIn(0, episodes.lastIndex)
                        resolveAndPlay(forceRefresh = false)
                    }
                }
            }

            else -> resolveAndPlay(forceRefresh = false)
        }
    }

    private fun resolveAndPlay(forceRefresh: Boolean) {
        cancelNextEpisodeCountdown()
        resolveJob?.cancel()
        showLoading(if (forceRefresh) getString(R.string.player_refreshing_session) else getString(R.string.player_loading))

        resolveJob = lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    when (mode) {
                        MODE_LIVE -> {
                            val ch = liveChannels.getOrNull(currentChannelIndex)
                                ?: throw StreamError.NotFound("Channel unavailable")
                            app.repository.resolveLiveStream(playlistId, ch.remoteId, forceRefresh)
                        }
                        MODE_MOVIE -> app.repository.resolveMovieStream(playlistId, movieRemoteId, forceRefresh)
                        MODE_SERIES -> {
                            val ep = episodes.getOrNull(currentEpisodeIndex)
                                ?: throw StreamError.NotFound("Episode unavailable")
                            app.repository.resolveEpisodeStream(playlistId, ep, forceRefresh)
                        }
                        MODE_CATCHUP -> {
                            val ch = app.repository.getChannelByRemoteId(playlistId, catchupChannelRemoteId)
                                ?: throw StreamError.NotFound("Channel not found")
                            val prog = EpgProgramEntity(
                                playlistId = playlistId,
                                epgChannelId = ch.epgChannelId,
                                channelRemoteId = ch.remoteId,
                                title = catchupTitle,
                                startTimeMs = catchupStartMs,
                                endTimeMs = catchupEndMs,
                                hasArchive = true,
                                catchupId = catchupProgramId
                            )
                            app.repository.resolveCatchupStream(playlistId, ch, prog)
                        }
                        else -> throw StreamError.InvalidResponse("Unknown playback mode")
                    }
                }
            }

            result.onSuccess { stream ->
                currentStream = stream
                strippedHeadersRetried = false
                binding.txtPlayerTitle.text = stream.title.ifBlank { movieTitle.ifBlank { seriesTitle } }
                updateSubtitleInfo()

                // Honor user's preferred external player when first launching VOD/Live
                if (!forceRefresh && app.settings.preferredPlayer != PreferredPlayer.INTERNAL) {
                    val target = if (app.settings.preferredPlayer == PreferredPlayer.VLC) {
                        ExternalPlayerType.VLC
                    } else {
                        ExternalPlayerType.MX_PLAYER
                    }
                    if (ExternalPlayerLauncher.launch(this@PlayerActivity, target, stream.url, stream.title, stream.headers)) {
                        finish()
                        return@launch
                    }
                }

                val exo = player ?: return@launch
                prepareStream(exo, stream)
                showOverlayTemporarily()
            }.onFailure { err ->
                when (err) {
                    is StreamError.Forbidden, is StreamError.Unauthorized -> {
                        if (!sessionRetried) {
                            sessionRetried = true
                            resolveAndPlay(forceRefresh = true)
                        } else {
                            showError(getString(R.string.player_error_403))
                        }
                    }
                    is StreamError.NotFound -> showError(getString(R.string.player_error_404))
                    is StreamError.Timeout -> showError(getString(R.string.player_error_timeout))
                    else -> showError(err.message ?: getString(R.string.player_error_generic))
                }
            }
        }
    }

    @OptIn(UnstableApi::class)
    private fun prepareStream(exo: ExoPlayer, stream: ResolvedStream) {
        exo.setMediaSource(PlayerFactory.buildMediaSource(this, app.settings, stream))
        exo.prepare()
        exo.playWhenReady = true
    }

    private fun updateSubtitleInfo() {
        if (mode == MODE_LIVE) {
            val ch = liveChannels.getOrNull(currentChannelIndex) ?: return
            lifecycleScope.launch {
                val now = withContext(Dispatchers.IO) { app.repository.getCurrentProgram(ch) }
                val next = withContext(Dispatchers.IO) { app.repository.getNextProgram(ch) }
                val parts = mutableListOf<String>()
                parts.add("CH ${ch.number}")
                if (now != null) parts.add("Now: ${now.title}")
                if (next != null) parts.add("Next: ${next.title}")
                binding.txtPlayerSubtitle.text = parts.joinToString("  ·  ")
            }
        } else if (mode == MODE_SERIES) {
            val ep = episodes.getOrNull(currentEpisodeIndex)
            binding.txtPlayerSubtitle.text = "$seriesTitle · S${ep?.seasonNumber ?: 1}E${ep?.episodeNumber ?: 1}"
        } else if (mode == MODE_CATCHUP) {
            binding.txtPlayerSubtitle.text = "Catch-up Replay"
        } else {
            binding.txtPlayerSubtitle.text = "Movie"
        }
    }

    private fun zapChannel(delta: Int) {
        if (mode != MODE_LIVE || liveChannels.isEmpty()) return
        sessionRetried = false
        currentChannelIndex = (currentChannelIndex + delta + liveChannels.size) % liveChannels.size
        resolveAndPlay(forceRefresh = false)
    }

    private fun handleDigitInput(digit: Char) {
        if (mode != MODE_LIVE) return
        if (digitBuffer.length >= 4) digitBuffer.clear()
        digitBuffer.append(digit)
        binding.txtChannelDigits.visibility = View.VISIBLE
        binding.txtChannelDigits.text = digitBuffer.toString()

        digitJob?.cancel()
        digitJob = lifecycleScope.launch {
            delay(1400L)
            val num = digitBuffer.toString().toIntOrNull()
            digitBuffer.clear()
            binding.txtChannelDigits.visibility = View.GONE
            if (num != null) {
                val idx = liveChannels.indexOfFirst { it.number == num }
                if (idx >= 0) {
                    sessionRetried = false
                    currentChannelIndex = idx
                    resolveAndPlay(forceRefresh = false)
                } else {
                    Toast.makeText(this@PlayerActivity, "Channel $num not found", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun startNextEpisodeCountdown() {
        cancelNextEpisodeCountdown()
        binding.nextEpisodeBanner.visibility = View.VISIBLE
        nextEpJob = lifecycleScope.launch {
            for (sec in 6 downTo 1) {
                binding.txtNextEpisode.text = getString(R.string.player_next_episode_in, sec)
                delay(1000L)
            }
            playNextEpisodeNow()
        }
    }

    private fun cancelNextEpisodeCountdown() {
        nextEpJob?.cancel()
        nextEpJob = null
        binding.nextEpisodeBanner.visibility = View.GONE
    }

    private fun playNextEpisodeNow() {
        cancelNextEpisodeCountdown()
        if (currentEpisodeIndex + 1 < episodes.size) {
            currentEpisodeIndex++
            sessionRetried = false
            resolveAndPlay(forceRefresh = false)
        }
    }

    private fun seekBy(deltaMs: Long) {
        val p = player ?: return
        if (mode == MODE_LIVE) return
        val dur = p.duration.coerceAtLeast(0L)
        val target = (p.currentPosition + deltaMs).coerceIn(0L, if (dur > 0) dur else Long.MAX_VALUE)
        p.seekTo(target)
        showOverlayTemporarily()
    }

    private fun showTracksDialog() {
        val p = player ?: return
        val audio = PlayerFactory.extractTrackOptions(p, C.TRACK_TYPE_AUDIO)
        val subs = PlayerFactory.extractTrackOptions(p, C.TRACK_TYPE_TEXT)
        val labels = mutableListOf<String>()
        val actions = mutableListOf<() -> Unit>()

        audio.forEach { opt ->
            labels.add("Audio: ${opt.label}${if (opt.selected) "  ✓" else ""}")
            actions.add { PlayerFactory.selectTrack(p, C.TRACK_TYPE_AUDIO, opt.groupIndex, opt.trackIndex) }
        }
        labels.add("Subtitles: Off")
        actions.add { PlayerFactory.disableTrackType(p, C.TRACK_TYPE_TEXT) }
        subs.forEach { opt ->
            labels.add("Sub: ${opt.label}${if (opt.selected) "  ✓" else ""}")
            actions.add { PlayerFactory.selectTrack(p, C.TRACK_TYPE_TEXT, opt.groupIndex, opt.trackIndex) }
        }

        if (labels.size <= 1 && audio.isEmpty() && subs.isEmpty()) {
            Toast.makeText(this, "No alternate tracks available.", Toast.LENGTH_SHORT).show()
            return
        }
        AlertDialog.Builder(this, R.style.SmartView_Dialog)
            .setTitle(R.string.action_tracks)
            .setItems(labels.toTypedArray()) { _, which -> actions[which]() }
            .show()
    }

    private fun openExternal(type: ExternalPlayerType) {
        val stream = currentStream ?: return
        val ok = ExternalPlayerLauncher.launch(this, type, stream.url, stream.title, stream.headers)
        if (!ok) {
            Toast.makeText(this, getString(R.string.player_external_not_installed, type.displayName), Toast.LENGTH_SHORT).show()
        }
    }

    private fun showLoading(msg: String) {
        binding.errorOverlay.visibility = View.GONE
        binding.loadingOverlay.visibility = View.VISIBLE
        binding.txtLoadingMessage.text = msg
    }

    private fun showError(msg: String) {
        binding.loadingOverlay.visibility = View.GONE
        binding.errorOverlay.visibility = View.VISIBLE
        binding.txtErrorMessage.text = msg
        binding.btnRetry.requestFocus()
    }

    private fun toggleOverlay() {
        if (binding.controlsOverlay.visibility == View.VISIBLE) {
            binding.controlsOverlay.visibility = View.GONE
        } else {
            showOverlayTemporarily()
        }
    }

    private fun showOverlayTemporarily() {
        binding.controlsOverlay.visibility = View.VISIBLE
        scheduleHideOverlay()
    }

    private fun scheduleHideOverlay() {
        handler.removeCallbacks(hideOverlayRunnable)
        handler.postDelayed(hideOverlayRunnable, 5000L)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (binding.nextEpisodeBanner.visibility == View.VISIBLE &&
            (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER)
        ) {
            playNextEpisodeNow()
            return true
        }
        when (keyCode) {
            KeyEvent.KEYCODE_CHANNEL_UP -> {
                zapChannel(1); return true
            }
            KeyEvent.KEYCODE_CHANNEL_DOWN -> {
                zapChannel(-1); return true
            }
            KeyEvent.KEYCODE_DPAD_UP -> {
                if (binding.controlsOverlay.visibility != View.VISIBLE && mode == MODE_LIVE) {
                    zapChannel(-1); return true
                }
            }
            KeyEvent.KEYCODE_DPAD_DOWN -> {
                if (binding.controlsOverlay.visibility != View.VISIBLE && mode == MODE_LIVE) {
                    zapChannel(1); return true
                }
            }
            KeyEvent.KEYCODE_DPAD_LEFT -> {
                if (binding.controlsOverlay.visibility != View.VISIBLE && mode != MODE_LIVE) {
                    seekBy(-10_000L); return true
                }
            }
            KeyEvent.KEYCODE_DPAD_RIGHT -> {
                if (binding.controlsOverlay.visibility != View.VISIBLE && mode != MODE_LIVE) {
                    seekBy(10_000L); return true
                }
            }
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                player?.let { if (it.isPlaying) it.pause() else it.play() }
                showOverlayTemporarily()
                return true
            }
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                seekBy(30_000L); return true
            }
            KeyEvent.KEYCODE_MEDIA_REWIND -> {
                seekBy(-30_000L); return true
            }
            KeyEvent.KEYCODE_INFO, KeyEvent.KEYCODE_MENU -> {
                toggleOverlay(); return true
            }
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                if (binding.controlsOverlay.visibility != View.VISIBLE && binding.errorOverlay.visibility != View.VISIBLE) {
                    showOverlayTemporarily()
                    binding.btnPlayPause.requestFocus()
                    return true
                }
            }
            KeyEvent.KEYCODE_BACK -> {
                if (binding.nextEpisodeBanner.visibility == View.VISIBLE) {
                    cancelNextEpisodeCountdown(); return true
                }
                if (binding.controlsOverlay.visibility == View.VISIBLE) {
                    binding.controlsOverlay.visibility = View.GONE; return true
                }
            }
            in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> {
                handleDigitInput(('0' + (keyCode - KeyEvent.KEYCODE_0)))
                return true
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun formatTime(ms: Long): String {
        val totalSec = (ms / 1000L).coerceAtLeast(0L)
        val h = totalSec / 3600
        val m = (totalSec % 3600) / 60
        val s = totalSec % 60
        return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%02d:%02d".format(m, s)
    }

    override fun onPause() {
        super.onPause()
        player?.pause()
    }

    override fun onResume() {
        super.onResume()
        player?.play()
    }

    override fun onDestroy() {
        super.onDestroy()
        handler.removeCallbacksAndMessages(null)
        resolveJob?.cancel()
        digitJob?.cancel()
        nextEpJob?.cancel()
        player?.release()
        player = null
    }

    companion object {
        private const val EXTRA_MODE = "mode"
        private const val EXTRA_PLAYLIST_ID = "playlist_id"
        private const val EXTRA_CATEGORY_ID = "category_id"
        private const val EXTRA_REMOTE_ID = "remote_id"
        private const val EXTRA_SERIES_ID = "series_id"
        private const val EXTRA_EPISODE_INDEX = "episode_index"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_CATCHUP_START = "catchup_start"
        private const val EXTRA_CATCHUP_END = "catchup_end"
        private const val EXTRA_CATCHUP_ID = "catchup_id"

        private const val MODE_LIVE = "LIVE"
        private const val MODE_MOVIE = "MOVIE"
        private const val MODE_SERIES = "SERIES"
        private const val MODE_CATCHUP = "CATCHUP"

        fun startLive(context: Context, playlistId: Long, channelRemoteId: String, categoryId: String?) {
            context.startActivity(Intent(context, PlayerActivity::class.java).apply {
                putExtra(EXTRA_MODE, MODE_LIVE)
                putExtra(EXTRA_PLAYLIST_ID, playlistId)
                putExtra(EXTRA_REMOTE_ID, channelRemoteId)
                putExtra(EXTRA_CATEGORY_ID, categoryId)
            })
        }

        fun startMovie(context: Context, playlistId: Long, movieRemoteId: String, title: String) {
            context.startActivity(Intent(context, PlayerActivity::class.java).apply {
                putExtra(EXTRA_MODE, MODE_MOVIE)
                putExtra(EXTRA_PLAYLIST_ID, playlistId)
                putExtra(EXTRA_REMOTE_ID, movieRemoteId)
                putExtra(EXTRA_TITLE, title)
            })
        }

        fun startSeries(context: Context, playlistId: Long, seriesRemoteId: String, seriesTitle: String, startEpisodeIndex: Int) {
            context.startActivity(Intent(context, PlayerActivity::class.java).apply {
                putExtra(EXTRA_MODE, MODE_SERIES)
                putExtra(EXTRA_PLAYLIST_ID, playlistId)
                putExtra(EXTRA_SERIES_ID, seriesRemoteId)
                putExtra(EXTRA_TITLE, seriesTitle)
                putExtra(EXTRA_EPISODE_INDEX, startEpisodeIndex)
            })
        }

        fun startCatchup(
            context: Context,
            playlistId: Long,
            channelRemoteId: String,
            program: EpgProgramEntity
        ) {
            context.startActivity(Intent(context, PlayerActivity::class.java).apply {
                putExtra(EXTRA_MODE, MODE_CATCHUP)
                putExtra(EXTRA_PLAYLIST_ID, playlistId)
                putExtra(EXTRA_REMOTE_ID, channelRemoteId)
                putExtra(EXTRA_TITLE, program.title)
                putExtra(EXTRA_CATCHUP_START, program.startTimeMs)
                putExtra(EXTRA_CATCHUP_END, program.endTimeMs)
                putExtra(EXTRA_CATCHUP_ID, program.catchupId)
            })
        }
    }
}
