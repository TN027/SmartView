package com.smartview.player.data.network

import com.smartview.player.data.security.SettingsRepository
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

object HttpClientFactory {
    fun create(settings: SettingsRepository): OkHttpClient {
        return OkHttpClient.Builder()
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .callTimeout(30, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .retryOnConnectionFailure(true)
            .connectionPool(ConnectionPool(8, 2, TimeUnit.MINUTES))
            .addInterceptor { chain ->
                val req = chain.request()
                val updated = if (req.header("User-Agent") == null) {
                    req.newBuilder().header("User-Agent", settings.customUserAgent).build()
                } else {
                    req
                }
                chain.proceed(updated)
            }
            .build()
    }
}

sealed class StreamError(override val message: String, cause: Throwable? = null) : Exception(message, cause) {
    class Forbidden(message: String = "HTTP 403 Forbidden") : StreamError(message)
    class NotFound(message: String = "HTTP 404 Not Found") : StreamError(message)
    class Unauthorized(message: String = "HTTP 401 Session Expired") : StreamError(message)
    class Timeout(message: String = "Stream resolution timed out") : StreamError(message)
    class Network(message: String, cause: Throwable? = null) : StreamError(message, cause)
    class Server(val code: Int, message: String) : StreamError(message)
    class InvalidResponse(message: String) : StreamError(message)
}

data class ResolvedStream(
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val title: String = "",
    val isLive: Boolean = true
)

data class SyncProgress(
    val stage: String,
    val importedCount: Int = 0,
    val done: Boolean = false,
    val error: String? = null
)
