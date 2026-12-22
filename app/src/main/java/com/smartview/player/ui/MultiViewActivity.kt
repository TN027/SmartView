package com.smartview.player.ui

import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import androidx.media3.ui.PlayerView
import com.smartview.player.R
import com.smartview.player.SmartViewApp
import com.smartview.player.data.db.ChannelEntity
import com.smartview.player.databinding.ActivityMultiviewBinding
import com.smartview.player.player.MultiViewManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Multi-View supporting 2, 3, or 4 simultaneous Live TV channels with
 * D-pad focus switching audio exclusively to the focused tile.
 */
class MultiViewActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMultiviewBinding
    private val app by lazy { SmartViewApp.instance }
    private lateinit var manager: MultiViewManager

    private var playlistId: Long = 0L
    private var activeCount: Int = 4
    private var channels: List<ChannelEntity> = emptyList()

    private lateinit var tiles: List<FrameLayout>
    private lateinit var playerViews: List<PlayerView>
    private lateinit var labels: List<TextView>

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMultiviewBinding.inflate(layoutInflater)
        setContentView(binding.root)

        playlistId = intent.getLongExtra(EXTRA_PLAYLIST_ID, 0L)
        tiles = listOf(binding.tile0, binding.tile1, binding.tile2, binding.tile3)
        playerViews = listOf(binding.playerView0, binding.playerView1, binding.playerView2, binding.playerView3)
        labels = listOf(binding.label0, binding.label1, binding.label2, binding.label3)

        manager = MultiViewManager(this, app.settings) { slot, message, shouldRefresh ->
            runOnUiThread {
                val ch = manager.channels[slot]
                if (shouldRefresh && ch != null) {
                    labels[slot].text = "${ch.name} — refreshing session…"
                    loadChannelIntoSlot(slot, ch, forceRefresh = true)
                } else {
                    labels[slot].text = "${ch?.name ?: "Slot ${slot + 1}"} — $message"
                }
            }
        }

        val hwMax = manager.estimatedMaxHardwareDecoders()
        activeCount = app.settings.multiViewDefaultCount.coerceIn(2, hwMax)
        if (activeCount < app.settings.multiViewDefaultCount) {
            Toast.makeText(this, getString(R.string.multiview_limit_reached), Toast.LENGTH_SHORT).show()
        }

        setupUi()
        applyLayout(activeCount)
        loadChannels()
    }

    private fun setupUi() {
        binding.btnLayout2.setOnClickListener { applyLayout(2) }
        binding.btnLayout3.setOnClickListener { applyLayout(3) }
        binding.btnLayout4.setOnClickListener { applyLayout(4) }
        binding.btnCloseMultiView.setOnClickListener { finish() }

        tiles.forEachIndexed { idx, tile ->
            tile.setOnFocusChangeListener { _, hasFocus ->
                if (hasFocus) {
                    manager.updateAudioFocus(idx)
                    updateLabels()
                }
            }
            tile.setOnClickListener { showChannelPicker(idx) }
            tile.setOnLongClickListener {
                val ch = manager.channels[idx]
                if (ch != null) {
                    PlayerActivity.startLive(this, playlistId, ch.remoteId, null)
                } else {
                    showChannelPicker(idx)
                }
                true
            }
        }
    }

    private fun applyLayout(count: Int) {
        activeCount = count.coerceIn(2, 4)
        app.settings.multiViewDefaultCount = activeCount
        manager.releaseInactiveSlots(activeCount)

        binding.bottomRow.visibility = if (activeCount >= 3) View.VISIBLE else View.GONE
        tiles[2].visibility = if (activeCount >= 3) View.VISIBLE else View.GONE
        tiles[3].visibility = if (activeCount >= 4) View.VISIBLE else View.GONE

        binding.btnLayout2.isSelected = activeCount == 2
        binding.btnLayout3.isSelected = activeCount == 3
        binding.btnLayout4.isSelected = activeCount == 4
        updateLabels()
    }

    private fun loadChannels() {
        lifecycleScope.launch {
            channels = withContext(Dispatchers.IO) {
                app.repository.getChannels(playlistId, null, limit = 500, offset = 0)
            }
            if (channels.isEmpty()) {
                Toast.makeText(this@MultiViewActivity, R.string.empty_no_channels, Toast.LENGTH_SHORT).show()
                return@launch
            }
            // Populate initial visible slots with first channels
            for (i in 0 until activeCount.coerceAtMost(channels.size)) {
                loadChannelIntoSlot(i, channels[i], forceRefresh = false)
            }
            tiles[0].requestFocus()
        }
    }

    private fun showChannelPicker(slot: Int) {
        if (channels.isEmpty()) return
        val names = channels.map { "${it.number}. ${it.name}" }.toTypedArray()
        AlertDialog.Builder(this, R.style.SmartView_Dialog)
            .setTitle("Slot ${slot + 1} — Select Channel")
            .setItems(names) { _, which ->
                loadChannelIntoSlot(slot, channels[which], forceRefresh = false)
            }
            .setNeutralButton("Fullscreen") { _, _ ->
                val ch = manager.channels[slot] ?: return@setNeutralButton
                PlayerActivity.startLive(this, playlistId, ch.remoteId, null)
            }
            .show()
    }

    private fun loadChannelIntoSlot(slot: Int, channel: ChannelEntity, forceRefresh: Boolean) {
        labels[slot].text = "Loading ${channel.name}…"
        lifecycleScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching { app.repository.resolveLiveStream(playlistId, channel.remoteId, forceRefresh) }
            }
            res.onSuccess { stream ->
                manager.playInSlot(slot, channel, stream)
                playerViews[slot].player = manager.getOrCreatePlayer(slot, stream.headers)
                updateLabels()
            }.onFailure { err ->
                labels[slot].text = "${channel.name} — ${err.message ?: "Error"}"
            }
        }
    }

    private fun updateLabels() {
        for (i in 0 until activeCount) {
            val ch = manager.channels[i]
            val audioMark = if (i == manager.activeAudioSlot) "🔊 " else "🔇 "
            labels[i].text = if (ch != null) "$audioMark${ch.number}. ${ch.name}" else "Slot ${i + 1} — Press OK to pick"
        }
    }

    override fun onPause() {
        super.onPause()
        manager.pauseAll()
    }

    override fun onResume() {
        super.onResume()
        manager.resumeAll()
    }

    override fun onDestroy() {
        super.onDestroy()
        manager.releaseAll()
    }

    companion object {
        private const val EXTRA_PLAYLIST_ID = "playlist_id"

        fun start(context: Context, playlistId: Long) {
            context.startActivity(Intent(context, MultiViewActivity::class.java).apply {
                putExtra(EXTRA_PLAYLIST_ID, playlistId)
            })
        }
    }
}
