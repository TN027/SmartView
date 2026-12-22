package com.smartview.player.data.protocol

import android.util.Xml
import com.smartview.player.data.db.EpgProgramEntity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.xmlpull.v1.XmlPullParser
import java.io.BufferedInputStream
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.zip.GZIPInputStream

/**
 * Streaming XMLTV parser supporting both plain XML and .gz compressed feeds.
 */
class XmltvParser(private val httpClient: OkHttpClient) {

    suspend fun parseAndImport(
        playlistId: Long,
        epgUrl: String,
        offsetHours: Int = 0,
        batchSize: Int = 1500,
        onBatch: suspend (List<EpgProgramEntity>) -> Unit
    ): Int = withContext(Dispatchers.IO) {
        if (epgUrl.isBlank()) return@withContext 0
        val req = Request.Builder().url(epgUrl.trim()).get().build()
        val now = System.currentTimeMillis()
        val minTime = now - 7L * 24 * 3600 * 1000L
        val maxTime = now + 7L * 24 * 3600 * 1000L
        val offsetMs = offsetHours * 3600 * 1000L

        httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return@withContext 0
            val rawStream = resp.body?.byteStream() ?: return@withContext 0
            val buffered = BufferedInputStream(rawStream, 64 * 1024)
            buffered.mark(2)
            val b1 = buffered.read()
            val b2 = buffered.read()
            buffered.reset()
            val stream = if (b1 == 0x1F && b2 == 0x8B) GZIPInputStream(buffered) else buffered

            val parser = Xml.newPullParser()
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false)
            parser.setInput(stream, "UTF-8")

            val batch = ArrayList<EpgProgramEntity>(batchSize)
            var total = 0
            var channel = ""
            var startMs = 0L
            var endMs = 0L
            var title = ""
            var desc = ""
            var inProgramme = false
            var currentTag = ""

            var eventType = parser.eventType
            while (eventType != XmlPullParser.END_DOCUMENT) {
                when (eventType) {
                    XmlPullParser.START_TAG -> {
                        currentTag = parser.name
                        if (currentTag == "programme") {
                            inProgramme = true
                            channel = parser.getAttributeValue(null, "channel").orEmpty()
                            startMs = parseXmltvTime(parser.getAttributeValue(null, "start").orEmpty()) + offsetMs
                            endMs = parseXmltvTime(parser.getAttributeValue(null, "stop").orEmpty()) + offsetMs
                            title = ""
                            desc = ""
                        }
                    }

                    XmlPullParser.TEXT -> {
                        if (inProgramme) {
                            when (currentTag) {
                                "title" -> if (title.isEmpty()) title = parser.text.trim()
                                "desc" -> if (desc.isEmpty()) desc = parser.text.trim()
                            }
                        }
                    }

                    XmlPullParser.END_TAG -> {
                        if (parser.name == "programme" && inProgramme) {
                            inProgramme = false
                            if (channel.isNotBlank() && title.isNotBlank() && startMs > minTime && startMs < maxTime && endMs > startMs) {
                                batch.add(
                                    EpgProgramEntity(
                                        playlistId = playlistId,
                                        epgChannelId = channel,
                                        title = title,
                                        description = desc,
                                        startTimeMs = startMs,
                                        endTimeMs = endMs,
                                        hasArchive = startMs < now
                                    )
                                )
                                total++
                                if (batch.size >= batchSize) {
                                    onBatch(ArrayList(batch))
                                    batch.clear()
                                }
                            }
                        }
                        currentTag = ""
                    }
                }
                eventType = parser.next()
            }
            if (batch.isNotEmpty()) {
                onBatch(batch)
            }
            total
        }
    }

    private fun parseXmltvTime(raw: String): Long {
        val cleaned = raw.trim()
        if (cleaned.length < 14) return 0L
        return runCatching {
            val fmt = if (cleaned.contains(" ") && cleaned.length >= 20) {
                SimpleDateFormat("yyyyMMddHHmmss Z", Locale.US)
            } else {
                SimpleDateFormat("yyyyMMddHHmmss", Locale.US).apply {
                    timeZone = TimeZone.getTimeZone("UTC")
                }
            }
            fmt.parse(cleaned.take(20))?.time ?: 0L
        }.getOrDefault(0L)
    }
}
