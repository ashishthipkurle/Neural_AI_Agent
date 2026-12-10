package com.neuralai.agent.core.skills.phone

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.provider.CallLog
import android.provider.ContactsContract
import android.telephony.SmsManager
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.neuralai.agent.services.AccessibilityControlService
import com.neuralai.agent.services.WakeWordService
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.File
import java.util.Locale
import javax.inject.Inject
import javax.inject.Singleton

data class ContactInfo(
    val name: String,
    val phoneNumber: String
)

data class CallLogEntry(
    val number: String,
    val type: String,
    val date: Long,
    val duration: Long
)

@Singleton
class PhoneSkill @Inject constructor(
    @ApplicationContext private val context: Context
) {
    private val pendingScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile
    private var pendingWhatsAppJob: Job? = null

    fun cancelPendingActions() {
        pendingWhatsAppJob?.cancel()
        pendingWhatsAppJob = null
    }

    /**
     * Send an SMS to a given phone number.
     */
    fun sendSMS(number: String, message: String): Boolean {
        return try {
            val smsManager = SmsManager.getDefault()
            smsManager.sendTextMessage(number, null, message, null, null)
            true
        } catch (e: Exception) {
            false
        }
    }

    private fun startActivitySafely(intent: Intent): Boolean {
        return try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            val wakeService = WakeWordService.instance.value
            val accService = AccessibilityControlService.instance.value
            when {
                wakeService != null -> wakeService.startActivity(intent)
                accService != null -> accService.startActivity(intent)
                else -> context.startActivity(intent)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Initiate a phone call. routes through Foreground Service to bypass Android 10 restrictions.
     */
    fun makeCall(number: String): Boolean {
        val intent = Intent(Intent.ACTION_CALL, Uri.parse("tel:$number"))
        return startActivitySafely(intent)
    }

    /**
     * Resolves a contact name to a WhatsApp-ready number and sends [message] end-to-end.
     * Uses WhatsApp profile JID / Contacts phone lookup first, falling back to WhatsApp UI Search.
     */
    suspend fun sendWhatsAppMessage(contactQuery: String, message: String): String {
        val cleanContact = contactQuery.trim()
        val cleanMsg = message.trim()
        if (cleanContact.isBlank()) {
            return "Could not tell which WhatsApp contact to message."
        }

        val accService = AccessibilityControlService.instance.value
        val directDigits = cleanContact.replace(Regex("[^0-9]"), "")
        val resolved = when {
            directDigits.length >= 7 && cleanContact.all { it.isDigit() || it == '+' || it == ' ' || it == '-' } -> {
                ContactInfo(cleanContact, normalizeWhatsAppDigits(cleanContact))
            }
            hasContactsPermission() -> resolveWhatsAppContact(cleanContact)
            else -> null
        }

        if (resolved != null && resolved.phoneNumber.length >= 7) {
            val encodedMsg = if (cleanMsg.isNotBlank()) "&text=${Uri.encode(cleanMsg)}" else ""
            val intent = Intent(Intent.ACTION_VIEW).apply {
                data = Uri.parse("whatsapp://send?phone=${resolved.phoneNumber}$encodedMsg")
                setPackage("com.whatsapp")
            }
            if (startActivitySafely(intent)) {
                delay(1700L)
                if (cleanMsg.isBlank()) {
                    return "Opened ${resolved.name}'s WhatsApp chat. Tell me what message to send."
                }
                if (accService != null) {
                    val sent = tryClickWhatsAppSend(accService, attempts = 5)
                    if (sent) {
                        return "Sent \"$cleanMsg\" to ${resolved.name} on WhatsApp."
                    }
                    // If WhatsApp landed on "Send to..." picker (e.g. number unverified/unformatted), fall back to UI search
                    if (sendViaWhatsAppUiSearch(accService, resolved.name, cleanMsg, launchFirst = false)) {
                        return "Sent \"$cleanMsg\" to ${resolved.name} on WhatsApp."
                    }
                    return "Opened ${resolved.name}'s WhatsApp chat with message ready, but could not press Send."
                }
                return "Opened ${resolved.name}'s WhatsApp chat. Enable Accessibility Service to tap Send automatically."
            }
        }

        // Fallback when contact wasn't resolved by number: drive WhatsApp Search -> Contact Row -> Type -> Send
        if (accService == null) {
            return if (!hasContactsPermission()) {
                "⚠️ Contacts permission or Accessibility Service is required to find \"$cleanContact\" on WhatsApp."
            } else {
                "Could not find \"$cleanContact\" in contacts, and Accessibility Service is disabled."
            }
        }

        return if (sendViaWhatsAppUiSearch(accService, cleanContact, cleanMsg, launchFirst = true)) {
            if (cleanMsg.isBlank()) {
                "Opened $cleanContact's WhatsApp chat. Tell me what message to send."
            } else {
                "Sent \"$cleanMsg\" to $cleanContact on WhatsApp."
            }
        } else {
            "Could not find \"$cleanContact\" on WhatsApp."
        }
    }

    /**
     * Shares and sends a real PDF/document file to [contactQuery] via WhatsApp using FileProvider.
     */
    suspend fun sendWhatsAppFile(contactQuery: String, file: File, caption: String = ""): String {
        if (!file.exists() || file.length() <= 0L) {
            return "Could not send PDF because the file does not exist."
        }
        val cleanContact = contactQuery.trim()
        val contentUri = try {
            FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        } catch (e: Exception) {
            return "Could not prepare PDF file URI: ${e.message}"
        }

        val directDigits = cleanContact.replace(Regex("[^0-9]"), "")
        val resolved = when {
            cleanContact.isBlank() -> null
            directDigits.length >= 7 && cleanContact.all { it.isDigit() || it == '+' || it == ' ' || it == '-' } ->
                ContactInfo(cleanContact, normalizeWhatsAppDigits(cleanContact))
            hasContactsPermission() -> resolveWhatsAppContact(cleanContact)
            else -> null
        }

        val mime = if (file.extension.equals("pdf", ignoreCase = true)) "application/pdf" else "*/*"
        val shareIntent = Intent(Intent.ACTION_SEND).apply {
            type = mime
            setPackage("com.whatsapp")
            putExtra(Intent.EXTRA_STREAM, contentUri)
            if (caption.isNotBlank()) {
                putExtra(Intent.EXTRA_TEXT, caption)
            }
            if (resolved != null && resolved.phoneNumber.length >= 7) {
                putExtra("jid", "${resolved.phoneNumber}@s.whatsapp.net")
            }
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        if (!startActivitySafely(shareIntent)) {
            return "Could not open WhatsApp to send ${file.name}."
        }
        delay(1750L)

        val accService = AccessibilityControlService.instance.value
        val displayTarget = resolved?.name?.ifBlank { cleanContact } ?: cleanContact.ifBlank { "WhatsApp contact" }
        if (accService == null) {
            return "Opened WhatsApp with ${file.name}. Enable Accessibility Service to select $displayTarget and send automatically."
        }

        // If WhatsApp landed on the "Send to..." contact picker instead of jumping via jid directly, search & select contact
        val onPicker = accService.tapElementById("com.whatsapp:id/menuitem_search") ||
            accService.tapElementById("com.whatsapp:id/search_bar") ||
            accService.tapElementById("com.whatsapp:id/my_search_bar")
        if (onPicker && cleanContact.isNotBlank()) {
            delay(650L)
            val typedContact = accService.findEditableAndType(null, resolved?.name ?: cleanContact)
            if (typedContact) {
                delay(1200L)
                accService.tapListItem(resolved?.name ?: cleanContact)
                delay(700L)
                tryClickWhatsAppSend(accService, attempts = 3)
                delay(900L)
            }
        }

        val sentFinal = tryClickWhatsAppSend(accService, attempts = 5)
        return if (sentFinal) {
            "Sent PDF \"${file.name}\" to $displayTarget on WhatsApp."
        } else {
            "Attached ${file.name} in WhatsApp for $displayTarget; tap Send if prompted."
        }
    }

    private suspend fun tryClickWhatsAppSend(accService: AccessibilityControlService, attempts: Int): Boolean {
        for (i in 0 until attempts) {
            if (accService.tapElementById("com.whatsapp:id/send") || accService.tapElement("Send")) {
                return true
            }
            delay(550L)
        }
        return false
    }

    private suspend fun sendViaWhatsAppUiSearch(
        accService: AccessibilityControlService,
        contactName: String,
        message: String,
        launchFirst: Boolean
    ): Boolean {
        if (launchFirst) {
            val launchIntent = context.packageManager.getLaunchIntentForPackage("com.whatsapp")
                ?: return false
            if (!startActivitySafely(launchIntent)) return false
            delay(1700L)
        }

        val tappedSearch = accService.tapElementById("com.whatsapp:id/menuitem_search") ||
            accService.tapElementById("com.whatsapp:id/search_bar") ||
            accService.tapElementById("com.whatsapp:id/my_search_bar") ||
            accService.tapElement("Search") ||
            accService.tapElementContains("Search")
        if (!tappedSearch) return false

        delay(800L)
        if (!accService.findEditableAndType(null, contactName)) {
            return false
        }
        delay(1300L)

        if (!accService.tapListItem(contactName)) {
            return false
        }
        delay(1000L)

        if (message.isBlank()) {
            return true
        }
        if (!accService.findEditableAndType("Message", message)) {
            accService.typeText(message)
        }
        delay(500L)
        return tryClickWhatsAppSend(accService, attempts = 3)
    }

    private fun hasContactsPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_CONTACTS
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun resolveWhatsAppContact(query: String): ContactInfo? {
        // 1. Prefer verified WhatsApp profile JID from Android ContactsContract.Data (includes exact country code)
        try {
            context.contentResolver.query(
                ContactsContract.Data.CONTENT_URI,
                arrayOf(ContactsContract.Data.DISPLAY_NAME, ContactsContract.Data.DATA1),
                "${ContactsContract.Data.MIMETYPE} = ? AND ${ContactsContract.Data.DISPLAY_NAME} LIKE ?",
                arrayOf("vnd.android.cursor.item/vnd.com.whatsapp.profile", "%$query%"),
                null
            )?.use { c ->
                val nameIdx = c.getColumnIndex(ContactsContract.Data.DISPLAY_NAME)
                val dataIdx = c.getColumnIndex(ContactsContract.Data.DATA1)
                val waMatches = mutableListOf<ContactInfo>()
                while (c.moveToNext()) {
                    val name = c.getString(nameIdx)?.trim() ?: ""
                    val jid = c.getString(dataIdx) ?: ""
                    val digits = jid.substringBefore("@").replace(Regex("[^0-9]"), "")
                    if (digits.length >= 7) {
                        waMatches.add(ContactInfo(name.ifBlank { query }, digits))
                    }
                }
                bestContactMatch(query, waMatches)?.let { return it }
            }
        } catch (_: Exception) {
        }

        // 2. Fall back to standard phone contacts + country calling code normalization
        val matches = readContacts(query)
        val best = bestContactMatch(query, matches) ?: return null
        val waDigits = normalizeWhatsAppDigits(best.phoneNumber)
        return best.copy(phoneNumber = waDigits)
    }

    private fun bestContactMatch(query: String, candidates: List<ContactInfo>): ContactInfo? {
        if (candidates.isEmpty()) return null
        val q = query.lowercase().trim()
        return candidates.firstOrNull { it.name.lowercase().trim() == q }
            ?: candidates.firstOrNull { it.name.lowercase().trim().startsWith("$q ") }
            ?: candidates.first()
    }

    private fun normalizeWhatsAppDigits(rawPhone: String): String {
        val trimmed = rawPhone.trim()
        val hasPlus = trimmed.startsWith("+")
        val digits = trimmed.replace(Regex("[^0-9]"), "")
        if (hasPlus || digits.length > 11) {
            return digits
        }
        val cc = getDefaultCallingCode()
        if (cc.isBlank()) return digits
        return when {
            digits.length == 11 && digits.startsWith("0") -> cc + digits.drop(1)
            digits.length == 10 -> cc + digits
            else -> digits
        }
    }

    private fun getDefaultCallingCode(): String {
        val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
        val iso = listOfNotNull(
            tm?.networkCountryIso?.takeIf { it.isNotBlank() },
            tm?.simCountryIso?.takeIf { it.isNotBlank() },
            Locale.getDefault().country.takeIf { it.isNotBlank() }
        ).firstOrNull()?.lowercase(Locale.ROOT) ?: ""

        return when (iso) {
            "in" -> "91"
            "us", "ca" -> "1"
            "gb", "uk" -> "44"
            "au" -> "61"
            "ae" -> "971"
            "sg" -> "65"
            else -> ""
        }
    }

    /**
     * Open WhatsApp directly to a specific contact with an optional pre-filled message.
     */
    fun openWhatsAppChat(phoneNumber: String, message: String): Boolean {
        val cleanNumber = normalizeWhatsAppDigits(phoneNumber)
        if (cleanNumber.length < 7) return false
        return try {
            val intent = Intent(Intent.ACTION_VIEW).apply {
                data = Uri.parse("whatsapp://send?phone=$cleanNumber&text=${Uri.encode(message)}")
                setPackage("com.whatsapp")
            }
            if (!startActivitySafely(intent)) return false

            val accService = AccessibilityControlService.instance.value
            pendingWhatsAppJob?.cancel()
            pendingWhatsAppJob = pendingScope.launch {
                delay(1600)
                for (i in 0 until 3) {
                    if (!isActive) break
                    val tapped = accService?.let {
                        it.tapElementById("com.whatsapp:id/send") || it.tapElement("Send")
                    } == true
                    if (tapped) break
                    delay(900)
                }
            }
            true
        } catch (e: Exception) {
            false
        }
    }

    /**
     * Search contacts by name query.
     */
    fun readContacts(query: String): List<ContactInfo> {
        val contacts = mutableListOf<ContactInfo>()
        val cursor: Cursor? = context.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            arrayOf(
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                ContactsContract.CommonDataKinds.Phone.NUMBER
            ),
            "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?",
            arrayOf("%$query%"),
            null
        )

        cursor?.use {
            val nameIdx = it.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)
            val numberIdx = it.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER)
            while (it.moveToNext()) {
                contacts.add(
                    ContactInfo(
                        name = it.getString(nameIdx) ?: "",
                        phoneNumber = it.getString(numberIdx) ?: ""
                    )
                )
            }
        }
        return contacts
    }

    /**
     * Get the most recent call log entries.
     */
    fun getRecentCalls(limit: Int = 10): List<CallLogEntry> {
        val calls = mutableListOf<CallLogEntry>()
        val cursor: Cursor? = context.contentResolver.query(
            CallLog.Calls.CONTENT_URI,
            arrayOf(
                CallLog.Calls.NUMBER,
                CallLog.Calls.TYPE,
                CallLog.Calls.DATE,
                CallLog.Calls.DURATION
            ),
            null, null,
            "${CallLog.Calls.DATE} DESC"
        )

        cursor?.use {
            val numberIdx = it.getColumnIndex(CallLog.Calls.NUMBER)
            val typeIdx = it.getColumnIndex(CallLog.Calls.TYPE)
            val dateIdx = it.getColumnIndex(CallLog.Calls.DATE)
            val durationIdx = it.getColumnIndex(CallLog.Calls.DURATION)
            
            var count = 0
            while (it.moveToNext() && count < limit) {
                val typeInt = it.getInt(typeIdx)
                val typeStr = when (typeInt) {
                    CallLog.Calls.INCOMING_TYPE -> "Incoming"
                    CallLog.Calls.OUTGOING_TYPE -> "Outgoing"
                    CallLog.Calls.MISSED_TYPE -> "Missed"
                    else -> "Unknown"
                }
                calls.add(
                    CallLogEntry(
                        number = it.getString(numberIdx) ?: "",
                        type = typeStr,
                        date = it.getLong(dateIdx),
                        duration = it.getLong(durationIdx)
                    )
                )
                count++
            }
        }
        return calls
    }
}
