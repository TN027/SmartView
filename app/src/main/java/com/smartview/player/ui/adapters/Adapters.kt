package com.smartview.player.ui.adapters

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.recyclerview.widget.RecyclerView
import coil.load
import com.smartview.player.R
import com.smartview.player.data.db.CategoryEntity
import com.smartview.player.data.db.ChannelEntity
import com.smartview.player.data.db.EpgProgramEntity
import com.smartview.player.data.db.EpisodeEntity
import com.smartview.player.data.db.MediaItemEntity
import com.smartview.player.data.db.PlaylistEntity
import com.smartview.player.databinding.ItemCategoryBinding
import com.smartview.player.databinding.ItemChannelBinding
import com.smartview.player.databinding.ItemEpgRowBinding
import com.smartview.player.databinding.ItemEpisodeBinding
import com.smartview.player.databinding.ItemPlaylistBinding
import com.smartview.player.databinding.ItemPosterBinding
import com.smartview.player.databinding.ItemSettingBinding
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private fun View.applyTvFocusScale(scale: Float = 1.03f) {
    setOnFocusChangeListener { v, hasFocus ->
        v.animate()
            .scaleX(if (hasFocus) scale else 1f)
            .scaleY(if (hasFocus) scale else 1f)
            .setDuration(110)
            .start()
    }
}

class CategoryAdapter(
    private val onClick: (CategoryEntity) -> Unit
) : RecyclerView.Adapter<CategoryAdapter.VH>() {

    private val items = mutableListOf<CategoryEntity>()
    private var selectedId: String = ""

    fun submit(list: List<CategoryEntity>, selectedRemoteId: String) {
        items.clear()
        items.addAll(list)
        selectedId = selectedRemoteId
        notifyDataSetChanged()
    }

    fun setSelected(remoteId: String) {
        selectedId = remoteId
        notifyDataSetChanged()
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        return VH(ItemCategoryBinding.inflate(LayoutInflater.from(parent.context), parent, false))
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = items[position]
        holder.binding.txtCategoryName.text = item.name
        holder.binding.root.isSelected = item.remoteId == selectedId
        holder.binding.root.setOnClickListener { onClick(item) }
    }

    class VH(val binding: ItemCategoryBinding) : RecyclerView.ViewHolder(binding.root)
}

class ChannelAdapter(
    private val onClick: (ChannelEntity) -> Unit,
    private val onLongClick: (ChannelEntity) -> Unit
) : RecyclerView.Adapter<ChannelAdapter.VH>() {

    private val items = mutableListOf<ChannelEntity>()
    private val nowTitles = HashMap<String, String>()

    fun submit(list: List<ChannelEntity>, append: Boolean = false) {
        if (!append) {
            items.clear()
            items.addAll(list)
            notifyDataSetChanged()
        } else {
            val start = items.size
            items.addAll(list)
            notifyItemRangeInserted(start, list.size)
        }
    }

    fun updateNowPlaying(channelRemoteId: String, title: String) {
        nowTitles[channelRemoteId] = title
        val idx = items.indexOfFirst { it.remoteId == channelRemoteId }
        if (idx >= 0) notifyItemChanged(idx)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val b = ItemChannelBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        b.root.applyTvFocusScale(1.015f)
        return VH(b)
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = items[position]
        with(holder.binding) {
            txtChannelNumber.text = item.number.toString()
            txtChannelName.text = item.name
            val now = nowTitles[item.remoteId]
            txtNowPlaying.text = now ?: if (item.tvArchiveDays > 0) "Catch-up: ${item.tvArchiveDays}d" else ""
            badgeCatchup.visibility = if (item.tvArchiveDays > 0) View.VISIBLE else View.GONE
            imgFavorite.visibility = if (item.isFavorite) View.VISIBLE else View.GONE
            if (item.logoUrl.isNotBlank()) {
                imgChannelLogo.load(item.logoUrl) {
                    crossfade(false)
                    placeholder(R.drawable.ic_placeholder_channel)
                    error(R.drawable.ic_placeholder_channel)
                }
            } else {
                imgChannelLogo.setImageResource(R.drawable.ic_placeholder_channel)
            }
            root.setOnClickListener { onClick(item) }
            root.setOnLongClickListener {
                onLongClick(item)
                true
            }
        }
    }

    class VH(val binding: ItemChannelBinding) : RecyclerView.ViewHolder(binding.root)
}

class PosterAdapter(
    private val onClick: (MediaItemEntity) -> Unit,
    private val onLongClick: (MediaItemEntity) -> Unit
) : RecyclerView.Adapter<PosterAdapter.VH>() {

    private val items = mutableListOf<MediaItemEntity>()

    fun submit(list: List<MediaItemEntity>, append: Boolean = false) {
        if (!append) {
            items.clear()
            items.addAll(list)
            notifyDataSetChanged()
        } else {
            val start = items.size
            items.addAll(list)
            notifyItemRangeInserted(start, list.size)
        }
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val b = ItemPosterBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        b.root.applyTvFocusScale(1.045f)
        return VH(b)
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = items[position]
        with(holder.binding) {
            txtTitle.text = item.title
            txtYear.text = item.year.ifBlank { item.genre.substringBefore(",") }
            val rating = item.rating.takeIf { it.isNotBlank() && it != "0" && it != "0.0" }
            if (rating != null) {
                txtRatingBadge.visibility = View.VISIBLE
                txtRatingBadge.text = "★ $rating"
            } else {
                txtRatingBadge.visibility = View.GONE
            }
            if (item.posterUrl.isNotBlank()) {
                imgPoster.load(item.posterUrl) {
                    crossfade(true)
                    placeholder(R.drawable.ic_placeholder_poster)
                    error(R.drawable.ic_placeholder_poster)
                }
            } else {
                imgPoster.setImageResource(R.drawable.ic_placeholder_poster)
            }
            root.setOnClickListener { onClick(item) }
            root.setOnLongClickListener {
                onLongClick(item)
                true
            }
        }
    }

    class VH(val binding: ItemPosterBinding) : RecyclerView.ViewHolder(binding.root)
}

class EpisodeAdapter(
    private val onClick: (EpisodeEntity) -> Unit
) : RecyclerView.Adapter<EpisodeAdapter.VH>() {

    private val items = mutableListOf<EpisodeEntity>()

    fun submit(list: List<EpisodeEntity>) {
        items.clear()
        items.addAll(list)
        notifyDataSetChanged()
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val b = ItemEpisodeBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        b.root.applyTvFocusScale(1.015f)
        return VH(b)
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val ep = items[position]
        with(holder.binding) {
            txtEpNumber.text = "E${ep.episodeNumber.toString().padStart(2, '0')}"
            txtEpTitle.text = ep.title
            txtEpPlot.text = ep.plot.ifBlank { ep.airDate }
            root.setOnClickListener { onClick(ep) }
        }
    }

    class VH(val binding: ItemEpisodeBinding) : RecyclerView.ViewHolder(binding.root)
}

data class EpgRowModel(
    val channel: ChannelEntity,
    val program: EpgProgramEntity
)

class EpgAdapter(
    private val onClick: (EpgRowModel) -> Unit
) : RecyclerView.Adapter<EpgAdapter.VH>() {

    private val items = mutableListOf<EpgRowModel>()
    private val timeFmt = SimpleDateFormat("HH:mm", Locale.getDefault())

    fun submit(list: List<EpgRowModel>) {
        items.clear()
        items.addAll(list)
        notifyDataSetChanged()
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val b = ItemEpgRowBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        b.root.applyTvFocusScale(1.015f)
        return VH(b)
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val row = items[position]
        val now = System.currentTimeMillis()
        val p = row.program
        with(holder.binding) {
            txtEpgTime.text = "${timeFmt.format(Date(p.startTimeMs))} – ${timeFmt.format(Date(p.endTimeMs))}"
            txtEpgChannel.text = row.channel.name
            txtEpgTitle.text = p.title
            txtEpgDesc.text = p.description
            when {
                now in p.startTimeMs..p.endTimeMs -> {
                    badgeEpgState.visibility = View.VISIBLE
                    badgeEpgState.text = "LIVE"
                    badgeEpgState.setBackgroundResource(R.drawable.bg_badge_live)
                }
                p.endTimeMs < now && (p.hasArchive || row.channel.tvArchiveDays > 0) -> {
                    badgeEpgState.visibility = View.VISIBLE
                    badgeEpgState.text = "CATCH-UP"
                    badgeEpgState.setBackgroundResource(R.drawable.bg_badge_catchup)
                }
                else -> {
                    badgeEpgState.visibility = View.GONE
                }
            }
            root.setOnClickListener { onClick(row) }
        }
    }

    class VH(val binding: ItemEpgRowBinding) : RecyclerView.ViewHolder(binding.root)
}

class PlaylistAdapter(
    private val onClick: (PlaylistEntity) -> Unit
) : RecyclerView.Adapter<PlaylistAdapter.VH>() {

    private val items = mutableListOf<PlaylistEntity>()
    private val dateFmt = SimpleDateFormat("dd MMM HH:mm", Locale.getDefault())

    fun submit(list: List<PlaylistEntity>) {
        items.clear()
        items.addAll(list)
        notifyDataSetChanged()
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val b = ItemPlaylistBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        b.root.applyTvFocusScale(1.015f)
        return VH(b)
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val pl = items[position]
        with(holder.binding) {
            txtPlaylistTitle.text = "${pl.name}  [${pl.type}]"
            val synced = if (pl.lastSyncedAt > 0) "Synced ${dateFmt.format(Date(pl.lastSyncedAt))}" else "Not synced yet"
            txtPlaylistSubtitle.text = "${pl.serverUrl} · $synced"
            badgeActive.visibility = if (pl.isActive) View.VISIBLE else View.GONE
            root.setOnClickListener { onClick(pl) }
        }
    }

    class VH(val binding: ItemPlaylistBinding) : RecyclerView.ViewHolder(binding.root)
}

data class SettingRow(
    val id: String,
    val title: String,
    val description: String,
    val value: String
)

class SettingsAdapter(
    private val onClick: (SettingRow) -> Unit
) : RecyclerView.Adapter<SettingsAdapter.VH>() {

    private val items = mutableListOf<SettingRow>()

    fun submit(list: List<SettingRow>) {
        items.clear()
        items.addAll(list)
        notifyDataSetChanged()
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val b = ItemSettingBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        b.root.applyTvFocusScale(1.015f)
        return VH(b)
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val row = items[position]
        with(holder.binding) {
            txtSettingTitle.text = row.title
            txtSettingDesc.text = row.description
            txtSettingValue.text = row.value
            root.setOnClickListener { onClick(row) }
        }
    }

    class VH(val binding: ItemSettingBinding) : RecyclerView.ViewHolder(binding.root)
}
