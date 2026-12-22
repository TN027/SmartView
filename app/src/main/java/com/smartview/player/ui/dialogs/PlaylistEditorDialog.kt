package com.smartview.player.ui.dialogs

import android.app.AlertDialog
import android.content.Context
import android.view.LayoutInflater
import android.view.View
import com.smartview.player.R
import com.smartview.player.data.db.PlaylistEntity
import com.smartview.player.data.db.PlaylistType
import com.smartview.player.data.repository.PlaylistRepository
import com.smartview.player.databinding.DialogPlaylistEditorBinding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

object PlaylistEditorDialog {

    fun show(
        context: Context,
        scope: CoroutineScope,
        repository: PlaylistRepository,
        existing: PlaylistEntity? = null,
        onSavedAndSync: (Long) -> Unit
    ) {
        val binding = DialogPlaylistEditorBinding.inflate(LayoutInflater.from(context))
        var selectedType = existing?.type ?: PlaylistType.STALKER

        fun updateTypeUi() {
            binding.btnTypeStalker.isSelected = selectedType == PlaylistType.STALKER
            binding.btnTypeXtream.isSelected = selectedType == PlaylistType.XTREAM
            binding.btnTypeM3u.isSelected = selectedType == PlaylistType.M3U
            binding.stalkerFields.visibility = if (selectedType == PlaylistType.STALKER) View.VISIBLE else View.GONE
            binding.xtreamFields.visibility = if (selectedType == PlaylistType.XTREAM) View.VISIBLE else View.GONE
            binding.edtServerUrl.hint = when (selectedType) {
                PlaylistType.STALKER -> "Portal URL (e.g. http://example.com/c/)"
                PlaylistType.XTREAM -> "Server URL (e.g. http://example.com:8080)"
                else -> "M3U / M3U8 Playlist URL"
            }
        }

        if (existing != null) {
            binding.txtDialogTitle.text = "Edit Playlist"
            binding.edtPlaylistName.setText(existing.name)
            binding.edtServerUrl.setText(existing.serverUrl)
            binding.edtMac.setText(existing.macAddress)
            binding.edtDeviceId.setText(existing.deviceId)
            binding.edtDeviceId2.setText(existing.deviceId2)
            binding.edtSerial.setText(existing.serialNumber)
            binding.edtSignature.setText(existing.signature)
            binding.edtUsername.setText(existing.username)
            binding.edtPassword.setText(existing.password)
            binding.edtEpgUrl.setText(existing.epgUrl)
            binding.edtUserAgent.setText(existing.userAgent)
        }
        updateTypeUi()

        binding.btnTypeStalker.setOnClickListener {
            selectedType = PlaylistType.STALKER
            updateTypeUi()
        }
        binding.btnTypeXtream.setOnClickListener {
            selectedType = PlaylistType.XTREAM
            updateTypeUi()
        }
        binding.btnTypeM3u.setOnClickListener {
            selectedType = PlaylistType.M3U
            updateTypeUi()
        }

        val dialog = AlertDialog.Builder(context, R.style.SmartView_Dialog)
            .setView(binding.root)
            .create()

        binding.btnCancel.setOnClickListener { dialog.dismiss() }
        binding.btnSave.setOnClickListener {
            val name = binding.edtPlaylistName.text?.toString()?.trim().orEmpty()
                .ifBlank { "${selectedType.lowercase().replaceFirstChar { it.uppercase() }} Playlist" }
            val url = binding.edtServerUrl.text?.toString()?.trim().orEmpty()
            if (url.isBlank()) {
                binding.txtTestStatus.visibility = View.VISIBLE
                binding.txtTestStatus.text = "Please enter a valid URL."
                return@setOnClickListener
            }

            val candidate = PlaylistEntity(
                id = existing?.id ?: 0L,
                name = name,
                type = selectedType,
                serverUrl = url,
                macAddress = binding.edtMac.text?.toString()?.trim().orEmpty(),
                deviceId = binding.edtDeviceId.text?.toString()?.trim().orEmpty(),
                deviceId2 = binding.edtDeviceId2.text?.toString()?.trim().orEmpty(),
                serialNumber = binding.edtSerial.text?.toString()?.trim().orEmpty(),
                signature = binding.edtSignature.text?.toString()?.trim().orEmpty(),
                username = binding.edtUsername.text?.toString()?.trim().orEmpty(),
                password = binding.edtPassword.text?.toString()?.trim().orEmpty(),
                epgUrl = binding.edtEpgUrl.text?.toString()?.trim().orEmpty(),
                userAgent = binding.edtUserAgent.text?.toString()?.trim().orEmpty(),
                isActive = true
            )

            binding.btnSave.isEnabled = false
            binding.txtTestStatus.visibility = View.VISIBLE
            binding.txtTestStatus.text = "Testing connection…"

            scope.launch {
                val result = withContext(Dispatchers.IO) {
                    runCatching { repository.testConnection(candidate) }
                }
                binding.btnSave.isEnabled = true
                result.onSuccess { msg ->
                    binding.txtTestStatus.text = msg
                    val savedId = withContext(Dispatchers.IO) {
                        repository.saveAndActivatePlaylist(candidate)
                    }
                    dialog.dismiss()
                    onSavedAndSync(savedId)
                }.onFailure { err ->
                    binding.txtTestStatus.text = "Failed: ${err.message ?: "Unable to connect"}"
                }
            }
        }

        dialog.show()
    }
}
