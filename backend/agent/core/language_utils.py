"""
Shared multilingual detection, prompt language-matching hints, STT noise filtering,
and conversational follow-up classification (Desktop parity with Mobile SutraPromptHooks).
"""

import re
from typing import Optional, Tuple

_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
_BENGALI_RE = re.compile(r"[\u0980-\u09FF]")
_TAMIL_RE = re.compile(r"[\u0B80-\u0BFF]")
_TELUGU_RE = re.compile(r"[\u0C00-\u0C7F]")
_KANNADA_RE = re.compile(r"[\u0C80-\u0CFF]")
_GUJARATI_RE = re.compile(r"[\u0A80-\u0AFF]")
_GURMUKHI_RE = re.compile(r"[\u0A00-\u0A7F]")
_ARABIC_RE = re.compile(r"[\u0600-\u06FF]")
_CYRILLIC_RE = re.compile(r"[\u0400-\u04FF]")
_JAPANESE_RE = re.compile(r"[\u3040-\u30FF]")
_KOREAN_RE = re.compile(r"[\uAC00-\uD7AF\u1100-\u11FF]")
_CJK_RE = re.compile(r"[\u4E00-\u9FFF]")

_MARATHI_WORDS_RE = re.compile(
    r"(आहे|आहेत|माझं|माझा|माझी|मला|तुला|काय|नाही|होय|कसं|कसा|कशी|सांगा|करा|उघडा|बंद|पुढे|धन्यवाद)"
)
_MARATHI_LATIN_RE = re.compile(
    r"\b(aahe|ahes|mazha|maza|mala|tula|kay\s+zala|kasa\s+ahes|kashi\s+ahes|sanga|udya|aaj|mahiti|marathi)\b",
    re.I,
)
_HINDI_LATIN_RE = re.compile(
    r"\b(kya|kaise|kaisa|kaisi|kaun|kahan|kab|kyon|kyunki|bhai|yaar|karo|batao|bata|samjhao|"
    r"kholo|chalao|sunao|likho|bhejo|mera|meri|tera|aap|tum|hum|hai|hain|nahi|haan|accha|"
    r"namaste|dhanyawad|shukriya|hindi)\b",
    re.I,
)
_SPANISH_RE = re.compile(
    r"[¿¡ñáéíóúü]|\b(hola|gracias|por\s+favor|que\s+es|como\s+estas|abre|busca|reproduce|buenos\s+dias)\b",
    re.I,
)
_FRENCH_RE = re.compile(
    r"[àâçéèêëîïôùûüÿœ]|\b(bonjour|merci|comment\s+ca\s+va|ouvre|cherche|joue|salut|sil\s+vous\s+plait)\b",
    re.I,
)
_GERMAN_RE = re.compile(
    r"[äöüß]|\b(hallo|danke|wie\s+geht|oeffne|suche|bitte|guten\s+morgen|was\s+ist)\b",
    re.I,
)
_PORTUGUESE_RE = re.compile(
    r"[ãõçáéíóú]|\b(ola|obrigado|obrigada|bom\s+dia|como\s+vai|abrir|buscar)\b",
    re.I,
)
_ITALIAN_RE = re.compile(
    r"\b(ciao|grazie|buongiorno|come\s+stai|apri|cerca|per\s+favore|che\s+cosa)\b",
    re.I,
)

_LANG_NAME_BY_ISO = {
    "en": "English",
    "hi": "Hindi",
    "mr": "Marathi",
    "bn": "Bengali",
    "ta": "Tamil",
    "te": "Telugu",
    "kn": "Kannada",
    "gu": "Gujarati",
    "pa": "Punjabi",
    "es": "Spanish",
    "fr": "French",
    "de": "German",
    "pt": "Portuguese",
    "it": "Italian",
    "ja": "Japanese",
    "ko": "Korean",
    "zh": "Chinese",
    "ar": "Arabic",
    "ru": "Russian",
}

_LANG_TAG_BY_ISO = {
    "en": "en-GB",
    "hi": "hi-IN",
    "mr": "mr-IN",
    "bn": "bn-IN",
    "ta": "ta-IN",
    "te": "te-IN",
    "kn": "kn-IN",
    "gu": "gu-IN",
    "pa": "pa-IN",
    "es": "es-ES",
    "fr": "fr-FR",
    "de": "de-DE",
    "pt": "pt-BR",
    "it": "it-IT",
    "ja": "ja-JP",
    "ko": "ko-KR",
    "zh": "zh-CN",
    "ar": "ar-SA",
    "ru": "ru-RU",
}

_EDGE_VOICE_BY_ISO = {
    "en": "en-GB-RyanNeural",
    "hi": "hi-IN-MadhurNeural",
    "mr": "mr-IN-ManoharNeural",
    "bn": "bn-IN-BashkarNeural",
    "ta": "ta-IN-ValluvarNeural",
    "te": "te-IN-MohanNeural",
    "kn": "kn-IN-GaganNeural",
    "gu": "gu-IN-NiranjanNeural",
    "pa": "hi-IN-MadhurNeural",
    "es": "es-ES-AlvaroNeural",
    "fr": "fr-FR-HenriNeural",
    "de": "de-DE-ConradNeural",
    "pt": "pt-BR-AntonioNeural",
    "it": "it-IT-DiegoNeural",
    "ja": "ja-JP-KeitaNeural",
    "ko": "ko-KR-InJoonNeural",
    "zh": "zh-CN-YunxiNeural",
    "ar": "ar-SA-HamedNeural",
    "ru": "ru-RU-DmitryNeural",
}


def normalize_lang_tag(lang: Optional[str]) -> str:
    clean = (lang or "").strip().lower()
    if not clean or clean == "auto":
        return ""
    if "-" in clean:
        parts = clean.split("-", 1)
        return f"{parts[0]}-{parts[1].upper()}"
    return _LANG_TAG_BY_ISO.get(clean, clean)


def detect_language_hint(text: str, preferred_lang: Optional[str] = None) -> Tuple[str, str, str]:
    """
    Detect language from Unicode script, romanized keywords, or explicit preference.
    Returns (bcp47_tag, iso_code, human_name).
    """
    s = (text or "").strip()
    if _DEVANAGARI_RE.search(s):
        iso = "mr" if _MARATHI_WORDS_RE.search(s) else "hi"
        return _LANG_TAG_BY_ISO[iso], iso, _LANG_NAME_BY_ISO[iso]
    if _BENGALI_RE.search(s):
        return "bn-IN", "bn", "Bengali"
    if _TAMIL_RE.search(s):
        return "ta-IN", "ta", "Tamil"
    if _TELUGU_RE.search(s):
        return "te-IN", "te", "Telugu"
    if _KANNADA_RE.search(s):
        return "kn-IN", "kn", "Kannada"
    if _GUJARATI_RE.search(s):
        return "gu-IN", "gu", "Gujarati"
    if _GURMUKHI_RE.search(s):
        return "pa-IN", "pa", "Punjabi"
    if _JAPANESE_RE.search(s):
        return "ja-JP", "ja", "Japanese"
    if _KOREAN_RE.search(s):
        return "ko-KR", "ko", "Korean"
    if _CJK_RE.search(s):
        return "zh-CN", "zh", "Chinese"
    if _ARABIC_RE.search(s):
        return "ar-SA", "ar", "Arabic"
    if _CYRILLIC_RE.search(s):
        return "ru-RU", "ru", "Russian"

    # Latin-script language hints (only switch away from default when clearly non-English)
    if _MARATHI_LATIN_RE.search(s):
        return "mr-IN", "mr", "Marathi"
    if _HINDI_LATIN_RE.search(s):
        return "hi-IN", "hi", "Hindi"
    if _SPANISH_RE.search(s):
        return "es-ES", "es", "Spanish"
    if _FRENCH_RE.search(s):
        return "fr-FR", "fr", "French"
    if _GERMAN_RE.search(s):
        return "de-DE", "de", "German"
    if _PORTUGUESE_RE.search(s):
        return "pt-BR", "pt", "Portuguese"
    if _ITALIAN_RE.search(s):
        return "it-IT", "it", "Italian"

    pref_tag = normalize_lang_tag(preferred_lang)
    if pref_tag:
        iso = pref_tag.split("-", 1)[0].lower()
        return pref_tag, iso, _LANG_NAME_BY_ISO.get(iso, iso.upper())

    return "en-GB", "en", "English"


def build_language_instruction(user_input: str, preferred_lang: Optional[str] = None) -> str:
    """Return a compact LLM instruction so Indra replies in the user's spoken/written language."""
    tag, iso, name = detect_language_hint(user_input, preferred_lang=preferred_lang)
    if iso == "en":
        return ""
    return (
        f"[Language Rule: The user communicated in {name} ({tag}). "
        f"Respond naturally and concisely in {name} using native {name} script where natural, "
        f"keeping proper nouns accurate. Never translate technical error identifiers unnecessarily.]"
    )


def edge_voice_for_lang(lang_tag: Optional[str]) -> str:
    iso = (lang_tag or "en-GB").split("-", 1)[0].lower()
    return _EDGE_VOICE_BY_ISO.get(iso, "en-GB-RyanNeural")


_VALID_SINGLE_WORD_COMMANDS = {
    "play", "pause", "stop", "mute", "unmute", "screenshot", "help",
    "open", "back", "home", "yes", "no", "ok", "okay", "bye", "thanks",
    "namaste", "hello", "hi", "hey", "status", "cancel", "lock",
}
_HALLUCINATIONS = {
    "thank you for watching",
    "thanks for watching",
    "please subscribe",
    "subscribe",
    "you",
    "hmm",
    "hm",
    "uh",
    "uhh",
    "um",
    "umm",
    "ah",
    "mm",
    "mmm",
    "erm",
    "subtitles by",
    "amara.org",
    "bye.",
}


def is_unclear_stt_noise(text: str) -> bool:
    """Detect blank, meaningless short noise, or common Whisper silence hallucinations."""
    clean = re.sub(r"\s+", " ", (text or "").strip())
    if not clean:
        return True
    alnum = re.sub(r"[^\w]", "", clean, flags=re.UNICODE)
    if not alnum:
        return True
    low = clean.lower().strip(".,!? ")
    if low in _HALLUCINATIONS:
        return True
    # Single ASCII character or very short noise not in valid command/question set
    if len(clean) <= 2 and low.isascii() and low not in _VALID_SINGLE_WORD_COMMANDS:
        return True
    return False


_DONE_PHRASES = re.compile(
    r"^(?:no|nope|nah|no\s+thanks|no\s+thank\s+you|nothing|nothing\s+else|"
    r"that'?s\s+all|that\s+is\s+all|all\s+good|i'?m\s+good|im\s+good|"
    r"never\s+mind|nevermind|stop|cancel|dismiss|close|done|exit|quit|bye|goodbye|"
    r"thanks|thank\s+you|बस|नहीं|कोई\s+बात\s+नहीं|हो\s+गया|धन्यवाद|ठीक\s+है|"
    r"नाही|पुरे|पुढे\s+नाही)\.?$",
    re.I,
)


def is_conversation_done_phrase(text: str) -> bool:
    return bool(_DONE_PHRASES.match((text or "").strip()))


_PURE_ACTION_PREFIX_RE = re.compile(
    r"^(?:open|launch|start|run|close|exit|quit|minimize|minimise|maximize|maximise|restore|snap|dock|tile|"
    r"kill|end\s+task|search|google|find|play|pause|resume|mute|unmute|turn\s+(?:on|off|up|down)|increase|decrease|"
    r"set\s+(?:volume|brightness)|volume|brightness|go\s+to|go\s+(?:back|forward)|navigate\s+to|visit|check|"
    r"build|create|make|develop|design|scaffold|write|deploy|fix|debug|refactor|reload|refresh|zoom|"
    r"screenshot|take\s+(?:a\s+)?screenshot|take\s+(?:a\s+)?photo|click|tap|double\s+click|right\s+click|"
    r"press|hotkey|type|enter|scroll|swipe|hover|drag|copy|paste|undo|redo|again|a\s+little\s+more|another\s+page|"
    r"draw|erase|clear\s+annotations?|note\s+for|list\s+app\s+notes|clear\s+notes\s+for|"
    r"switch|change|select|choose|pick|focus|enable|disable|toggle|next\s+tab|previous\s+tab|"
    r"show\s+me\s+where|highlight|circle|mark|lock|shutdown|restart|sleep|send\s+(?:a\s+)?(?:message|report|email|file)|research|record)\b",
    re.I,
)

_POLITE_IMPERATIVE_ACTION_RE = re.compile(
    r"^(?:(?:please|kindly|can\s+you|could\s+you|would\s+you|will\s+you|ok(?:ay)?|alright|so|now|then|just|go\s+ahead\s+and)[\s,]+)+"
    r"(?:open|launch|start|close|minimize|minimise|maximize|maximise|restore|snap|dock|tile|"
    r"click|tap|double\s+click|right\s+click|press|type|write|scroll|drag|copy|undo|redo|zoom|reload|refresh|"
    r"draw|erase|switch|change|select|choose|pick|"
    r"focus|enable|disable|toggle|turn\s+(?:on|off|up|down)|increase|decrease|go\s+to|go\s+(?:back|forward)|visit|"
    r"search|find|play|pause|mute|unmute|show\s+me\s+where|highlight|circle|take\s+a\s+(?:screenshot|photo))\b",
    re.I,
)

_CONVERSATIONAL_QUERY_RE = re.compile(
    r"^(?:what(?:'s|\s+is|\s+are|\s+was|\s+were|\s+do|\s+does|\s+did|\s+should|\s+would|\s+could)?|"
    r"who(?:'s|\s+is|\s+are|\s+was|\s+were)?|"
    r"when(?:'s|\s+is|\s+are|\s+did|\s+does|\s+will)?|"
    r"where(?:'s|\s+is|\s+are|\s+did|\s+do)?|"
    r"why(?:'s|\s+is|\s+are|\s+did|\s+does|\s+don't|\s+didn't|\s+won't|\s+wouldn't|\s+can't)?|"
    r"how(?:'s|\s+is|\s+are|\s+do|\s+does|\s+did|\s+can|\s+could|\s+would|\s+should|\s+many|\s+much|\s+long|\s+to)?|"
    r"which\s+(?:one|is|are|should|would)|"
    r"do\s+you\s+(?:know|think|see)|did\s+you|are\s+you|is\s+this|is\s+that|is\s+it|is\s+there|are\s+there|"
    r"can\s+you\s+(?:explain|tell|describe|summarize|summarise|help\s+me\s+understand)|"
    r"could\s+you\s+(?:explain|tell|describe|summarize|summarise)|"
    r"should\s+i|would\s+you|i\s+(?:think|feel|wonder|was\s+wondering|mean|didn't\s+mean)|"
    r"explain|define|describe|tell\s+me(?:\s+about|\s+why|\s+how|\s+what)?|"
    r"oh+|aha+|nice+|cool+|awesome|great|interesting|got\s+it|i\s+see|makes\s+sense|never\s+mind|wait\s+a\s+(?:sec|second|minute))\b",
    re.I,
)


def _strip_leading_voice_fillers(text: str) -> str:
    """Strip conversational preambles ('Okay now ...', 'Hey Indra, ...') while keeping intent."""
    s = re.sub(r"\s+", " ", (text or "").strip())
    return re.sub(
        r"^(?:(?:(?:hey|hi+|hello+|ok(?:ay)?|alright|so|now|then|well)\s+(?:indra|vayu|sutra|neural|bro))|"
        r"(?:ok(?:ay)?|alright|now|so|then))[\s,]+",
        "",
        s,
        flags=re.I,
    ).strip()


def is_conversational_only_utterance(text: str) -> bool:
    """
    True when the utterance is natural conversation/discussion/explanation/casual remark
    rather than an imperative OS/UI command.
    Notice: direct polite imperatives like 'can you open the search bar' or
    'what is on my screen' (screen inspection) return False/actionable cleanly.
    """
    s = re.sub(r"\s+", " ", (text or "").strip())
    if not s:
        return False
    low = _strip_leading_voice_fillers(_strip_leading_voice_fillers(s)).lower()
    if _POLITE_IMPERATIVE_ACTION_RE.match(low) or _POLITE_IMPERATIVE_ACTION_RE.match(s):
        return False
    if _CONVERSATIONAL_QUERY_RE.match(low):
        return True
    # Pure action verbs at start remain commands unless phrased as a question about how/why
    if _PURE_ACTION_PREFIX_RE.match(low) and not s.endswith("?"):
        return False
    if is_casual_greeting_only(low) or is_conversation_done_phrase(low):
        return True
    return bool(s.endswith(("?", "？")))


def classify_voice_utterance(text: str) -> str:
    """
    Classify live spoken/typed input cleanly into:
    - 'noise': silence, filler, Whisper hallucination
    - 'conversation': Q&A, discussion, explanation, casual chat, feedback
    - 'command': actionable desktop, GUI, browser, or OS instruction
    """
    clean = re.sub(r"\s+", " ", (text or "").strip())
    if is_unclear_stt_noise(clean):
        return "noise"
    stripped = _strip_leading_voice_fillers(_strip_leading_voice_fillers(clean))
    if re.search(
        r"\b(?:what(?:'s| is)\s+(?:currently\s+)?(?:on|displayed\s+on)\s+(?:my\s+|the\s+)?screen|"
        r"describe\s+(?:my\s+|the\s+)?screen|what\s+do\s+you\s+see)\b",
        clean,
        re.I,
    ):
        return "command"
    if is_conversational_only_utterance(clean):
        return "conversation"
    if (
        _POLITE_IMPERATIVE_ACTION_RE.match(clean)
        or _POLITE_IMPERATIVE_ACTION_RE.match(stripped)
        or _PURE_ACTION_PREFIX_RE.match(clean)
        or _PURE_ACTION_PREFIX_RE.match(stripped)
    ):
        return "command"
    if re.search(r"\b(?:and\s+then|after\s+that|minimize\s+.+\s+to|snap\s+.+\s+to|on\s+(?:the\s+)?(?:left|right|side)|in\s+(?:chrome|brave|edge|firefox|youtube))\b", clean, re.I):
        return "command"
    return "conversation"


def is_question_or_conversational(user_input: str, reply: str = "") -> bool:
    """
    True when the turn is a question/greeting/conversation (so voice mode waits silently
    for the user's next question/command rather than immediately shutting down or
    asking 'Would you like anything else').
    """
    s = (user_input or "").strip()
    low = s.lower()
    if not s:
        return False
    if "?" in s or "क्या" in s or "कैसे" in s or "कौन" in s or "कब" in s or "कहाँ" in s or "काय" in s or "कसं" in s:
        return True
    if _PURE_ACTION_PREFIX_RE.match(low) or _POLITE_IMPERATIVE_ACTION_RE.match(low):
        # If action explicitly failed or asked user for clarification, wait for follow-up!
        r_low = (reply or "").lower()
        if is_misunderstood_reply(reply) or any(k in r_low for k in ("could not", "couldn't", "which ", "specify", "please tell", "what would you like")):
            return True
        return False
    return True


def is_misunderstood_reply(reply: str) -> bool:
    """True when the assistant/router failed to understand the user's utterance and should ask again."""
    r_low = (reply or "").strip().lower()
    if not r_low:
        return False
    # Partial multi-step execution errors where some steps already ran must not trigger "Didn't Catch That",
    # unless every single clause inside the summary failed to parse.
    if r_low.startswith(("i ran into an issue finishing everything", "my apologies, sir. i ran into an issue")):
        tail = r_low.split(":", 1)[1].strip() if ":" in r_low else ""
        clauses = [c.strip() for c in tail.rstrip(".").split(",") if c.strip()]
        if clauses and any(not c.startswith(("couldn't parse", "could not parse")) for c in clauses):
            return False
    return any(
        k in r_low
        for k in (
            "couldn't parse",
            "could not parse",
            "could not understand",
            "couldn't understand",
            "did not understand",
            "didn't understand",
            "did not get",
            "didn't get",
            "please clarify",
            "could you repeat",
            "please repeat",
            "say that again",
            "not sure what you mean",
        )
    )


def is_casual_greeting_only(text: str) -> bool:
    """True for brief greetings/thanks where appending 'anything else' is unnecessary."""
    low = re.sub(r"[.!?,]+$", "", (text or "").strip().lower())
    return bool(re.match(
        r"^(?:hi+|hello+|hey+|good\s*(?:morning|afternoon|evening|night)|howdy|"
        r"namaste|नमस्ते|नमस्कार|धन्यवाद|thanks?|thank\s+you|शुक्रिया)$",
        low,
    ))


def followup_prompt_for_lang(lang_tag: Optional[str]) -> str:
    """Localized follow-up prompt asked after answering a question."""
    iso = (lang_tag or "en").split("-", 1)[0].lower()
    return {
        "hi": "क्या आपको कुछ और चाहिए?",
        "mr": "तुम्हाला अजून काही हवं आहे का?",
        "es": "¿Necesitas algo más?",
        "fr": "Souhaitez-vous autre chose ?",
        "de": "Möchten Sie noch etwas?",
        "pt": "Gostaria de mais alguma coisa?",
        "it": "Desidera qualcos'altro?",
        "ja": "他に何かお手伝いできることはありますか？",
        "ko": "더 필요한 것이 있으신가요?",
        "zh": "您还需要别的帮助吗？",
        "ar": "هل تريد أي شيء آخر؟",
    }.get(iso, "Would you like anything else?")


def retry_prompt_for_lang(lang_tag: Optional[str], attempt: int) -> str:
    iso = (lang_tag or "en").split("-", 1)[0].lower()
    if iso == "hi":
        return "माफ़ कीजिए, मैं सुन नहीं पाया। कृपया दोबारा बोलिए।" if attempt == 1 else "अभी भी समझ नहीं आया। कृपया फिर से बोलिए।"
    if iso == "mr":
        return "माफ करा, मला ऐकू आलं नाही. कृपया पुन्हा बोला." if attempt == 1 else "अजूनही समजलं नाही. कृपया पुन्हा सांगा."
    if iso == "es":
        return "Disculpa, no te escuché bien. ¿Puedes repetirlo?" if attempt == 1 else "Sigo sin entenderlo. Por favor, dilo otra vez."
    if iso == "fr":
        return "Pardon, je n'ai pas bien entendu. Pouvez-vous répéter ?" if attempt == 1 else "Je n'ai toujours pas compris. Veuillez réessayer."
    if iso == "de":
        return "Entschuldigung, das habe ich nicht verstanden. Bitte wiederholen Sie." if attempt == 1 else "Ich konnte es immer noch nicht hören. Bitte noch einmal."
    return "Sorry, I didn't catch that. Please say that again." if attempt == 1 else "I still didn't get that. Could you please repeat?"


def closing_reply_for_lang(lang_tag: Optional[str]) -> str:
    iso = (lang_tag or "en").split("-", 1)[0].lower()
    return {
        "hi": "ठीक है।",
        "mr": "ठीक आहे.",
        "es": "Muy bien.",
        "fr": "Très bien.",
        "de": "In Ordnung.",
    }.get(iso, "Alright, sir.")


_TRUNCATED_TAIL_RE = re.compile(
    r".*\b(?:and|then|than|after|after\s+that|also|to|for|from|on|in|into|via|using|"
    r"open|search|find|press|click|tap|scrape|extract|make|create|generate|send|share|go|put)$",
    re.I,
)

_WAKE_ONLY_RE = re.compile(
    r"^(?:(?:hey|hi+|hello+|ok(?:ay)?|yo)\s+(?:indra|indira|hindra|intra|endra|andra|"
    r"sutra|supra|suter|shutra|bro+|bruh|brother|neural)|indra|sutra|bhava)[.!?]*$",
    re.I,
)


_PERSO_ARABIC_RE = re.compile(r"[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]")


def contains_perso_arabic_script(text: str) -> bool:
    """Return True when text contains Urdu/Arabic/Persian script characters."""
    return bool(_PERSO_ARABIC_RE.search(text or ""))


def is_likely_truncated_command(text: str) -> bool:
    """Return True when a voice utterance clearly stops mid-command and expects continuation."""
    clean = re.sub(r"[.!?]+$", "", (text or "").strip())
    if not clean:
        return False
    return bool(_TRUNCATED_TAIL_RE.match(clean))


def is_wake_only_phrase(text: str) -> bool:
    """Return True when STT captured only a bare wake phrase without an actual request."""
    clean = re.sub(r"\s+", " ", (text or "").strip())
    return bool(clean and _WAKE_ONLY_RE.match(clean))
