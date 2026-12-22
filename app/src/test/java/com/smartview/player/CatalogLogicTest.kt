package com.smartview.player

import com.smartview.player.data.protocol.CatalogClassifier
import com.smartview.player.data.protocol.StalkerClient
import com.smartview.player.data.protocol.XtreamClient
import com.smartview.player.data.security.ParentalManager
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CatalogLogicTest {

    @Test
    fun stalkerEndpointNormalization() {
        val client = StalkerClient(OkHttpClient())
        assertEquals(
            "http://example.com/portal.php",
            client.normalizePortalEndpoint("example.com/c/")
        )
        assertEquals(
            "https://portal.example.org/portal.php",
            client.normalizePortalEndpoint("https://portal.example.org")
        )
        assertEquals(
            "http://example.com/server/load.php",
            client.normalizePortalEndpoint("http://example.com/server/load.php")
        )
        val candidates = client.candidateEndpoints("http://example.com/stalker_portal/c/index.html")
        assertTrue(candidates.contains("http://example.com/stalker_portal/portal.php"))
        assertTrue(candidates.contains("http://example.com/stalker_portal/server/load.php"))
        assertTrue(candidates.contains("http://example.com/stalker_portal/c/server/load.php"))
        assertTrue(candidates.contains("http://example.com/server/load.php"))
        assertTrue(candidates.contains("http://example.com/portal.php"))
    }

    @Test
    fun xtreamBaseUrlNormalization() {
        val client = XtreamClient(OkHttpClient())
        assertEquals(
            "http://iptv.example.com:8080",
            client.normalizeBaseUrl("iptv.example.com:8080/player_api.php")
        )
    }

    @Test
    fun parentalAdultKeywordDetection() {
        assertTrue(ParentalManager.looksAdult("Adult Movies 18+"))
        assertTrue(ParentalManager.looksAdult("XXX Late Night"))
        assertFalse(ParentalManager.looksAdult("Family Classics"))
        assertFalse(ParentalManager.looksAdult("Sports HD"))
    }

    @Test
    fun hindiAndSeriesClassifiers() {
        assertTrue(CatalogClassifier.isHindi("Bollywood Latest 2026"))
        assertTrue(CatalogClassifier.isHindi("South Hindi Dubbed"))
        assertTrue(CatalogClassifier.isHindi("Action (HIN)"))
        assertFalse(CatalogClassifier.isHindi("Hollywood Classics"))

        assertTrue(CatalogClassifier.isSeriesCategory("Hindi Web Series"))
        assertTrue(CatalogClassifier.isSeriesCategory("TV Shows"))
        assertFalse(CatalogClassifier.isSeriesCategory("Bollywood Movies"))
        assertTrue(CatalogClassifier.isSeriesTitle("Mirzapur S01E01"))
        assertFalse(CatalogClassifier.isSeriesTitle("Sholay 1975"))
    }
}
