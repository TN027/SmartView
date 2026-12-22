package com.smartview.player.ui

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import coil.load
import com.smartview.player.R
import com.smartview.player.SmartViewApp
import com.smartview.player.data.db.CategoryEntity
import com.smartview.player.data.db.ContentType
import com.smartview.player.data.db.EpisodeEntity
import com.smartview.player.data.db.MediaItemEntity
import com.smartview.player.databinding.ActivityMediaDetailBinding
import com.smartview.player.player.ExternalPlayerLauncher
import com.smartview.player.player.ExternalPlayerType
import com.smartview.player.ui.adapters.CategoryAdapter
import com.smartview.player.ui.adapters.EpisodeAdapter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Dedicated detail view for either a MOVIE or a SERIES (strictly separated).
 */
class MediaDetailActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMediaDetailBinding
    private val app by lazy { SmartViewApp.instance }

    private var playlistId: Long = 0L
    private var contentType: String = ContentType.MOVIE
    private var remoteId: String = ""
    private var mediaItem: MediaItemEntity? = null
    private var allEpisodes: List<EpisodeEntity> = emptyList()
    private var selectedSeason: Int = 1

    private lateinit var seasonAdapter: CategoryAdapter
    private lateinit var episodeAdapter: EpisodeAdapter

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMediaDetailBinding.inflate(layoutInflater)
        setContentView(binding.root)

        playlistId = intent.getLongExtra(EXTRA_PLAYLIST_ID, 0L)
        contentType = intent.getStringExtra(EXTRA_CONTENT_TYPE) ?: ContentType.MOVIE
        remoteId = intent.getStringExtra(EXTRA_REMOTE_ID).orEmpty()

        setupLists()
        setupButtons()
        loadItem()
    }

    private fun setupLists() {
        seasonAdapter = CategoryAdapter { cat ->
            selectedSeason = cat.remoteId.toIntOrNull() ?: 1
            seasonAdapter.setSelected(cat.remoteId)
            episodeAdapter.submit(allEpisodes.filter { it.seasonNumber == selectedSeason })
        }
        episodeAdapter = EpisodeAdapter { episode ->
            val idx = allEpisodes.indexOfFirst { it.remoteId == episode.remoteId }.coerceAtLeast(0)
            PlayerActivity.startSeries(
                context = this,
                playlistId = playlistId,
                seriesRemoteId = remoteId,
                seriesTitle = mediaItem?.title.orEmpty(),
                startEpisodeIndex = idx
            )
        }

        binding.rvSeasons.layoutManager = LinearLayoutManager(this, LinearLayoutManager.HORIZONTAL, false)
        binding.rvSeasons.adapter = seasonAdapter
        binding.rvEpisodes.layoutManager = LinearLayoutManager(this)
        binding.rvEpisodes.adapter = episodeAdapter
    }

    private fun setupButtons() {
        binding.btnPlay.setOnClickListener {
            val item = mediaItem ?: return@setOnClickListener
            if (contentType == ContentType.SERIES) {
                if (allEpisodes.isNotEmpty()) {
                    PlayerActivity.startSeries(this, playlistId, remoteId, item.title, 0)
                } else {
                    Toast.makeText(this, "No episodes available for this series.", Toast.LENGTH_SHORT).show()
                }
            } else {
                PlayerActivity.startMovie(this, playlistId, item.remoteId, item.title)
            }
        }

        binding.btnVlc.setOnClickListener { launchExternal(ExternalPlayerType.VLC) }
        binding.btnMx.setOnClickListener { launchExternal(ExternalPlayerType.MX_PLAYER) }

        binding.btnFavorite.setOnClickListener {
            val item = mediaItem ?: return@setOnClickListener
            lifecycleScope.launch {
                val fav = withContext(Dispatchers.IO) { app.repository.toggleMediaFavorite(item) }
                mediaItem = item.copy(isFavorite = fav)
                binding.btnFavorite.text = if (fav) getString(R.string.action_unfavorite) else getString(R.string.action_favorite)
            }
        }
    }

    private fun loadItem() {
        binding.detailLoading.visibility = View.VISIBLE
        lifecycleScope.launch {
            val item = withContext(Dispatchers.IO) {
                app.repository.getMediaItem(playlistId, contentType, remoteId)
            }
            binding.detailLoading.visibility = View.GONE
            if (item == null) {
                Toast.makeText(this@MediaDetailActivity, "Item not found.", Toast.LENGTH_SHORT).show()
                finish()
                return@launch
            }
            mediaItem = item
            bindItem(item)

            if (contentType == ContentType.SERIES) {
                binding.episodesSection.visibility = View.VISIBLE
                binding.detailLoading.visibility = View.VISIBLE
                val eps = withContext(Dispatchers.IO) {
                    runCatching { app.repository.getSeriesEpisodes(playlistId, remoteId) }.getOrDefault(emptyList())
                }
                binding.detailLoading.visibility = View.GONE
                allEpisodes = eps
                val seasons = eps.map { it.seasonNumber }.distinct().sorted()
                if (seasons.isNotEmpty()) {
                    selectedSeason = seasons.first()
                    seasonAdapter.submit(
                        seasons.map { s ->
                            CategoryEntity(
                                playlistId = playlistId,
                                remoteId = s.toString(),
                                name = "Season $s",
                                contentType = ContentType.SERIES
                            )
                        },
                        selectedSeason.toString()
                    )
                    episodeAdapter.submit(allEpisodes.filter { it.seasonNumber == selectedSeason })
                }
            }
            binding.btnPlay.requestFocus()
        }
    }

    private fun bindItem(item: MediaItemEntity) {
        binding.txtContentBadge.text = if (contentType == ContentType.SERIES) "SERIES" else "MOVIE"
        binding.txtDetailTitle.text = item.title
        binding.txtMeta.text = listOfNotNull(
            item.year.takeIf { it.isNotBlank() },
            item.rating.takeIf { it.isNotBlank() && it != "0" }?.let { "★ $it" },
            item.genre.takeIf { it.isNotBlank() },
            item.durationSeconds.takeIf { it > 0 }?.let { "${it / 60} min" }
        ).joinToString("  ·  ")
        binding.txtPlot.text = item.plot.ifBlank { "No description available." }
        binding.txtCast.text = listOfNotNull(
            item.director.takeIf { it.isNotBlank() }?.let { "Director: $it" },
            item.cast.takeIf { it.isNotBlank() }?.let { "Cast: $it" }
        ).joinToString("\n")
        binding.btnFavorite.text = if (item.isFavorite) getString(R.string.action_unfavorite) else getString(R.string.action_favorite)
        if (item.posterUrl.isNotBlank()) {
            binding.imgPoster.load(item.posterUrl) { placeholder(R.drawable.ic_placeholder_poster) }
        }
        val bg = item.backdropUrl.ifBlank { item.posterUrl }
        if (bg.isNotBlank()) {
            binding.imgBackdrop.load(bg)
        }
    }

    private fun launchExternal(type: ExternalPlayerType) {
        val item = mediaItem ?: return
        if (!ExternalPlayerLauncher.isInstalled(this, type)) {
            Toast.makeText(this, getString(R.string.player_external_not_installed, type.displayName), Toast.LENGTH_SHORT).show()
            return
        }
        lifecycleScope.launch {
            val resolved = withContext(Dispatchers.IO) {
                runCatching {
                    if (contentType == ContentType.SERIES && allEpisodes.isNotEmpty()) {
                        app.repository.resolveEpisodeStream(playlistId, allEpisodes.first())
                    } else {
                        app.repository.resolveMovieStream(playlistId, item.remoteId)
                    }
                }
            }
            resolved.onSuccess { stream ->
                ExternalPlayerLauncher.launch(this@MediaDetailActivity, type, stream.url, stream.title, stream.headers)
            }.onFailure { err ->
                Toast.makeText(this@MediaDetailActivity, err.message ?: "Unable to resolve stream", Toast.LENGTH_SHORT).show()
            }
        }
    }

    companion object {
        private const val EXTRA_PLAYLIST_ID = "playlist_id"
        private const val EXTRA_CONTENT_TYPE = "content_type"
        private const val EXTRA_REMOTE_ID = "remote_id"

        fun start(context: Context, playlistId: Long, contentType: String, remoteId: String) {
            context.startActivity(
                Intent(context, MediaDetailActivity::class.java).apply {
                    putExtra(EXTRA_PLAYLIST_ID, playlistId)
                    putExtra(EXTRA_CONTENT_TYPE, contentType)
                    putExtra(EXTRA_REMOTE_ID, remoteId)
                }
            )
        }
    }
}
