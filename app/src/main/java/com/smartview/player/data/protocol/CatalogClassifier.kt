package com.smartview.player.data.protocol

import java.util.Locale

/**
 * Shared classifiers for strict Movie vs. Series separation and Hindi priority ordering.
 */
object CatalogClassifier {

    private val hindiKeywords = listOf(
        "hindi", "bollywood", "(hin)", "[hin]", "hin-", "-hin",
        "hindi dubbed", "south hindi", "desi", "indian cinema", "indian movies",
        "indian series", "bhojpuri", "marathi"
    )

    private val seriesKeywords = listOf(
        "web series", "tv series", "tv show", "tv shows", "webseries",
        "complete series", "all seasons", "season ", "drama series",
        "mini series", "shows", "series", "sitcom", "anime series", "kdrama", "k-drama"
    )

    private val movieExcludeFromSeries = listOf(
        "movie", "movies", "film", "films", "cinema", "bollywood", "hollywood"
    )

    private val episodeRegex = Regex("""\b(s\d{1,2}\s*e\d{1,3}|season\s*\d+|ep\s*\d{1,3})\b""", RegexOption.IGNORE_CASE)
    private val hinTokenRegex = Regex("""\bhin\b""", RegexOption.IGNORE_CASE)

    fun isHindi(vararg parts: String): Boolean {
        val combined = parts.joinToString(" ").lowercase(Locale.ROOT)
        if (combined.isBlank()) return false
        return hindiKeywords.any { combined.contains(it) } || hinTokenRegex.containsMatchIn(combined)
    }

    fun isSeriesCategory(name: String): Boolean {
        val low = name.lowercase(Locale.ROOT)
        if (low.contains("series") || low.contains("tv show") || low.contains("webseries") || low.contains("sitcom") || low.contains("season")) {
            return true
        }
        val hasSeries = seriesKeywords.any { low.contains(it) }
        val hasMovie = movieExcludeFromSeries.any { low.contains(it) }
        return hasSeries && !hasMovie
    }

    fun isSeriesTitle(title: String): Boolean {
        return episodeRegex.containsMatchIn(title) ||
            title.lowercase(Locale.ROOT).let {
                it.contains("web series") || it.contains("complete series") || it.contains("(series)")
            }
    }
}
