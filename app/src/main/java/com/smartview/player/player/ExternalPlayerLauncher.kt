package com.smartview.player.player

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build

enum class ExternalPlayerType(val displayName: String, val packages: List<String>) {
    VLC("VLC", listOf("org.videolan.vlc")),
    MX_PLAYER("MX Player", listOf("com.mxtech.videoplayer.pro", "com.mxtech.videoplayer.ad"))
}

object ExternalPlayerLauncher {

    fun isInstalled(context: Context, type: ExternalPlayerType): Boolean {
        return findInstalledPackage(context, type) != null
    }

    private fun findInstalledPackage(context: Context, type: ExternalPlayerType): String? {
        val pm = context.packageManager
        return type.packages.firstOrNull { pkg ->
            runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0))
                } else {
                    @Suppress("DEPRECATION")
                    pm.getPackageInfo(pkg, 0)
                }
            }.isSuccess
        }
    }

    /**
     * Launches the given stream URL in VLC or MX Player.
     * Returns true if launched successfully, false if the player is not installed.
     */
    fun launch(
        context: Context,
        type: ExternalPlayerType,
        url: String,
        title: String,
        headers: Map<String, String> = emptyMap()
    ): Boolean {
        val pkg = findInstalledPackage(context, type) ?: return false
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setPackage(pkg)
            setDataAndType(Uri.parse(url), "video/*")
            putExtra("title", title)
            if (headers.isNotEmpty()) {
                val flat = headers.entries.flatMap { listOf(it.key, it.value) }.toTypedArray()
                putExtra("headers", flat)
            }
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return runCatching {
            context.startActivity(intent)
            true
        }.getOrDefault(false)
    }
}
