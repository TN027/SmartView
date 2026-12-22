package com.smartview.player.ui

import android.app.AlertDialog
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.widget.EditText
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.smartview.player.BuildConfig
import com.smartview.player.R
import com.smartview.player.SmartViewApp
import com.smartview.player.data.db.CategoryEntity
import com.smartview.player.data.db.ChannelEntity
import com.smartview.player.data.db.ContentType
import com.smartview.player.data.db.PlaylistEntity
import com.smartview.player.data.repository.PlaylistRepository
import com.smartview.player.data.security.BufferPreset
import com.smartview.player.data.security.ParentalManager
import com.smartview.player.data.security.PreferredPlayer
import com.smartview.player.databinding.ActivityMainBinding
import com.smartview.player.ui.adapters.CategoryAdapter
import com.smartview.player.ui.adapters.ChannelAdapter
import com.smartview.player.ui.adapters.EpgAdapter
import com.smartview.player.ui.adapters.EpgRowModel
import com.smartview.player.ui.adapters.PlaylistAdapter
import com.smartview.player.ui.adapters.PosterAdapter
import com.smartview.player.ui.adapters.SettingRow
import com.smartview.player.ui.adapters.SettingsAdapter
import com.smartview.player.ui.dialogs.PinDialog
import com.smartview.player.ui.dialogs.PlaylistEditorDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : AppCompatActivity() {

    private enum class Section { LIVE, EPG, MOVIES, SERIES, SEARCH, FAVORITES, PLAYLISTS, SETTINGS }

    private lateinit var binding: ActivityMainBinding
    private val app by lazy { SmartViewApp.instance }

    private var activePlaylist: PlaylistEntity? = null
    private var currentSection: Section = Section.LIVE
    private var selectedCategoryId: String = PlaylistRepository.ALL_CAT
    private var searchScope: String = ContentType.MOVIE // MOVIE | SERIES | LIVE
    private var favoriteScope: String = ContentType.LIVE

    private var currentOffset = 0
    private var isLoadingPage = false
    private var hasMorePages = true
    private var searchJob: Job? = null
    private var playlistsJob: Job? = null

    private lateinit var categoryAdapter: CategoryAdapter
    private lateinit var channelAdapter: ChannelAdapter
    private lateinit var movieAdapter: PosterAdapter
    private lateinit var seriesAdapter: PosterAdapter
    private lateinit var epgAdapter: EpgAdapter
    private lateinit var playlistAdapter: PlaylistAdapter
    private lateinit var settingsAdapter: SettingsAdapter

    private val clockHandler = Handler(Looper.getMainLooper())
    private val clockFmt = SimpleDateFormat("EEE, HH:mm", Locale.getDefault())
    private val clockTick = object : Runnable {
        override fun run() {
            binding.txtClock.text = clockFmt.format(Date())
            clockHandler.postDelayed(this, 15_000L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        initAdapters()
        setupNavRail()
        setupSearchAndTabs()
        setupPaginationScroll()
        observePlaylists()
        clockHandler.post(clockTick)
    }

    private fun initAdapters() {
        categoryAdapter = CategoryAdapter { cat ->
            if (ParentalManager.isLockedContent(app.settings, cat.isAdult)) {
                PinDialog.showVerifyPin(this, app.settings) {
                    ParentalManager.unlockTemporarily()
                    selectCategory(cat.remoteId)
                }
            } else {
                selectCategory(cat.remoteId)
            }
        }

        channelAdapter = ChannelAdapter(
            onClick = { ch ->
                val pl = activePlaylist ?: return@ChannelAdapter
                if (ParentalManager.isLockedContent(app.settings, ch.isAdult)) {
                    PinDialog.showVerifyPin(this, app.settings) {
                        ParentalManager.unlockTemporarily()
                        PlayerActivity.startLive(this, pl.id, ch.remoteId, selectedCategoryId)
                    }
                } else {
                    PlayerActivity.startLive(this, pl.id, ch.remoteId, selectedCategoryId)
                }
            },
            onLongClick = { ch ->
                lifecycleScope.launch {
                    val fav = withContext(Dispatchers.IO) { app.repository.toggleChannelFavorite(ch) }
                    Toast.makeText(
                        this@MainActivity,
                        if (fav) "${ch.name} added to Favorites" else "${ch.name} removed from Favorites",
                        Toast.LENGTH_SHORT
                    ).show()
                    if (currentSection == Section.LIVE || currentSection == Section.FAVORITES) {
                        reloadContent()
                    }
                }
            }
        )

        movieAdapter = PosterAdapter(
            onClick = { item ->
                val pl = activePlaylist ?: return@PosterAdapter
                MediaDetailActivity.start(this, pl.id, ContentType.MOVIE, item.remoteId)
            },
            onLongClick = { item ->
                lifecycleScope.launch {
                    val fav = withContext(Dispatchers.IO) { app.repository.toggleMediaFavorite(item) }
                    Toast.makeText(
                        this@MainActivity,
                        if (fav) "${item.title} added to Favorites" else "${item.title} removed",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            }
        )

        seriesAdapter = PosterAdapter(
            onClick = { item ->
                val pl = activePlaylist ?: return@PosterAdapter
                MediaDetailActivity.start(this, pl.id, ContentType.SERIES, item.remoteId)
            },
            onLongClick = { item ->
                lifecycleScope.launch {
                    val fav = withContext(Dispatchers.IO) { app.repository.toggleMediaFavorite(item) }
                    Toast.makeText(
                        this@MainActivity,
                        if (fav) "${item.title} added to Favorites" else "${item.title} removed",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            }
        )

        epgAdapter = EpgAdapter { row ->
            val pl = activePlaylist ?: return@EpgAdapter
            val now = System.currentTimeMillis()
            if (row.program.endTimeMs < now && (row.program.hasArchive || row.channel.tvArchiveDays > 0)) {
                PlayerActivity.startCatchup(this, pl.id, row.channel.remoteId, row.program)
            } else {
                PlayerActivity.startLive(this, pl.id, row.channel.remoteId, null)
            }
        }

        playlistAdapter = PlaylistAdapter { pl -> showPlaylistActions(pl) }
        settingsAdapter = SettingsAdapter { row -> handleSettingClick(row.id) }

        binding.rvCategories.layoutManager = LinearLayoutManager(this)
        binding.rvCategories.adapter = categoryAdapter
    }

    private fun setupNavRail() {
        binding.navLiveTv.setOnClickListener { switchSection(Section.LIVE) }
        binding.navEpg.setOnClickListener { switchSection(Section.EPG) }
        binding.navMovies.setOnClickListener { switchSection(Section.MOVIES) }
        binding.navSeries.setOnClickListener { switchSection(Section.SERIES) }
        binding.navMultiView.setOnClickListener {
            val pl = activePlaylist
            if (pl == null) {
                Toast.makeText(this, R.string.empty_no_playlist, Toast.LENGTH_SHORT).show()
            } else {
                MultiViewActivity.start(this, pl.id)
            }
        }
        binding.navSearch.setOnClickListener { switchSection(Section.SEARCH) }
        binding.navFavorites.setOnClickListener { switchSection(Section.FAVORITES) }
        binding.navPlaylists.setOnClickListener { switchSection(Section.PLAYLISTS) }
        binding.navSettings.setOnClickListener { switchSection(Section.SETTINGS) }

        binding.btnHeaderAction.setOnClickListener { openPlaylistEditor(null) }
        binding.btnEmptyAction.setOnClickListener { openPlaylistEditor(null) }
    }

    private fun setupSearchAndTabs() {
        binding.tabMovies.setOnClickListener {
            if (currentSection == Section.SEARCH) {
                searchScope = ContentType.MOVIE
                updateTabStates()
                runSearch(binding.edtSearch.text?.toString().orEmpty())
            } else {
                favoriteScope = ContentType.MOVIE
                updateTabStates()
                loadFavorites()
            }
        }
        binding.tabSeries.setOnClickListener {
            if (currentSection == Section.SEARCH) {
                searchScope = ContentType.SERIES
                updateTabStates()
                runSearch(binding.edtSearch.text?.toString().orEmpty())
            } else {
                favoriteScope = ContentType.SERIES
                updateTabStates()
                loadFavorites()
            }
        }
        binding.tabLive.setOnClickListener {
            if (currentSection == Section.SEARCH) {
                searchScope = ContentType.LIVE
                updateTabStates()
                runSearch(binding.edtSearch.text?.toString().orEmpty())
            } else {
                favoriteScope = ContentType.LIVE
                updateTabStates()
                loadFavorites()
            }
        }

        binding.edtSearch.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                if (currentSection != Section.SEARCH) return
                searchJob?.cancel()
                val query = s?.toString().orEmpty()
                searchJob = lifecycleScope.launch {
                    delay(220L)
                    runSearch(query)
                }
            }
        })
    }

    private fun setupPaginationScroll() {
        binding.rvContent.addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
                if (dy <= 0 || isLoadingPage || !hasMorePages) return
                if (currentSection != Section.MOVIES && currentSection != Section.SERIES && currentSection != Section.LIVE) return
                val lm = recyclerView.layoutManager ?: return
                val total = lm.itemCount
                val lastVisible = when (lm) {
                    is GridLayoutManager -> lm.findLastVisibleItemPosition()
                    is LinearLayoutManager -> lm.findLastVisibleItemPosition()
                    else -> 0
                }
                if (total > 0 && lastVisible >= total - 16) {
                    loadNextPage()
                }
            }
        })
    }

    private fun observePlaylists() {
        lifecycleScope.launch {
            app.repository.observeActivePlaylist().collectLatest { pl ->
                activePlaylist = pl
                binding.txtActivePlaylist.text = pl?.let { "${it.name} (${it.type})" } ?: "No playlist"
                if (pl == null && currentSection != Section.SETTINGS && currentSection != Section.PLAYLISTS) {
                    switchSection(Section.LIVE)
                } else {
                    reloadContent()
                }
            }
        }
    }

    private fun switchSection(section: Section) {
        currentSection = section
        selectedCategoryId = PlaylistRepository.ALL_CAT

        binding.navLiveTv.isSelected = section == Section.LIVE
        binding.navEpg.isSelected = section == Section.EPG
        binding.navMovies.isSelected = section == Section.MOVIES
        binding.navSeries.isSelected = section == Section.SERIES
        binding.navSearch.isSelected = section == Section.SEARCH
        binding.navFavorites.isSelected = section == Section.FAVORITES
        binding.navPlaylists.isSelected = section == Section.PLAYLISTS
        binding.navSettings.isSelected = section == Section.SETTINGS

        binding.txtSectionTitle.text = when (section) {
            Section.LIVE -> getString(R.string.nav_live_tv)
            Section.EPG -> getString(R.string.nav_epg)
            Section.MOVIES -> getString(R.string.nav_movies)
            Section.SERIES -> getString(R.string.nav_series)
            Section.SEARCH -> getString(R.string.nav_search)
            Section.FAVORITES -> getString(R.string.nav_favorites)
            Section.PLAYLISTS -> getString(R.string.nav_playlists)
            Section.SETTINGS -> getString(R.string.settings_title)
        }

        binding.btnHeaderAction.visibility = if (section == Section.PLAYLISTS) View.VISIBLE else View.GONE
        binding.searchBarContainer.visibility = if (section == Section.SEARCH || section == Section.FAVORITES) View.VISIBLE else View.GONE
        binding.edtSearch.visibility = if (section == Section.SEARCH) View.VISIBLE else View.GONE
        binding.rvCategories.visibility = if (section == Section.LIVE || section == Section.MOVIES || section == Section.SERIES || section == Section.EPG) {
            View.VISIBLE
        } else {
            View.GONE
        }

        updateTabStates()
        reloadContent()
    }

    private fun updateTabStates() {
        val active = if (currentSection == Section.SEARCH) searchScope else favoriteScope
        binding.tabMovies.isSelected = active == ContentType.MOVIE
        binding.tabSeries.isSelected = active == ContentType.SERIES
        binding.tabLive.isSelected = active == ContentType.LIVE
    }

    private fun selectCategory(remoteId: String) {
        selectedCategoryId = remoteId
        categoryAdapter.setSelected(remoteId)
        currentOffset = 0
        hasMorePages = true
        when (currentSection) {
            Section.LIVE -> loadChannels(append = false)
            Section.EPG -> loadEpg()
            Section.MOVIES -> loadMedia(ContentType.MOVIE, append = false)
            Section.SERIES -> loadMedia(ContentType.SERIES, append = false)
            else -> Unit
        }
    }

    private fun reloadContent() {
        currentOffset = 0
        hasMorePages = true
        binding.emptyState.visibility = View.GONE
        binding.btnEmptyAction.visibility = View.GONE

        when (currentSection) {
            Section.PLAYLISTS -> loadPlaylists()
            Section.SETTINGS -> loadSettings()
            Section.SEARCH -> {
                showEmpty(getString(R.string.empty_search_prompt))
                runSearch(binding.edtSearch.text?.toString().orEmpty())
            }
            Section.FAVORITES -> loadFavorites()
            else -> {
                val pl = activePlaylist
                if (pl == null) {
                    binding.rvContent.adapter = null
                    showEmpty(getString(R.string.empty_no_playlist), showAddButton = true)
                    return
                }
                when (currentSection) {
                    Section.LIVE -> loadCategoriesAndItems(pl.id, ContentType.LIVE)
                    Section.EPG -> loadCategoriesAndItems(pl.id, ContentType.LIVE)
                    Section.MOVIES -> loadCategoriesAndItems(pl.id, ContentType.MOVIE)
                    Section.SERIES -> loadCategoriesAndItems(pl.id, ContentType.SERIES)
                    else -> Unit
                }
            }
        }
    }

    private fun loadCategoriesAndItems(playlistId: Long, contentType: String) {
        binding.progressBar.visibility = View.VISIBLE
        lifecycleScope.launch {
            val dbCats = withContext(Dispatchers.IO) { app.repository.getCategories(playlistId, contentType) }
            val cats = buildList {
                add(CategoryEntity(playlistId = playlistId, remoteId = PlaylistRepository.ALL_CAT, name = getString(R.string.category_all), contentType = contentType))
                add(CategoryEntity(playlistId = playlistId, remoteId = PlaylistRepository.FAVORITES_CAT, name = getString(R.string.category_favorites), contentType = contentType))
                addAll(dbCats)
            }
            categoryAdapter.submit(cats, selectedCategoryId)
            when (currentSection) {
                Section.LIVE -> loadChannels(append = false)
                Section.EPG -> loadEpg()
                Section.MOVIES -> loadMedia(ContentType.MOVIE, append = false)
                Section.SERIES -> loadMedia(ContentType.SERIES, append = false)
                else -> binding.progressBar.visibility = View.GONE
            }
        }
    }

    private fun loadNextPage() {
        when (currentSection) {
            Section.LIVE -> loadChannels(append = true)
            Section.MOVIES -> loadMedia(ContentType.MOVIE, append = true)
            Section.SERIES -> loadMedia(ContentType.SERIES, append = true)
            else -> Unit
        }
    }

    private fun loadChannels(append: Boolean) {
        val pl = activePlaylist ?: return
        isLoadingPage = true
        if (!append) {
            binding.rvContent.layoutManager = LinearLayoutManager(this)
            binding.rvContent.adapter = channelAdapter
            binding.progressBar.visibility = View.VISIBLE
        }
        val pageSize = 120
        lifecycleScope.launch {
            val list = withContext(Dispatchers.IO) {
                app.repository.getChannels(pl.id, selectedCategoryId, pageSize, currentOffset)
            }
            binding.progressBar.visibility = View.GONE
            isLoadingPage = false
            hasMorePages = list.size >= pageSize
            currentOffset += list.size
            channelAdapter.submit(list, append)
            if (!append && list.isEmpty()) showEmpty(getString(R.string.empty_no_channels))
            else binding.emptyState.visibility = View.GONE

            // Populate live EPG now-playing hint for visible batch
            list.take(25).forEach { ch ->
                launch {
                    val now = withContext(Dispatchers.IO) { app.repository.getCurrentProgram(ch) }
                    if (now != null) channelAdapter.updateNowPlaying(ch.remoteId, "Now: ${now.title}")
                }
            }
        }
    }

    private fun loadMedia(contentType: String, append: Boolean) {
        val pl = activePlaylist ?: return
        val targetCat = selectedCategoryId
        isLoadingPage = true
        val adapter = if (contentType == ContentType.SERIES) seriesAdapter else movieAdapter
        if (!append) {
            binding.rvContent.layoutManager = GridLayoutManager(this, 5)
            binding.rvContent.adapter = adapter
            binding.progressBar.visibility = View.VISIBLE
        }
        val pageSize = 100
        lifecycleScope.launch {
            var list = withContext(Dispatchers.IO) {
                app.repository.getMediaItems(pl.id, contentType, targetCat, pageSize, currentOffset)
            }

            // On-demand lazy loading for Stalker 200,000+ catalogs:
            // If opening a category with few/no cached items OR scrolling past cached rows,
            // fetch the next batch from the portal automatically!
            if (list.size < pageSize && targetCat != PlaylistRepository.FAVORITES_CAT) {
                if (append || list.isEmpty()) {
                    binding.txtSyncStatus.visibility = View.VISIBLE
                    binding.txtSyncStatus.text = if (contentType == ContentType.SERIES) {
                        "Loading more Series from portal…"
                    } else {
                        "Loading more Movies from portal…"
                    }
                }
                val fetched = withContext(Dispatchers.IO) {
                    app.repository.fetchMoreRemoteMedia(
                        playlistId = pl.id,
                        contentType = contentType,
                        categoryId = targetCat,
                        maxPages = if (!append && list.isEmpty()) 18 else 10
                    )
                }
                if (fetched > 0) {
                    list = withContext(Dispatchers.IO) {
                        app.repository.getMediaItems(pl.id, contentType, targetCat, pageSize, currentOffset)
                    }
                    hasMorePages = true
                } else {
                    hasMorePages = list.size >= pageSize
                }
                if (!isLoadingPage || fetched == 0 || list.isNotEmpty()) {
                    binding.txtSyncStatus.visibility = View.GONE
                }
            } else {
                hasMorePages = true
            }

            // Guard against rapid tab switches while coroutine was in flight
            val stillSame = (currentSection == Section.MOVIES && contentType == ContentType.MOVIE) ||
                (currentSection == Section.SERIES && contentType == ContentType.SERIES)
            if (!stillSame || selectedCategoryId != targetCat) {
                isLoadingPage = false
                binding.progressBar.visibility = View.GONE
                binding.txtSyncStatus.visibility = View.GONE
                return@launch
            }

            binding.progressBar.visibility = View.GONE
            binding.txtSyncStatus.visibility = View.GONE
            isLoadingPage = false
            currentOffset += list.size
            adapter.submit(list, append)
            if (!append && list.isEmpty()) {
                showEmpty(getString(if (contentType == ContentType.SERIES) R.string.empty_no_series else R.string.empty_no_movies))
            } else {
                binding.emptyState.visibility = View.GONE
            }
        }
    }

    private fun loadEpg() {
        val pl = activePlaylist ?: return
        binding.rvContent.layoutManager = LinearLayoutManager(this)
        binding.rvContent.adapter = epgAdapter
        binding.progressBar.visibility = View.VISIBLE
        val now = System.currentTimeMillis()
        val windowStart = now - 24L * 3600_000L
        val windowEnd = now + 24L * 3600_000L

        lifecycleScope.launch {
            val rows = withContext(Dispatchers.IO) {
                val channels = app.repository.getChannels(pl.id, selectedCategoryId, 30, 0)
                val out = mutableListOf<EpgRowModel>()
                channels.forEach { ch ->
                    val progs = app.repository.getEpgWindow(ch, windowStart, windowEnd)
                    progs.take(6).forEach { p -> out.add(EpgRowModel(ch, p)) }
                }
                out
            }
            binding.progressBar.visibility = View.GONE
            epgAdapter.submit(rows)
            if (rows.isEmpty()) showEmpty(getString(R.string.empty_no_epg))
            else binding.emptyState.visibility = View.GONE
        }
    }

    private fun runSearch(query: String) {
        val pl = activePlaylist
        if (pl == null) {
            showEmpty(getString(R.string.empty_no_playlist), showAddButton = true)
            return
        }
        val trimmed = query.trim()
        if (trimmed.length < 2) {
            binding.rvContent.adapter = null
            showEmpty(getString(R.string.empty_search_prompt))
            return
        }
        binding.progressBar.visibility = View.VISIBLE
        lifecycleScope.launch {
            when (searchScope) {
                ContentType.LIVE -> {
                    val res = withContext(Dispatchers.IO) { app.repository.searchChannels(pl.id, trimmed, 150) }
                    binding.progressBar.visibility = View.GONE
                    binding.rvContent.layoutManager = LinearLayoutManager(this@MainActivity)
                    binding.rvContent.adapter = channelAdapter
                    channelAdapter.submit(res, false)
                    if (res.isEmpty()) showEmpty(getString(R.string.empty_search_results)) else binding.emptyState.visibility = View.GONE
                }
                ContentType.SERIES -> {
                    val res = withContext(Dispatchers.IO) { app.repository.searchMedia(pl.id, ContentType.SERIES, trimmed, 150) }
                    binding.progressBar.visibility = View.GONE
                    binding.rvContent.layoutManager = GridLayoutManager(this@MainActivity, 5)
                    binding.rvContent.adapter = seriesAdapter
                    seriesAdapter.submit(res, false)
                    if (res.isEmpty()) showEmpty(getString(R.string.empty_search_results)) else binding.emptyState.visibility = View.GONE
                }
                else -> {
                    val res = withContext(Dispatchers.IO) { app.repository.searchMedia(pl.id, ContentType.MOVIE, trimmed, 150) }
                    binding.progressBar.visibility = View.GONE
                    binding.rvContent.layoutManager = GridLayoutManager(this@MainActivity, 5)
                    binding.rvContent.adapter = movieAdapter
                    movieAdapter.submit(res, false)
                    if (res.isEmpty()) showEmpty(getString(R.string.empty_search_results)) else binding.emptyState.visibility = View.GONE
                }
            }
        }
    }

    private fun loadFavorites() {
        val pl = activePlaylist
        if (pl == null) {
            showEmpty(getString(R.string.empty_no_playlist), showAddButton = true)
            return
        }
        binding.progressBar.visibility = View.VISIBLE
        lifecycleScope.launch {
            when (favoriteScope) {
                ContentType.MOVIE -> {
                    val list = withContext(Dispatchers.IO) { app.repository.getMediaItems(pl.id, ContentType.MOVIE, PlaylistRepository.FAVORITES_CAT, 200, 0) }
                    binding.progressBar.visibility = View.GONE
                    binding.rvContent.layoutManager = GridLayoutManager(this@MainActivity, 5)
                    binding.rvContent.adapter = movieAdapter
                    movieAdapter.submit(list, false)
                    if (list.isEmpty()) showEmpty(getString(R.string.empty_no_favorites)) else binding.emptyState.visibility = View.GONE
                }
                ContentType.SERIES -> {
                    val list = withContext(Dispatchers.IO) { app.repository.getMediaItems(pl.id, ContentType.SERIES, PlaylistRepository.FAVORITES_CAT, 200, 0) }
                    binding.progressBar.visibility = View.GONE
                    binding.rvContent.layoutManager = GridLayoutManager(this@MainActivity, 5)
                    binding.rvContent.adapter = seriesAdapter
                    seriesAdapter.submit(list, false)
                    if (list.isEmpty()) showEmpty(getString(R.string.empty_no_favorites)) else binding.emptyState.visibility = View.GONE
                }
                else -> {
                    val list = withContext(Dispatchers.IO) { app.repository.getChannels(pl.id, PlaylistRepository.FAVORITES_CAT, 200, 0) }
                    binding.progressBar.visibility = View.GONE
                    binding.rvContent.layoutManager = LinearLayoutManager(this@MainActivity)
                    binding.rvContent.adapter = channelAdapter
                    channelAdapter.submit(list, false)
                    if (list.isEmpty()) showEmpty(getString(R.string.empty_no_favorites)) else binding.emptyState.visibility = View.GONE
                }
            }
        }
    }

    private fun loadPlaylists() {
        binding.rvContent.layoutManager = LinearLayoutManager(this)
        binding.rvContent.adapter = playlistAdapter
        playlistsJob?.cancel()
        playlistsJob = lifecycleScope.launch {
            app.repository.observePlaylists().collectLatest { list ->
                if (currentSection != Section.PLAYLISTS) return@collectLatest
                playlistAdapter.submit(list)
                if (list.isEmpty()) showEmpty(getString(R.string.empty_no_playlist), showAddButton = true)
                else binding.emptyState.visibility = View.GONE
            }
        }
    }

    private fun openPlaylistEditor(existing: PlaylistEntity?) {
        PlaylistEditorDialog.show(this, lifecycleScope, app.repository, existing) { savedId ->
            syncPlaylistNow(savedId)
        }
    }

    private fun showPlaylistActions(pl: PlaylistEntity) {
        val options = arrayOf(
            getString(R.string.action_sync),
            getString(R.string.action_activate),
            getString(R.string.action_edit),
            getString(R.string.action_delete)
        )
        AlertDialog.Builder(this, R.style.SmartView_Dialog)
            .setTitle(pl.name)
            .setItems(options) { _, which ->
                when (which) {
                    0 -> syncPlaylistNow(pl.id)
                    1 -> lifecycleScope.launch { withContext(Dispatchers.IO) { app.repository.setActivePlaylist(pl.id) } }
                    2 -> openPlaylistEditor(pl)
                    3 -> lifecycleScope.launch { withContext(Dispatchers.IO) { app.repository.deletePlaylist(pl) } }
                }
            }
            .show()
    }

    private fun syncPlaylistNow(playlistId: Long) {
        binding.txtSyncStatus.visibility = View.VISIBLE
        binding.txtSyncStatus.text = "Starting playlist sync…"
        lifecycleScope.launch {
            app.repository.syncPlaylist(playlistId).collect { prog ->
                if (prog.error != null) {
                    binding.txtSyncStatus.text = "Sync failed: ${prog.error}"
                } else {
                    binding.txtSyncStatus.text = prog.stage
                }
                if (prog.done) {
                    reloadContent()
                    delay(4000L)
                    binding.txtSyncStatus.visibility = View.GONE
                }
            }
        }
    }

    private fun loadSettings() {
        binding.rvContent.layoutManager = LinearLayoutManager(this)
        binding.rvContent.adapter = settingsAdapter
        val s = app.settings
        lifecycleScope.launch {
            val stats = activePlaylist?.let {
                withContext(Dispatchers.IO) { app.repository.getCatalogStats(it.id) }
            }
            val rows = listOf(
                SettingRow("buffer", getString(R.string.settings_buffer_mode), "Controls zapping speed vs. network stability", s.bufferPreset.label),
                SettingRow("player", getString(R.string.settings_default_player), "Internal Media3 ExoPlayer, VLC, or MX Player", s.preferredPlayer.label),
                SettingRow("auto_next", getString(R.string.settings_auto_next_ep), "Automatically play the next episode when finished", if (s.autoNextEpisode) "ON" else "OFF"),
                SettingRow("multiview", getString(R.string.settings_multiview_default), "Default simultaneous streams in Multi-View (2–4)", "${s.multiViewDefaultCount} Screens"),
                SettingRow("parental_toggle", getString(R.string.settings_parental_enabled), "Lock adult categories behind a 4-digit PIN", if (s.parentalEnabled) "ENABLED" else "DISABLED"),
                SettingRow("parental_pin", getString(R.string.settings_parental_pin), "Create or update your parental control PIN", if (s.hasParentalPin()) "Configured" else "Not set"),
                SettingRow("epg_offset", getString(R.string.settings_epg_offset), "Adjust guide times to match your local timezone", "${s.epgOffsetHours} h"),
                SettingRow("user_agent", getString(R.string.settings_user_agent), "Default HTTP User-Agent header for streams", s.customUserAgent),
                SettingRow(
                    "about",
                    getString(R.string.settings_about),
                    stats?.let { "Catalog: ${it.first} Live · ${it.second} Movies · ${it.third} Series" } ?: "Independent Native Android TV IPTV Player",
                    "v${BuildConfig.VERSION_NAME}"
                )
            )
            settingsAdapter.submit(rows)
        }
    }

    private fun handleSettingClick(id: String) {
        val s = app.settings
        when (id) {
            "buffer" -> {
                val items = BufferPreset.entries.map { it.label }.toTypedArray()
                AlertDialog.Builder(this, R.style.SmartView_Dialog)
                    .setTitle(R.string.settings_buffer_mode)
                    .setItems(items) { _, w -> s.bufferPreset = BufferPreset.entries[w]; loadSettings() }
                    .show()
            }
            "player" -> {
                val items = PreferredPlayer.entries.map { it.label }.toTypedArray()
                AlertDialog.Builder(this, R.style.SmartView_Dialog)
                    .setTitle(R.string.settings_default_player)
                    .setItems(items) { _, w -> s.preferredPlayer = PreferredPlayer.entries[w]; loadSettings() }
                    .show()
            }
            "auto_next" -> { s.autoNextEpisode = !s.autoNextEpisode; loadSettings() }
            "multiview" -> {
                val choices = arrayOf("2 Screens", "3 Screens", "4 Screens")
                AlertDialog.Builder(this, R.style.SmartView_Dialog)
                    .setTitle(R.string.settings_multiview_default)
                    .setItems(choices) { _, w -> s.multiViewDefaultCount = w + 2; loadSettings() }
                    .show()
            }
            "parental_toggle" -> {
                if (!s.hasParentalPin()) {
                    PinDialog.showSetPin(this, s) { loadSettings() }
                } else if (s.parentalEnabled) {
                    PinDialog.showVerifyPin(this, s) {
                        s.parentalEnabled = false
                        ParentalManager.unlockTemporarily()
                        loadSettings()
                    }
                } else {
                    s.parentalEnabled = true
                    ParentalManager.lockNow()
                    loadSettings()
                }
            }
            "parental_pin" -> {
                if (s.hasParentalPin()) {
                    PinDialog.showVerifyPin(this, s) { PinDialog.showSetPin(this, s) { loadSettings() } }
                } else {
                    PinDialog.showSetPin(this, s) { loadSettings() }
                }
            }
            "epg_offset" -> {
                val hours = (-12..12).toList()
                AlertDialog.Builder(this, R.style.SmartView_Dialog)
                    .setTitle(R.string.settings_epg_offset)
                    .setItems(hours.map { "$it h" }.toTypedArray()) { _, w -> s.epgOffsetHours = hours[w]; loadSettings() }
                    .show()
            }
            "user_agent" -> {
                val input = EditText(this).apply { setText(s.customUserAgent); setTextColor(getColor(R.color.sv_text_primary)) }
                AlertDialog.Builder(this, R.style.SmartView_Dialog)
                    .setTitle(R.string.settings_user_agent)
                    .setView(input)
                    .setPositiveButton(R.string.action_save) { _, _ ->
                        s.customUserAgent = input.text.toString()
                        loadSettings()
                    }
                    .setNegativeButton(R.string.action_cancel, null)
                    .show()
            }
        }
    }

    private fun showEmpty(message: String, showAddButton: Boolean = false) {
        binding.emptyState.visibility = View.VISIBLE
        binding.txtEmptyMessage.text = message
        binding.btnEmptyAction.visibility = if (showAddButton) View.VISIBLE else View.GONE
    }

    override fun onDestroy() {
        super.onDestroy()
        clockHandler.removeCallbacksAndMessages(null)
    }
}
