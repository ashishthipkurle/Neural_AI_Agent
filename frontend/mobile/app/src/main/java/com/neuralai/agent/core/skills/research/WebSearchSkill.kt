package com.neuralai.agent.core.skills.research

import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.request.get
import io.ktor.client.request.header
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.jsoup.Jsoup
import java.net.URLEncoder
import javax.inject.Inject
import javax.inject.Singleton

data class SearchResult(
    val title: String,
    val url: String,
    val snippet: String
)

data class ScrapedPage(
    val title: String,
    val url: String,
    val text: String
)

@Singleton
class WebSearchSkill @Inject constructor(
    private val httpClient: HttpClient
) {
    /**
     * Executes a web search using DuckDuckGo Html interface.
     */
    suspend fun search(query: String, maxResults: Int = 3): List<SearchResult> = withContext(Dispatchers.IO) {
        try {
            val encodedQuery = URLEncoder.encode(query, "UTF-8")
            val html = httpClient.get("https://html.duckduckgo.com/html/?q=$encodedQuery") {
                header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
            }.body<String>()

            val doc = Jsoup.parse(html)
            val results = doc.select(".result__body")
            
            return@withContext results.take(maxResults).mapNotNull { result ->
                val titleElem = result.selectFirst(".result__title a")
                val snippetElem = result.selectFirst(".result__snippet")
                
                if (titleElem != null && snippetElem != null) {
                    // DuckDuckGo redirects links through duckduckgo.com/l/?uddg=...
                    // Jsoup url decoding or regex might be needed for the pure link, but 
                    // for basic fetching, the redirect URL still works if followed.
                    val rawUrl = titleElem.attr("href")
                    var cleanUrl = rawUrl
                    if (rawUrl.contains("uddg=")) {
                        try {
                            cleanUrl = java.net.URLDecoder.decode(rawUrl.substringAfter("uddg=").substringBefore("&"), "UTF-8")
                        } catch (e: Exception) {
                            // fallback
                        }
                    }

                    SearchResult(
                        title = titleElem.text(),
                        url = cleanUrl,
                        snippet = snippetElem.text()
                    )
                } else null
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            emptyList()
        }
    }

    /**
     * Fetches and extracts structured title + headings + body text of a webpage.
     */
    suspend fun scrapePage(rawUrl: String): ScrapedPage? = withContext(Dispatchers.IO) {
        val normalizedUrl = normalizeHttpUrl(rawUrl) ?: return@withContext null
        try {
            val html = httpClient.get(normalizedUrl) {
                header("User-Agent", "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36")
                header("Accept-Language", "en-US,en;q=0.9")
            }.body<String>()

            val doc = Jsoup.parse(html, normalizedUrl)
            val title = doc.title().trim()
                .ifBlank { doc.selectFirst("h1")?.text()?.trim().orEmpty() }
                .ifBlank { UriFallbackTitle(normalizedUrl) }

            doc.select("script, style, noscript, svg, nav, footer, header, aside, .sidebar, .comments, .cookie, [role=banner], [role=navigation]").remove()

            val root = doc.selectFirst("article") ?: doc.selectFirst("main") ?: doc.body()
            val blocks = mutableListOf<String>()
            if (root != null) {
                for (el in root.select("h1, h2, h3, p, li")) {
                    val txt = el.text().replace(Regex("\\s+"), " ").trim()
                    if (txt.length < 18) continue
                    val formatted = when (el.tagName().lowercase()) {
                        "h1", "h2", "h3" -> "## $txt"
                        "li" -> "• $txt"
                        else -> txt
                    }
                    if (blocks.lastOrNull() != formatted) {
                        blocks.add(formatted)
                    }
                }
            }
            var extracted = blocks.joinToString("\n\n").trim()
            if (extracted.length < 220) {
                extracted = doc.body()?.text()?.replace(Regex("\\s+"), " ")?.trim().orEmpty()
            }
            if (extracted.isBlank()) return@withContext null

            val low = extracted.lowercase()
            if ((low.contains("enable javascript") || low.contains("just a moment") || low.contains("verify you are human")) && extracted.length < 600) {
                return@withContext null
            }

            ScrapedPage(
                title = title,
                url = normalizedUrl,
                text = extracted.take(14000)
            )
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            null
        }
    }

    private fun normalizeHttpUrl(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isBlank()) return null
        return when {
            trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true) -> trimmed
            trimmed.contains('.') && !trimmed.contains(' ') -> "https://${trimmed.trimStart('/')}"
            else -> null
        }
    }

    private fun UriFallbackTitle(url: String): String {
        return url.removePrefix("https://").removePrefix("http://").substringBefore('/').trim()
    }

    /**
     * Fetches and extracts the main text content of a webpage, attempting to strip out navbars and sidebars.
     */
    suspend fun fetchPage(url: String): String = withContext(Dispatchers.IO) {
        try {
            val scraped = scrapePage(url)
            if (scraped != null) {
                return@withContext scraped.text.take(8000)
            }
            "Error fetching webpage: Empty or blocked content."
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            "Error fetching webpage: ${e.message}"
        }
    }
}
