package com.neuralai.agent.ui.components

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.neuralai.agent.data.entities.ChatMessage
import com.neuralai.agent.ui.theme.SutraTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.math.max

data class ChatAttachment(
    val id: String,
    val name: String,
    val mimeType: String,
    val isImage: Boolean,
    val base64Image: String? = null,
    val textSnippet: String? = null
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CommandFeed(
    messages: List<ChatMessage>,
    isProcessing: Boolean,
    currentSpeechText: String,
    isWakeListening: Boolean,
    onSendMessage: (String, List<ChatAttachment>) -> Unit,
    onStopProcessing: () -> Unit,
    onMicClick: () -> Unit,
    modifier: Modifier = Modifier,
    onOpenLiveCamera: (() -> Unit)? = null,
    maxMessagesHeight: Dp = 250.dp
) {
    val colors = SutraTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var inputText by remember { mutableStateOf("") }
    var attachments by remember { mutableStateOf<List<ChatAttachment>>(emptyList()) }
    var showAttachmentSheet by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()

    val cameraPreviewLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.TakePicturePreview()
    ) { bitmap ->
        if (bitmap != null) {
            scope.launch {
                val att = withContext(Dispatchers.IO) { bitmapToAttachment(bitmap) }
                attachments = attachments + att
            }
        }
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            cameraPreviewLauncher.launch(null)
        } else {
            Toast.makeText(context, "Camera permission needed to take a photo", Toast.LENGTH_SHORT).show()
        }
    }

    val galleryLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.GetContent()
    ) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                val att = withContext(Dispatchers.IO) { readAttachmentFromUri(context, uri, forceImage = true) }
                if (att != null) {
                    attachments = attachments + att
                } else {
                    Toast.makeText(context, "Could not load selected photo", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    val fileLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                val att = withContext(Dispatchers.IO) { readAttachmentFromUri(context, uri, forceImage = false) }
                if (att != null) {
                    attachments = attachments + att
                } else {
                    Toast.makeText(context, "Could not read selected file", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    var wasVoicePopulated by remember { mutableStateOf(false) }
    LaunchedEffect(currentSpeechText) {
        if (currentSpeechText.isNotBlank()) {
            inputText = currentSpeechText
            wasVoicePopulated = true
        } else if (wasVoicePopulated) {
            inputText = ""
            wasVoicePopulated = false
        }
    }

    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(messages.lastIndex)
        }
    }

    val dispatchSend = {
        if ((inputText.isNotBlank() || attachments.isNotEmpty()) && !isProcessing) {
            val pending = attachments
            val prompt = inputText
            inputText = ""
            attachments = emptyList()
            onSendMessage(prompt, pending)
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp)
    ) {
        if (messages.isNotEmpty()) {
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = maxMessagesHeight),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(messages) { msg ->
                    MessageBubble(message = msg)
                }
            }

            Spacer(modifier = Modifier.height(8.dp))
        }

        if (attachments.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 6.dp)
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                attachments.forEach { item ->
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.brandSoft,
                        border = BorderStroke(1.dp, colors.brand.copy(alpha = 0.25f))
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Icon(
                                imageVector = if (item.isImage) Icons.Default.Image else Icons.Default.InsertDriveFile,
                                contentDescription = null,
                                tint = colors.brand,
                                modifier = Modifier.size(14.dp)
                            )
                            Text(
                                text = item.name,
                                color = colors.ink,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.widthIn(max = 150.dp)
                            )
                            Icon(
                                imageVector = Icons.Default.Close,
                                contentDescription = "Remove attachment",
                                tint = colors.inkMuted,
                                modifier = Modifier
                                    .size(14.dp)
                                    .clickable {
                                        attachments = attachments.filterNot { it.id == item.id }
                                    }
                            )
                        }
                    }
                }
            }
        }

        // Sutra pill composer bar (matches Desktop bottom composer)
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(26.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
            shadowElevation = if (colors.isDark) 0.dp else 4.dp
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(if (attachments.isNotEmpty()) colors.brandSoft else colors.surfaceAlt)
                        .clickable { showAttachmentSheet = true },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.AttachFile,
                        contentDescription = "Add attachment",
                        tint = if (attachments.isNotEmpty()) colors.brand else colors.inkMuted,
                        modifier = Modifier.size(17.dp)
                    )
                }

                Box(
                    modifier = Modifier.weight(1f),
                    contentAlignment = Alignment.CenterStart
                ) {
                    if (inputText.isEmpty()) {
                        Text(
                            text = "Type a command or message...",
                            color = colors.inkMuted,
                            fontSize = 14.sp
                        )
                    }
                    BasicTextField(
                        value = inputText,
                        onValueChange = { inputText = it },
                        singleLine = true,
                        textStyle = TextStyle(
                            color = colors.ink,
                            fontSize = 14.sp
                        ),
                        cursorBrush = SolidColor(colors.brand),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(
                            onSend = { dispatchSend() }
                        ),
                        modifier = Modifier.fillMaxWidth()
                    )
                }

                // Mic button (soft rose pill when idle, emerald when listening)
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(
                            if (isWakeListening) colors.success.copy(alpha = 0.16f)
                            else colors.danger.copy(alpha = 0.12f)
                        )
                        .clickable { onMicClick() },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = if (isWakeListening) Icons.Default.Mic else Icons.Default.MicOff,
                        contentDescription = if (isWakeListening) "Turn Off Listening" else "Turn On Listening",
                        tint = if (isWakeListening) colors.success else colors.danger,
                        modifier = Modifier.size(17.dp)
                    )
                }

                if (isProcessing) {
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .background(colors.danger.copy(alpha = 0.15f))
                            .clickable { onStopProcessing() },
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.StopCircle,
                            contentDescription = "Stop",
                            tint = colors.danger,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                } else {
                    val canSend = inputText.isNotBlank() || attachments.isNotEmpty()
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .background(if (canSend) colors.brand else colors.success.copy(alpha = 0.15f))
                            .clickable(enabled = canSend) { dispatchSend() },
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.Send,
                            contentDescription = "Send",
                            tint = if (canSend) Color.White else colors.success,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
        }
    }

    if (showAttachmentSheet) {
        ModalBottomSheet(
            onDismissRequest = { showAttachmentSheet = false },
            containerColor = colors.surface,
            contentColor = colors.ink
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp)
                    .padding(bottom = 26.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    text = "Add Attachment",
                    color = colors.ink,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold
                )
                Text(
                    text = "Choose a file, gallery photo, or take a picture to send with your message.",
                    color = colors.inkMuted,
                    fontSize = 12.sp
                )
                Spacer(modifier = Modifier.height(4.dp))

                AttachmentOptionRow(
                    icon = Icons.Default.PhotoCamera,
                    tint = Color(0xFF5B46E8),
                    title = "Click Image (Camera)",
                    subtitle = "Take a photo and attach it to your chat message",
                    onClick = {
                        showAttachmentSheet = false
                        val hasCamPerm = ContextCompat.checkSelfPermission(
                            context,
                            Manifest.permission.CAMERA
                        ) == PackageManager.PERMISSION_GRANTED
                        if (hasCamPerm) {
                            cameraPreviewLauncher.launch(null)
                        } else {
                            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                        }
                    }
                )

                AttachmentOptionRow(
                    icon = Icons.Default.PhotoLibrary,
                    tint = Color(0xFF0F9D74),
                    title = "Photo from Gallery",
                    subtitle = "Pick an image or screenshot from your phone",
                    onClick = {
                        showAttachmentSheet = false
                        galleryLauncher.launch("image/*")
                    }
                )

                AttachmentOptionRow(
                    icon = Icons.Default.Description,
                    tint = Color(0xFFB45309),
                    title = "Add File or Document",
                    subtitle = "Attach PDF, code, text, JSON, CSV, or logs",
                    onClick = {
                        showAttachmentSheet = false
                        fileLauncher.launch(arrayOf("*/*"))
                    }
                )

                if (onOpenLiveCamera != null) {
                    AttachmentOptionRow(
                        icon = Icons.Default.Videocam,
                        tint = Color(0xFF1D4ED8),
                        title = "Live Vision Scanner",
                        subtitle = "Open real-time Sutra optical analysis camera",
                        onClick = {
                            showAttachmentSheet = false
                            onOpenLiveCamera.invoke()
                        }
                    )
                }
            }
        }
    }
}

@Composable
private fun AttachmentOptionRow(
    icon: ImageVector,
    tint: Color,
    title: String,
    subtitle: String,
    onClick: () -> Unit
) {
    val colors = SutraTheme.colors
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.surfaceAlt,
        border = BorderStroke(1.dp, colors.border),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .clickable { onClick() }
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(tint.copy(alpha = 0.14f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(title, color = colors.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                Text(subtitle, color = colors.inkMuted, fontSize = 11.sp)
            }
            Icon(Icons.Default.ChevronRight, contentDescription = null, tint = colors.inkMuted, modifier = Modifier.size(18.dp))
        }
    }
}

private fun bitmapToAttachment(bitmap: Bitmap): ChatAttachment {
    val scaled = scaleBitmap(bitmap, 1280)
    val out = ByteArrayOutputStream()
    scaled.compress(Bitmap.CompressFormat.JPEG, 85, out)
    val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    val ts = System.currentTimeMillis()
    return ChatAttachment(
        id = "cam-$ts",
        name = "camera_${ts % 10000}.jpg",
        mimeType = "image/jpeg",
        isImage = true,
        base64Image = b64
    )
}

private fun scaleBitmap(src: Bitmap, maxDim: Int): Bitmap {
    val largest = max(src.width, src.height)
    if (largest <= maxDim) return src
    val ratio = maxDim.toFloat() / largest.toFloat()
    val w = (src.width * ratio).toInt().coerceAtLeast(1)
    val h = (src.height * ratio).toInt().coerceAtLeast(1)
    return Bitmap.createScaledBitmap(src, w, h, true)
}

private fun readAttachmentFromUri(
    context: Context,
    uri: Uri,
    forceImage: Boolean
): ChatAttachment? {
    return try {
        val resolver = context.contentResolver
        var fileName = uri.lastPathSegment?.substringAfterLast('/') ?: "attachment"
        var fileSize = -1L
        resolver.query(uri, null, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIdx >= 0) {
                    cursor.getString(nameIdx)?.let { fileName = it }
                }
                if (sizeIdx >= 0) {
                    fileSize = cursor.getLong(sizeIdx)
                }
            }
        }

        val mime = resolver.getType(uri) ?: "application/octet-stream"
        val isImg = forceImage || mime.startsWith("image/")
        val id = "${System.currentTimeMillis()}-${fileName.hashCode()}"

        if (isImg) {
            val bitmap = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }
                ?: return null
            val scaled = scaleBitmap(bitmap, 1280)
            val out = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, 85, out)
            val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            ChatAttachment(
                id = id,
                name = fileName,
                mimeType = mime,
                isImage = true,
                base64Image = b64
            )
        } else {
            val ext = fileName.substringAfterLast('.', "").lowercase()
            val textExtensions = setOf(
                "txt", "md", "json", "csv", "py", "kt", "java", "ts", "tsx",
                "js", "jsx", "html", "css", "xml", "yaml", "yml", "log", "sh", "sql", "ini", "cfg"
            )
            val snippet = resolver.openInputStream(uri)?.use { stream ->
                val rawBytes = stream.readBytes()
                if (mime.startsWith("text/") || ext in textExtensions || rawBytes.size <= 32768) {
                    val decoded = rawBytes.toString(Charsets.UTF_8)
                    val printable = decoded.count { it == '\n' || it == '\r' || it == '\t' || it.code in 32..126 }
                    if (decoded.isNotEmpty() && printable.toFloat() / decoded.length >= 0.75f) {
                        decoded.take(6000)
                    } else {
                        "Binary file attached: $fileName ($mime, ${(rawBytes.size / 1024).coerceAtLeast(1)} KB)"
                    }
                } else {
                    val sizeKb = if (fileSize > 0) (fileSize / 1024).coerceAtLeast(1) else (rawBytes.size / 1024).coerceAtLeast(1)
                    "File attached: $fileName ($mime, $sizeKb KB)"
                }
            } ?: "File attached: $fileName ($mime)"

            ChatAttachment(
                id = id,
                name = fileName,
                mimeType = mime,
                isImage = false,
                textSnippet = snippet
            )
        }
    } catch (_: Exception) {
        null
    }
}

@Composable
fun MessageBubble(message: ChatMessage) {
    val colors = SutraTheme.colors
    val isUser = message.sender == "user"
    val isSystem = message.sender == "system"
    val displayText = if (message.text == "System initialized. Neural Agent ready.") {
        "Indra interface initialized. All systems are operational. How may I assist you?"
    } else {
        message.text
    }

    val alignment = if (isUser) Alignment.CenterEnd else Alignment.CenterStart

    Box(
        modifier = Modifier.fillMaxWidth(),
        contentAlignment = alignment
    ) {
        Surface(
            color = when {
                isUser -> colors.brand
                isSystem -> colors.surface
                else -> colors.surface
            },
            border = when {
                isUser -> null
                else -> BorderStroke(1.dp, colors.border)
            },
            shape = RoundedCornerShape(
                topStart = 16.dp,
                topEnd = 16.dp,
                bottomStart = if (isUser) 16.dp else 4.dp,
                bottomEnd = if (isUser) 4.dp else 16.dp
            ),
            shadowElevation = if (!colors.isDark && !isUser) 2.dp else 0.dp,
            modifier = Modifier.widthIn(max = 520.dp)
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 13.dp, vertical = 10.dp),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                if (!isUser) {
                    Box(
                        modifier = Modifier
                            .padding(top = 6.dp)
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(colors.success)
                    )
                }
                Text(
                    text = displayText,
                    color = if (isUser) Color.White else colors.ink,
                    fontSize = 13.sp,
                    fontWeight = if (isUser) FontWeight.Medium else FontWeight.Normal,
                    lineHeight = 19.sp
                )
            }
        }
    }
}
