package com.neuralai.agent.core

import javax.inject.Inject
import javax.inject.Singleton

enum class Intent {
    CHAT,
    WEB_SEARCH,
    OPEN_APP,
    CLOSE_APP,
    SYSTEM_CONTROL,
    VISION_ANALYZE,
    TRADING,
    MEMORY_RECALL,
    // Device automation
    TAP,
    LONG_PRESS,
    TYPE_TEXT,
    SWIPE,
    SCROLL,
    SCREENSHOT,
    READ_SCREEN,
    SCRAPE_PAGE,
    MAKE_PDF,
    // App management
    INSTALL_APP,
    UNINSTALL_APP,
    // Navigation
    GO_BACK,
    GO_HOME,
    // Media & Volume
    MEDIA_CONTROL,
    VOLUME_CONTROL,
    BRIGHTNESS,
    // Device toggles
    TOGGLE_SETTING,
    // Alarms
    ALARM_TIMER,
    // Camera
    TAKE_PHOTO,
    // Notifications & Sensors
    READ_NOTIFICATIONS,
    SENSOR_DATA,
    // Share
    SHARE,
    // Autonomous calling
    AUTONOMOUS_CALL,
    // Auto-answer toggle
    AUTO_ANSWER_TOGGLE,
    // Accept/answer a ringing call
    ACCEPT_CALL
}

@Singleton
class IntentParser @Inject constructor() {

    fun parse(input: String): Intent {
        val lower = input.lowercase().trim()

        // Ultra-fast exact match via the Command Registry (1500+ commands)
        val exactMatch = AndroidCommandRegistry.COMMANDS[lower]
        if (exactMatch != null) {
            return exactMatch
        }

        return when {
            // ── Navigation shortcuts (highest priority) ──────────────
            lower.matches(Regex("^(go\\s*back|back|previous|previous\\s*page)$")) -> Intent.GO_BACK
            lower.matches(Regex("^(go\\s*home|home|home\\s*screen|main\\s*screen)$")) -> Intent.GO_HOME

            // ── Web Scrape & PDF generation ───────────────────────────
            lower.matches(Regex(".*\\b(scrape|extract|crawl|grab|parse)\\b.*\\b(website|web\\s*page|webpage|site|page|article|content|url|link|text|it|this)\\b.*")) ||
                lower.matches(Regex("^(?:scrape|extract\\s+(?:the\\s+)?(?:page|site|website|content|text)|read\\s+(?:the\\s+)?website).*")) -> Intent.SCRAPE_PAGE
            lower.matches(Regex(".*\\b(make|create|generate|build|convert|export|save|turn)\\b.*\\b(pdf)\\b.*")) ||
                lower.matches(Regex("^(?:pdf|to\\s+pdf|as\\s+pdf)$")) -> Intent.MAKE_PDF

            // ── Device automation gestures ────────────────────────────
            lower.matches(Regex(".*\\b(long\\s*press|long\\s*click|hold|press\\s*and\\s*hold)\\b.*")) -> Intent.LONG_PRESS
            lower.matches(Regex(".*\\b(play|open|click|tap|press|hit|select|choose|watch|start)\\b.*\\b(first|1st|second|2nd|third|3rd|fourth|4th|top)(?:\\s+(?:song|video|track|result|link|website|site|page|article|item|option|one|reel|short|music|mix|card|clip)|$).*")) -> Intent.TAP
            lower.matches(Regex("^(?:now\\s+)?(?:open|press|tap|click)\\s+(?:the\\s+|this\\s+|that\\s+)?(?:first\\s+)?(?:video|song|track|result|link|website|clip|reel|short|one)$")) -> Intent.TAP
            lower.matches(Regex("^(?:tap|click|press|hit)\\s+send(?:\\s+(?:it|this|that|now|the\\s+message|message|button|icon))?$")) ||
                lower.matches(Regex("^send(?:\\s+(?:it|this|that|now|the\\s+message|message))?$")) -> Intent.TAP
            lower.matches(Regex(".*\\b(tap|taps|tapping|click|clicks|clicking|press|presses|pressing)\\b.*"))
                && !lower.matches(Regex(".*\\b(long)\\b.*")) -> Intent.TAP
            lower.matches(Regex(".*\\b(type|types|typing|write|writes|writing|enter)\\b.*")) -> Intent.TYPE_TEXT
            (lower.matches(Regex(".*\\b(send|sending|dm|pm)\\b.*")) && !lower.matches(Regex(".*\\b(call|calling)\\b.*"))) ||
                lower.matches(Regex("^(?:message|massage|dm|pm|ping|text)\\s+\\S+.*")) ||
                ((lower.contains("whatsapp") || lower.contains("whats app")) &&
                    lower.matches(Regex(".*\\b(message|massage|text|ping|msg)\\b.*")) &&
                    !lower.matches(Regex("^(open|launch|start)\\s+whats\\s*app$"))) -> Intent.TYPE_TEXT
            lower.matches(Regex(".*\\b(swipe|swipes|swiping)\\b.*")) -> Intent.SWIPE
            lower.matches(Regex(".*(?:\\b(scroll|scrolls|scrolling)\\b|स्क्रोल|स्क्रॉल).*")) -> Intent.SCROLL
            lower.matches(Regex(".*(?:\\b(screen\\s*shot|capture\\s*screen|take\\s*screenshot)\\b|स्क्रीन\\s*शॉट|स्क्रीनशॉट).*")) -> Intent.SCREENSHOT
            lower.matches(Regex(".*\\b(read\\s*(the\\s*)?screen|what('s|\\s+is)\\s*on\\s*(my\\s*|the\\s*)?screen|screen\\s*content|describe\\s*(the\\s*)?screen|what\\s*app\\s*(is\\s*open|am\\s*i\\s*in))\\b.*")) -> Intent.READ_SCREEN

            // ── Camera ────────────────────────────────────────────────
            lower.matches(Regex(".*\\b(take\\s*(a\\s*)?(photo|picture|selfie|pic)|record\\s*video|open\\s*camera)\\b.*")) -> Intent.TAKE_PHOTO

            // ── Share ─────────────────────────────────────────────────
            lower.matches(Regex(".*\\b(share)\\b.*")) -> Intent.SHARE

            // ── App management ────────────────────────────────────────
            (lower.matches(Regex(".*(?:\\b(close|exit|quit|kill|force\\s*stop|band\\s+(?:kar|karo|kara))\\b|बंद\\s*(?:कर|करा)).*")) &&
                !lower.matches(Regex(".*\\b(popup|ad|banner|dialog|tab|keyboard|menu|drawer|overlay|this|notification|window)\\b.*"))) -> Intent.CLOSE_APP
            lower.matches(Regex(".*\\b(install|download)\\b.*")) &&
                !lower.matches(Regex(".*\\b(uninstall|remove|delete|this|that|it|file|pdf|video|photo|image|pic|song|audio|music|document|doc|attachment)\\b.*")) -> Intent.INSTALL_APP
            lower.matches(Regex(".*\\b(uninstall|remove|delete)\\b.*")) && lower.contains("app") -> Intent.UNINSTALL_APP

            // ── Alarms & Timers ───────────────────────────────────────
            lower.matches(Regex(".*\\b(set\\s*alarm|set\\s*timer|alarm|timer|wake\\s*me\\s*up|countdown|set\\s*reminder)\\b.*")) -> Intent.ALARM_TIMER

            // ── Media controls ────────────────────────────────────────
            lower.matches(Regex("^(?:please\\s+)?(?:play\\s*[/&]?\\s*pause|play\\s+or\\s+pause|pause\\s+or\\s+play|toggle\\s+(?:play|playback))(?:\\s+(?:the\\s+|this\\s+|that\\s+)?(?:video|song|track|music|media|reel|short|it))?$")) -> Intent.MEDIA_CONTROL
            lower.matches(Regex("^(?:now\\s+|please\\s+)?(?:play|pause|resume|stop|skip|next|previous)\\s+(?:the\\s+|this\\s+|that\\s+)?(?:video|song|track|music|audio|media|playback|reel|short|clip|it)$")) -> Intent.MEDIA_CONTROL
            lower.matches(Regex(".*\\b(play\\s*music|pause\\s*music|stop\\s*music|play\\s*pause|pause\\s*video|play\\s*video|resume\\s*video|next\\s*song|next\\s*video|previous\\s*song|previous\\s*video|skip\\s*song|skip\\s*video|resume\\s*music)\\b.*")) -> Intent.MEDIA_CONTROL
            lower.matches(Regex("^(play|pause|resume|stop|skip|next|previous)$")) -> Intent.MEDIA_CONTROL

            // ── Volume ────────────────────────────────────────────────
            lower.matches(Regex(".*\\b(volume\\b.*\\b(up|down|max|min|full|mute|unmute|loud|louder|silent|low|high|zero|\\d+)|((set|turn|increase|decrease|raise|lower|reduce|adjust|change|boost|put|make)\\b.*\\bvolume\\b)|\\d+%?\\s*(?:percent\\s+)?volume|mute|unmute)\\b.*")) -> Intent.VOLUME_CONTROL

            // ── Brightness ────────────────────────────────────────────
            lower.matches(Regex(".*\\b(brightness\\b.*\\b(up|down|max|min|full|low|high|dim|\\d+)|((set|turn|increase|decrease|raise|lower|reduce|adjust|change|dim|brighten)\\b.*\\bbrightness\\b)|\\d+%?\\s*(?:percent\\s+)?brightness|brighten\\s*(the\\s*)?screen|dim\\s*(the\\s*)?screen|max\\s*brightness|min\\s*brightness)\\b.*")) -> Intent.BRIGHTNESS

            // ── Toggle settings (wifi, bluetooth, flashlight, etc.) ──
            lower.matches(Regex(".*\\b(turn\\s*(on|off)|enable|disable|toggle)\\b.*\\b(wifi|wi-fi|bluetooth|flashlight|torch|airplane\\s*mode|flight\\s*mode|mobile\\s*data|cellular\\s*data|data|hotspot|dark\\s*mode|night\\s*mode|do\\s*not\\s*disturb|dnd|auto\\s*rotate|rotation|nfc|gps|location)\\b.*")) -> Intent.TOGGLE_SETTING
            lower.matches(Regex(".*\\b(wifi|bluetooth|flashlight|torch|airplane|hotspot|dark\\s*mode|dnd)\\b.*\\b(on|off|enable|disable)\\b.*")) -> Intent.TOGGLE_SETTING

            // ── Notifications & Sensors ───────────────────────────────
            lower.matches(Regex(".*\\b(notification|notifications)\\b.*")) && lower.matches(Regex(".*\\b(read|show|check|what)\\b.*")) -> Intent.READ_NOTIFICATIONS
            lower.matches(Regex(".*\\b(sensor|sensors|accelerometer|gyro|proximity)\\b.*")) -> Intent.SENSOR_DATA

            // ── Existing intents ──────────────────────────────────────
            lower.matches(Regex(".*\\b(search|look\\s*up)\\b.*")) && !lower.matches(Regex(".*\\b(tap|click)\\b.*")) -> Intent.WEB_SEARCH
            lower.matches(Regex(".*\\b(analyze|look\\s*at|what\\s*do\\s*you\\s*see)\\b.*")) && lower.contains("image") -> Intent.VISION_ANALYZE
            lower.matches(Regex(".*\\b(price\\s*of|buy|sell|trading)\\b.*")) -> Intent.TRADING
            lower.matches(Regex(".*\\b(remember|what\\s*did\\s*i)\\b.*")) -> Intent.MEMORY_RECALL

            // ── Autonomous Call (must be ABOVE generic call) ─────────
            lower.matches(Regex(".*\\b(call|ring|dial|phone)\\b.*\\b(on\\s*(my|your|his|her|their)?\\s*behalf|on\\s*behalf\\s*of|speak\\s*for\\s*me|talk\\s*(to|for|on)\\s*(me|my\\s*behalf|him|her|them)|represent\\s*me|as\\s*me|for\\s*me\\s*and\\s*tell|and\\s+tell|and\\s+ask|and\\s+say|and\\s+inform|and\\s+talk)\\b.*")) -> Intent.AUTONOMOUS_CALL
            lower.matches(Regex(".*\\b(on\\s*(my|his|her)?\\s*behalf|on\\s*behalf\\s*of|speak\\s*for\\s*me|talk\\s*on\\s*my\\s*behalf)\\b.*\\b(call|ring|dial|phone)\\b.*")) -> Intent.AUTONOMOUS_CALL

            // ── Accept/Answer a ringing call (MUST be above generic call) ──
            lower.matches(Regex(".*\\b(accept|answer|pick\\s*up|attend|receive)\\b.*\\b(the|this|that|incoming)?\\s*(call|phone)\\b.*")) -> Intent.ACCEPT_CALL
            lower.matches(Regex(".*\\b(pick|pick\\s*up)\\b.*\\b(the)?\\s*(call|phone)\\b.*")) -> Intent.ACCEPT_CALL

            // ── Auto-Answer Toggle ────────────────────────────────
            lower.matches(Regex(".*\\b(answer|pick\\s*up|attend|receive)\\b.*\\b(my|all|incoming|the)?\\s*(calls?|phone)\\b.*\\b(for\\s*me|on\\s*my\\s*behalf|automatically)\\b.*")) -> Intent.AUTO_ANSWER_TOGGLE
            lower.matches(Regex(".*\\b(auto|automatic)\\s*(answer|pick\\s*up|attend)\\b.*")) -> Intent.AUTO_ANSWER_TOGGLE
            lower.matches(Regex(".*\\b(stop|disable|turn\\s*off|don'?t)\\b.*\\b(answer|pick|auto.?answer)\\b.*\\b(calls?|phone)?\\b.*")) -> Intent.AUTO_ANSWER_TOGGLE
            lower.matches(Regex(".*\\b(enable|start|turn\\s*on)\\b.*\\b(auto.?answer|call\\s*answer)\\b.*")) -> Intent.AUTO_ANSWER_TOGGLE

            lower.matches(Regex(".*\\b(call|calling)\\b.*")) -> Intent.SYSTEM_CONTROL
            lower.matches(Regex(".*\\b(location|where\\s*am\\s*i|gps)\\b.*")) -> Intent.SYSTEM_CONTROL
            lower.matches(Regex(".*\\b(notify|notification)\\b.*")) -> Intent.SYSTEM_CONTROL

            // ── "go to" as TAP (after all more specific "go" patterns) ──
            lower.matches(Regex(".*\\b(go\\s*to|navigate\\s*to)\\b.*")) -> Intent.TAP

            // ── Open App is LOWEST priority ───────────────────────────
            lower.matches(Regex(".*(?:\\b(open|launch|start|run|kholo|kholiye|ughad|ughada|chalu\\s+(?:kar|karo|kara)|suru\\s+(?:kar|karo|kara)|incognito|private\\s+tab)\\b|उघड|उघडा|सुरू\\s*(?:कर|करा)|चालू\\s*(?:कर|करा)|खोल|खोलो|खोलिये).*")) -> Intent.OPEN_APP

            else -> Intent.CHAT
        }
    }
}
