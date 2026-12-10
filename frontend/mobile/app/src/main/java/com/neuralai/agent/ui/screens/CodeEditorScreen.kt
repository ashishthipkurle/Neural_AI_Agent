package com.neuralai.agent.ui.screens

import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.NoteAdd
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.neuralai.agent.ui.CodeEditorViewModel
import com.neuralai.agent.ui.FileItem
import com.neuralai.agent.ui.theme.SutraTheme

@Composable
fun CodeEditorScreen(
    viewModel: CodeEditorViewModel = hiltViewModel()
) {
    val colors = SutraTheme.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current

    val ideBg = colors.background
    val idePanel = colors.surface
    val idePanelAlt = colors.surfaceAlt
    val ideHeader = colors.surface
    val ideBorder = colors.border
    val ideText = colors.ink
    val ideDimText = colors.inkMuted
    val ideAccent = colors.brand
    val ideGreen = colors.success

    val projectName by viewModel.projectName
    val fileTree by viewModel.fileTree
    val selectedFileUri by viewModel.selectedFileUri
    val selectedFileName by viewModel.selectedFileName
    val fileContent by viewModel.fileContent
    val isEdited by viewModel.isEdited
    val isAgentLoading by viewModel.isAgentLoading
    val agentMode by viewModel.agentMode
    val pendingPatch by viewModel.pendingPatch

    var showExplorer by remember { mutableStateOf(true) }
    var showTerminal by remember { mutableStateOf(false) }
    var showAgent by remember { mutableStateOf(true) }
    var explorerSearch by remember { mutableStateOf("") }
    var terminalInput by remember { mutableStateOf("") }
    var agentInput by remember { mutableStateOf("") }
    var showCreateDialog by remember { mutableStateOf(false) }
    var createDialogType by remember { mutableStateOf("file") }
    var createDialogName by remember { mutableStateOf("") }

    val agentListState = rememberLazyListState()

    val folderPickerLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocumentTree()
    ) { uri -> uri?.let { viewModel.openFolder(it) } }

    LaunchedEffect(viewModel.agentMessages.size) {
        if (viewModel.agentMessages.isNotEmpty()) {
            agentListState.animateScrollToItem(viewModel.agentMessages.size - 1)
        }
    }

    if (showCreateDialog) {
        AlertDialog(
            onDismissRequest = { showCreateDialog = false },
            containerColor = idePanel,
            title = {
                Text(
                    if (createDialogType == "file") "New File" else "New Folder",
                    color = ideText,
                    fontWeight = FontWeight.SemiBold
                )
            },
            text = {
                BasicTextField(
                    value = createDialogName,
                    onValueChange = { createDialogName = it },
                    singleLine = true,
                    textStyle = TextStyle(color = ideText, fontFamily = FontFamily.Monospace, fontSize = 14.sp),
                    cursorBrush = SolidColor(ideAccent),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(idePanelAlt)
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    decorationBox = { inner ->
                        if (createDialogName.isEmpty()) {
                            Text("e.g. app.py or src/main.kt", color = ideDimText, fontFamily = FontFamily.Monospace, fontSize = 13.sp)
                        }
                        inner()
                    }
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    if (createDialogName.isNotBlank()) {
                        if (createDialogType == "file") viewModel.createFile(viewModel.projectUri.value, createDialogName.trim())
                        else viewModel.createFolder(viewModel.projectUri.value, createDialogName.trim())
                        createDialogName = ""
                        showCreateDialog = false
                    }
                }) { Text("Create", color = ideAccent, fontWeight = FontWeight.SemiBold) }
            },
            dismissButton = {
                TextButton(onClick = { showCreateDialog = false }) { Text("Cancel", color = ideDimText) }
            }
        )
    }

    Column(modifier = Modifier.fillMaxSize().background(ideBg)) {
        // Desktop CustomTitleBar-parity Sutra Code Top Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(ideHeader)
                .padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            // Left: Panel toggles matching Desktop ActivityRail / TitleBar
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                IdeToggleIcon(
                    active = showExplorer,
                    accent = ideAccent,
                    icon = Icons.Filled.Folder,
                    contentDescription = "Explorer",
                    onClick = { showExplorer = !showExplorer }
                )
                IdeToggleIcon(
                    active = showTerminal,
                    accent = ideGreen,
                    icon = Icons.Filled.Terminal,
                    contentDescription = "Terminal",
                    onClick = { showTerminal = !showTerminal }
                )
                IdeToggleIcon(
                    active = showAgent,
                    accent = ideAccent,
                    icon = Icons.Filled.AutoAwesome,
                    contentDescription = "Shilpi AI",
                    onClick = { showAgent = !showAgent }
                )
                Spacer(modifier = Modifier.width(4.dp))
                Surface(shape = RoundedCornerShape(8.dp), color = colors.brandSoft) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(Icons.Filled.Code, null, tint = ideAccent, modifier = Modifier.size(13.dp))
                        Text("Sutra Code", color = ideText, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                    }
                }
                if (selectedFileName.isNotBlank()) {
                    Text(
                        text = "$projectName / $selectedFileName",
                        color = ideDimText,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = 220.dp).padding(start = 6.dp)
                    )
                }
            }

            // Right: Save, Format, Run shell, Open Folder
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (selectedFileUri != null) {
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = if (isEdited) ideAccent else idePanelAlt,
                        border = BorderStroke(1.dp, if (isEdited) ideAccent else ideBorder),
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { viewModel.saveCurrentFile() }
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Icon(Icons.Filled.Save, null, tint = if (isEdited) Color.White else ideDimText, modifier = Modifier.size(13.dp))
                            Text(if (isEdited) "Save*" else "Saved", color = if (isEdited) Color.White else ideDimText, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                        }
                    }

                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = idePanelAlt,
                        border = BorderStroke(1.dp, ideBorder),
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable {
                                viewModel.formatCurrentFile()
                                clipboard.setText(AnnotatedString(fileContent))
                                Toast.makeText(context, "Formatted & copied file", Toast.LENGTH_SHORT).show()
                            }
                    ) {
                        Icon(Icons.Filled.ContentCopy, "Copy", tint = ideDimText, modifier = Modifier.padding(6.dp).size(13.dp))
                    }
                }

                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = idePanelAlt,
                    border = BorderStroke(1.dp, ideBorder),
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable { folderPickerLauncher.launch(null) }
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(Icons.Filled.FolderOpen, null, tint = ideAccent, modifier = Modifier.size(13.dp))
                        Text("Open", color = ideText, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }

        Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(ideBorder))

        // Main 3-Pane IDE Workbench
        Row(modifier = Modifier.weight(1f)) {
            // 1. Left Explorer + Filter Sidebar
            AnimatedVisibility(visible = showExplorer) {
                Row {
                    Column(
                        modifier = Modifier.width(176.dp).fillMaxHeight().background(idePanel)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                projectName.uppercase(),
                                color = ideDimText,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                                letterSpacing = 0.8.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f)
                            )
                            IconButton(
                                onClick = { createDialogType = "file"; createDialogName = ""; showCreateDialog = true },
                                modifier = Modifier.size(22.dp)
                            ) {
                                Icon(Icons.AutoMirrored.Filled.NoteAdd, "New File", tint = ideDimText, modifier = Modifier.size(13.dp))
                            }
                            IconButton(
                                onClick = { createDialogType = "folder"; createDialogName = ""; showCreateDialog = true },
                                modifier = Modifier.size(22.dp)
                            ) {
                                Icon(Icons.Filled.CreateNewFolder, "New Folder", tint = ideDimText, modifier = Modifier.size(13.dp))
                            }
                        }

                        // Workspace Search Input
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = idePanelAlt,
                            border = BorderStroke(1.dp, ideBorder),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 8.dp)
                                .padding(bottom = 6.dp)
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp)
                            ) {
                                Icon(Icons.Filled.Search, null, tint = ideDimText, modifier = Modifier.size(12.dp))
                                Box(modifier = Modifier.weight(1f)) {
                                    if (explorerSearch.isEmpty()) {
                                        Text("Filter files...", color = ideDimText, fontSize = 10.sp)
                                    }
                                    BasicTextField(
                                        value = explorerSearch,
                                        onValueChange = { explorerSearch = it },
                                        singleLine = true,
                                        textStyle = TextStyle(color = ideText, fontSize = 11.sp),
                                        cursorBrush = SolidColor(ideAccent),
                                        modifier = Modifier.fillMaxWidth()
                                    )
                                }
                            }
                        }

                        if (viewModel.projectUri.value == null) {
                            Box(modifier = Modifier.fillMaxSize().padding(14.dp), contentAlignment = Alignment.Center) {
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    Text("No folder open", color = ideDimText, fontSize = 11.sp)
                                    Spacer(modifier = Modifier.height(8.dp))
                                    Button(
                                        onClick = { folderPickerLauncher.launch(null) },
                                        colors = ButtonDefaults.buttonColors(containerColor = ideAccent, contentColor = Color.White),
                                        shape = RoundedCornerShape(10.dp),
                                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)
                                    ) {
                                        Text("Open Folder", fontSize = 11.sp)
                                    }
                                }
                            }
                        } else if (fileTree.isEmpty()) {
                            Box(modifier = Modifier.fillMaxSize().padding(12.dp), contentAlignment = Alignment.Center) {
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(6.dp)
                                ) {
                                    Text("Empty project", color = ideDimText, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                                    Button(
                                        onClick = { viewModel.scaffoldStarterFiles() },
                                        colors = ButtonDefaults.buttonColors(containerColor = ideAccent, contentColor = Color.White),
                                        shape = RoundedCornerShape(9.dp),
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 5.dp)
                                    ) {
                                        Text("Create Starter", fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                        } else {
                            val flat = remember(fileTree, explorerSearch) {
                                val all = flattenTree(fileTree)
                                if (explorerSearch.isBlank()) all
                                else all.filter { it.name.contains(explorerSearch, ignoreCase = true) }
                            }
                            LazyColumn(modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 8.dp)) {
                                items(flat) { item ->
                                    FileTreeRow(
                                        item = item,
                                        isSelected = item.uri == selectedFileUri,
                                        onToggle = { viewModel.toggleExpand(it) },
                                        onClick = { if (!it.isFolder && it.uri != null) viewModel.readFile(it.uri, it.name) }
                                    )
                                }
                            }
                        }
                    }
                    Box(modifier = Modifier.fillMaxHeight().width(1.dp).background(ideBorder))
                }
            }

            // 2. Center Code Editor + Patch Review Banner + Status Bar
            Column(modifier = Modifier.weight(1f).background(colors.codeSurface)) {
                if (viewModel.openTabs.isNotEmpty()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(idePanelAlt)
                            .horizontalScroll(rememberScrollState()),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        viewModel.openTabs.forEach { tab ->
                            val isActive = tab.uri == selectedFileUri
                            val isTabEdited = if (isActive) isEdited else tab.isEdited
                            Row(
                                modifier = Modifier
                                    .padding(end = 1.dp)
                                    .background(if (isActive) colors.codeSurface else idePanelAlt)
                                    .clickable { viewModel.selectTab(tab.uri) }
                                    .padding(start = 10.dp, end = 6.dp, top = 7.dp, bottom = 7.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    "${if (isTabEdited) "● " else ""}${tab.name}",
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 11.sp,
                                    fontWeight = if (isActive) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (isTabEdited) colors.warning else if (isActive) ideAccent else ideDimText
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                IconButton(
                                    onClick = { viewModel.closeTab(tab.uri) },
                                    modifier = Modifier.size(16.dp)
                                ) {
                                    Icon(Icons.Filled.Close, "Close", tint = ideDimText, modifier = Modifier.size(12.dp))
                                }
                            }
                        }
                    }
                    Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(ideBorder))
                }

                // Desktop-parity Pending Patch Accept/Revert bar when Shilpi modifies a file
                if (pendingPatch != null) {
                    val patch = pendingPatch!!
                    Surface(
                        color = colors.brandSoft,
                        border = BorderStroke(1.dp, ideAccent.copy(alpha = 0.25f)),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                "Pending AI edit on ${patch.fileName}",
                                color = ideAccent,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Surface(
                                    shape = RoundedCornerShape(7.dp),
                                    color = colors.success,
                                    modifier = Modifier.clip(RoundedCornerShape(7.dp)).clickable { viewModel.acceptPendingPatch() }
                                ) {
                                    Text("Keep", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp))
                                }
                                Surface(
                                    shape = RoundedCornerShape(7.dp),
                                    color = colors.danger,
                                    modifier = Modifier.clip(RoundedCornerShape(7.dp)).clickable { viewModel.revertPendingPatch() }
                                ) {
                                    Text("Undo", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp))
                                }
                            }
                        }
                    }
                }

                val lines = fileContent.lines()
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .verticalScroll(rememberScrollState())
                        .horizontalScroll(rememberScrollState())
                        .background(colors.codeSurface)
                        .padding(vertical = 6.dp)
                ) {
                    Column(modifier = Modifier.padding(horizontal = 8.dp).widthIn(min = 28.dp), horizontalAlignment = Alignment.End) {
                        lines.forEachIndexed { i, _ ->
                            Text("${i + 1}", color = ideDimText.copy(alpha = 0.6f), fontFamily = FontFamily.Monospace, fontSize = 11.sp, lineHeight = 17.sp)
                        }
                    }
                    Box(modifier = Modifier.width(1.dp).height((lines.size * 17).dp).background(ideBorder))
                    BasicTextField(
                        value = fileContent,
                        onValueChange = { viewModel.fileContent.value = it; viewModel.isEdited.value = true },
                        textStyle = TextStyle(color = ideText, fontFamily = FontFamily.Monospace, fontSize = 11.sp, lineHeight = 17.sp),
                        cursorBrush = SolidColor(ideAccent),
                        modifier = Modifier.padding(start = 10.dp, end = 16.dp).widthIn(min = 320.dp)
                    )
                }

                // Desktop StatusBar replica
                Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(ideBorder))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(idePanelAlt)
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        "${selectedFileName.substringAfterLast('.', "txt").uppercase()} · ${lines.size} lines",
                        color = ideDimText,
                        fontSize = 10.sp,
                        fontFamily = FontFamily.Monospace
                    )
                    Text(
                        viewModel.activeModelBadge,
                        color = ideAccent,
                        fontSize = 10.sp,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }

            // 3. Desktop-parity Right Shilpi Agent Panel
            AnimatedVisibility(visible = showAgent) {
                Row {
                    Box(modifier = Modifier.fillMaxHeight().width(1.dp).background(ideBorder))
                    Column(
                        modifier = Modifier.width(248.dp).fillMaxHeight().background(idePanel)
                    ) {
                        // Header + New Chat button
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(ideGreen))
                                Text("Shilpi", color = ideText, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                Surface(shape = RoundedCornerShape(7.dp), color = colors.brandSoft) {
                                    Text(
                                        if (isAgentLoading) "Running" else "Ready",
                                        color = ideAccent,
                                        fontSize = 9.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                                    )
                                }
                            }
                            Surface(
                                shape = RoundedCornerShape(7.dp),
                                color = idePanelAlt,
                                border = BorderStroke(1.dp, ideBorder),
                                modifier = Modifier.clip(RoundedCornerShape(7.dp)).clickable { viewModel.startFreshAgentChat() }
                            ) {
                                Icon(Icons.Filled.AddComment, "New Shilpi Chat", tint = ideDimText, modifier = Modifier.padding(5.dp).size(13.dp))
                            }
                        }

                        // Agent / Plan / Ask Mode Selector Strip
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 10.dp)
                                .padding(bottom = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            listOf("Agent", "Plan", "Ask").forEach { mode ->
                                val selected = agentMode == mode
                                Surface(
                                    shape = RoundedCornerShape(8.dp),
                                    color = if (selected) ideAccent else idePanelAlt,
                                    border = BorderStroke(1.dp, if (selected) ideAccent else ideBorder),
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable { viewModel.agentMode.value = mode }
                                ) {
                                    Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(vertical = 4.dp)) {
                                        Text(
                                            mode,
                                            color = if (selected) Color.White else ideDimText,
                                            fontSize = 10.sp,
                                            fontWeight = FontWeight.SemiBold
                                        )
                                    }
                                }
                            }
                        }

                        Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(ideBorder))

                        LazyColumn(
                            state = agentListState,
                            modifier = Modifier.weight(1f).padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(viewModel.agentMessages) { msg ->
                                val isUser = msg.role == "user"
                                Column(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalAlignment = if (isUser) Alignment.End else Alignment.Start
                                ) {
                                    Surface(
                                        color = if (isUser) ideAccent else idePanelAlt,
                                        border = if (isUser) null else BorderStroke(1.dp, ideBorder),
                                        shape = RoundedCornerShape(12.dp),
                                        modifier = Modifier.widthIn(max = 228.dp)
                                    ) {
                                        Text(
                                            msg.text,
                                            color = if (isUser) Color.White else ideText,
                                            fontSize = 11.sp,
                                            lineHeight = 16.sp,
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp)
                                        )
                                    }
                                }
                            }

                            if (isAgentLoading) {
                                item {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        CircularProgressIndicator(modifier = Modifier.size(12.dp), color = ideAccent, strokeWidth = 1.5.dp)
                                        Text("Shilpi ($agentMode) is thinking...", color = ideDimText, fontSize = 10.sp)
                                    }
                                }
                            }
                        }

                        // Quick Prompt Chips
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 8.dp)
                                .padding(bottom = 4.dp)
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            listOf("Explain file", "Refactor", "Fix bugs", "Create calculator").forEach { chip ->
                                Surface(
                                    shape = RoundedCornerShape(8.dp),
                                    color = idePanelAlt,
                                    border = BorderStroke(1.dp, ideBorder),
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable(enabled = !isAgentLoading) { viewModel.sendAgentMessage(chip) }
                                ) {
                                    Text(chip, color = ideDimText, fontSize = 10.sp, modifier = Modifier.padding(horizontal = 7.dp, vertical = 4.dp))
                                }
                            }
                        }

                        Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(ideBorder))

                        Row(
                            modifier = Modifier.fillMaxWidth().padding(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Surface(
                                modifier = Modifier.weight(1f),
                                shape = RoundedCornerShape(14.dp),
                                color = idePanelAlt,
                                border = BorderStroke(1.dp, ideBorder)
                            ) {
                                BasicTextField(
                                    value = agentInput,
                                    onValueChange = { agentInput = it },
                                    singleLine = true,
                                    textStyle = TextStyle(color = ideText, fontSize = 12.sp),
                                    cursorBrush = SolidColor(ideAccent),
                                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                                    keyboardActions = KeyboardActions(onSend = {
                                        if (agentInput.isNotBlank() && !isAgentLoading) {
                                            viewModel.sendAgentMessage(agentInput)
                                            agentInput = ""
                                        }
                                    }),
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                    decorationBox = { inner ->
                                        if (agentInput.isEmpty()) {
                                            Text("Ask Shilpi ($agentMode)...", color = ideDimText, fontSize = 11.sp)
                                        }
                                        inner()
                                    }
                                )
                            }
                            Spacer(modifier = Modifier.width(6.dp))
                            Box(
                                modifier = Modifier
                                    .size(32.dp)
                                    .clip(CircleShape)
                                    .background(if (agentInput.isNotBlank() && !isAgentLoading) ideAccent else idePanelAlt)
                                    .clickable(enabled = agentInput.isNotBlank() && !isAgentLoading) {
                                        viewModel.sendAgentMessage(agentInput)
                                        agentInput = ""
                                    },
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(
                                    Icons.AutoMirrored.Filled.Send,
                                    "Send",
                                    tint = if (agentInput.isNotBlank() && !isAgentLoading) Color.White else ideDimText,
                                    modifier = Modifier.size(14.dp)
                                )
                            }
                        }
                    }
                }
            }
        }

        // Terminal Drawer
        AnimatedVisibility(visible = showTerminal) {
            Column(
                modifier = Modifier.fillMaxWidth().height(132.dp).background(idePanel)
            ) {
                Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(ideBorder))
                Row(
                    modifier = Modifier.fillMaxWidth().background(idePanelAlt).padding(horizontal = 12.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text("Terminal", color = ideText, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    Text("sh", color = ideGreen, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
                }
                Box(
                    modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).verticalScroll(rememberScrollState())
                ) {
                    Text(viewModel.terminalLines.joinToString("\n"), color = ideText, fontFamily = FontFamily.Monospace, fontSize = 11.sp, lineHeight = 15.sp)
                }
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("$ ", color = ideAccent, fontFamily = FontFamily.Monospace, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    BasicTextField(
                        value = terminalInput,
                        onValueChange = { terminalInput = it },
                        singleLine = true,
                        textStyle = TextStyle(color = ideText, fontFamily = FontFamily.Monospace, fontSize = 11.sp),
                        cursorBrush = SolidColor(ideAccent),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                        keyboardActions = KeyboardActions(onDone = {
                            if (terminalInput.isNotBlank()) { viewModel.executeTerminalCommand(terminalInput); terminalInput = "" }
                        }),
                        modifier = Modifier.weight(1f).padding(start = 4.dp),
                        decorationBox = { inner ->
                            if (terminalInput.isEmpty()) Text("ls, pwd, cat main.py...", color = ideDimText, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
                            inner()
                        }
                    )
                }
            }
        }
    }
}

@Composable
private fun IdeToggleIcon(
    active: Boolean,
    accent: Color,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    contentDescription: String,
    onClick: () -> Unit
) {
    val colors = SutraTheme.colors
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = if (active) accent.copy(alpha = 0.14f) else Color.Transparent,
        modifier = Modifier
            .size(28.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable { onClick() }
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription, tint = if (active) accent else colors.inkMuted, modifier = Modifier.size(16.dp))
        }
    }
}

private fun flattenTree(items: List<FileItem>): List<FileItem> {
    val result = mutableListOf<FileItem>()
    fun walk(list: List<FileItem>) {
        for (item in list) {
            result.add(item)
            if (item.isFolder && item.isExpanded) walk(item.children)
        }
    }
    walk(items)
    return result
}

@Composable
private fun FileTreeRow(item: FileItem, isSelected: Boolean, onToggle: (FileItem) -> Unit, onClick: (FileItem) -> Unit) {
    val colors = SutraTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(if (isSelected) colors.brandSoft else Color.Transparent)
            .clickable { if (item.isFolder) onToggle(item) else onClick(item) }
            .padding(start = (10 + item.indent * 12).dp, top = 4.dp, bottom = 4.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (item.isFolder) {
            Icon(if (item.isExpanded) Icons.Filled.ExpandMore else Icons.Filled.ChevronRight, null, tint = colors.inkMuted, modifier = Modifier.size(13.dp))
            Spacer(modifier = Modifier.width(3.dp))
            Icon(Icons.Filled.Folder, null, tint = colors.brand, modifier = Modifier.size(13.dp))
        } else {
            Spacer(modifier = Modifier.width(14.dp))
            Icon(
                Icons.Filled.Description,
                null,
                tint = when {
                    item.name.endsWith(".kt") || item.name.endsWith(".kts") -> Color(0xFF7E57C2)
                    item.name.endsWith(".xml") -> Color(0xFFFF7043)
                    item.name.endsWith(".gradle") -> Color(0xFF0F9D74)
                    item.name.endsWith(".json") -> Color(0xFFD97706)
                    item.name.endsWith(".py") -> Color(0xFF2563EB)
                    item.name.endsWith(".js") || item.name.endsWith(".ts") || item.name.endsWith(".tsx") -> Color(0xFF2563EB)
                    item.name.endsWith(".css") -> Color(0xFF2563EB)
                    item.name.endsWith(".html") -> Color(0xFFFF7043)
                    else -> colors.inkMuted
                },
                modifier = Modifier.size(13.dp)
            )
        }
        Spacer(modifier = Modifier.width(5.dp))
        Text(
            item.name,
            fontFamily = FontFamily.Monospace,
            fontSize = 11.sp,
            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
            color = if (isSelected) colors.brand else colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
