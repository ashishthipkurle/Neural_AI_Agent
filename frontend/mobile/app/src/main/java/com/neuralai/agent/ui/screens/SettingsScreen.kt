package com.neuralai.agent.ui.screens

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.neuralai.agent.services.AccessibilityControlService
import com.neuralai.agent.services.WakeWordService
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.neuralai.agent.core.llm.LlmKind
import com.neuralai.agent.core.llm.LlmProviderCatalog
import com.neuralai.agent.ui.SettingsViewModel
import com.neuralai.agent.ui.theme.SutraTheme

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    onBack: () -> Unit,
    viewModel: SettingsViewModel = hiltViewModel()
) {
    val colors = SutraTheme.colors

    val savedRoutingMode by viewModel.routingMode.collectAsState()
    val savedProviderId by viewModel.activeProviderId.collectAsState()
    val savedModel by viewModel.activeModel.collectAsState()
    val savedTradingUrl by viewModel.tradingApiUrl.collectAsState()
    val savedTradingModel by viewModel.tradingModel.collectAsState()
    val isDarkTheme by viewModel.isDarkTheme.collectAsState()
    val voiceLanguage by viewModel.voiceLanguage.collectAsState()
    val discoveredLocalModels by viewModel.discoveredLocalModels.collectAsState()
    val discoveredModels by viewModel.discoveredModels.collectAsState()
    val isFetchingModels by viewModel.isFetchingModels.collectAsState()
    val testStatus by viewModel.testStatus.collectAsState()
    val isTesting by viewModel.isTestingConnection.collectAsState()

    var selectedRoutingMode by remember(savedRoutingMode) { mutableStateOf(savedRoutingMode) }
    var selectedProviderId by remember(savedProviderId) { mutableStateOf(savedProviderId) }
    var selectedCategory by remember(savedProviderId) {
        mutableStateOf(
            if (LlmProviderCatalog.find(savedProviderId).kind == LlmKind.CLOUD) LlmKind.CLOUD else LlmKind.LOCAL
        )
    }

    val activeSpec = remember(selectedProviderId) { LlmProviderCatalog.find(selectedProviderId) }

    var inputModel by remember(savedProviderId, savedModel) {
        mutableStateOf(
            if (selectedProviderId == savedProviderId && savedModel.isNotBlank()) savedModel
            else activeSpec.defaultModels.first()
        )
    }
    var inputApiKey by remember(selectedProviderId) {
        mutableStateOf(viewModel.getProviderApiKey(selectedProviderId))
    }
    var inputBaseUrl by remember(selectedProviderId) {
        mutableStateOf(viewModel.getProviderBaseUrl(selectedProviderId))
    }
    var showApiKey by remember { mutableStateOf(false) }

    var inputTradingModel by remember(savedTradingModel) { mutableStateOf(savedTradingModel) }
    var inputTradingUrl by remember(savedTradingUrl) { mutableStateOf(savedTradingUrl) }
    var saved by remember { mutableStateOf(false) }

    fun selectProvider(providerId: String) {
        val nextSpec = LlmProviderCatalog.find(providerId)
        selectedProviderId = nextSpec.id
        selectedCategory = nextSpec.kind
        inputApiKey = viewModel.getProviderApiKey(nextSpec.id)
        inputBaseUrl = viewModel.getProviderBaseUrl(nextSpec.id)
        inputModel = if (nextSpec.id == savedProviderId && savedModel.isNotBlank()) savedModel else nextSpec.defaultModels.first()
        viewModel.clearTestStatus()
        saved = false
        if (nextSpec.id == "ollama") {
            viewModel.refreshLocalOllamaModels(inputBaseUrl)
        }
    }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = colors.brand,
        unfocusedBorderColor = colors.border,
        focusedTextColor = colors.ink,
        unfocusedTextColor = colors.ink,
        focusedLabelColor = colors.brand,
        unfocusedLabelColor = colors.inkMuted,
        cursorColor = colors.brand
    )

    Scaffold(
        topBar = {
            Column {
                TopAppBar(
                    title = {
                        Text(
                            "LLM & App Settings",
                            color = colors.ink,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 17.sp
                        )
                    },
                    navigationIcon = {
                        IconButton(onClick = onBack) {
                            Icon(
                                Icons.AutoMirrored.Filled.ArrowBack,
                                "Back",
                                tint = colors.brand
                            )
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = colors.surface
                    )
                )
                HorizontalDivider(color = colors.border, thickness = 1.dp)
            }
        },
        containerColor = colors.background
    ) { padding ->
        Column(
            modifier = Modifier
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp)
                .fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // 1. Routing Mode Card (matches Desktop Auto / Cloud / Local switcher)
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = colors.surface,
                border = BorderStroke(1.dp, colors.border),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Text(
                                "Routing Strategy",
                                color = colors.ink,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            Text(
                                "Choose between Cloud APIs, Local models, or Auto",
                                color = colors.inkMuted,
                                fontSize = 11.sp
                            )
                        }
                        Surface(shape = RoundedCornerShape(8.dp), color = colors.brandSoft) {
                            Text(
                                activeSpec.displayName,
                                color = colors.brand,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        listOf(
                            "auto" to "Auto",
                            "cloud" to "Cloud",
                            "local" to "Local"
                        ).forEach { (modeKey, modeLabel) ->
                            val selected = selectedRoutingMode == modeKey
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = if (selected) colors.brandSoft else colors.surfaceAlt,
                                border = BorderStroke(
                                    1.dp,
                                    if (selected) colors.brand else colors.border
                                ),
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(RoundedCornerShape(12.dp))
                                    .clickable {
                                        selectedRoutingMode = modeKey
                                        saved = false
                                        if (modeKey == "cloud" && selectedCategory != LlmKind.CLOUD) {
                                            selectProvider("gemini")
                                        } else if (modeKey == "local" && selectedCategory != LlmKind.LOCAL) {
                                            selectProvider("ollama")
                                        }
                                    }
                            ) {
                                Text(
                                    text = modeLabel,
                                    color = if (selected) colors.brand else colors.ink,
                                    fontSize = 13.sp,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                    modifier = Modifier.padding(vertical = 9.dp).wrapContentWidth(Alignment.CenterHorizontally)
                                )
                            }
                        }
                    }
                }
            }

            // 2. Cloud & Local Provider Picker + Model Config
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = colors.surface,
                border = BorderStroke(1.dp, colors.border),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    // Category Tabs: Cloud vs Local
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        listOf(
                            LlmKind.CLOUD to "Cloud Providers",
                            LlmKind.LOCAL to "Local & PC"
                        ).forEach { (kind, label) ->
                            val selected = selectedCategory == kind
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = if (selected) colors.brand else colors.surfaceAlt,
                                border = BorderStroke(1.dp, if (selected) colors.brand else colors.border),
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(RoundedCornerShape(12.dp))
                                    .clickable {
                                        selectedCategory = kind
                                        val firstInCat = LlmProviderCatalog.providers.first { it.kind == kind }
                                        if (activeSpec.kind != kind) {
                                            selectProvider(firstInCat.id)
                                        }
                                    }
                            ) {
                                Row(
                                    modifier = Modifier.padding(vertical = 9.dp),
                                    horizontalArrangement = Arrangement.Center,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(
                                        if (kind == LlmKind.CLOUD) Icons.Default.Cloud else Icons.Default.Computer,
                                        null,
                                        tint = if (selected) Color.White else colors.inkSecondary,
                                        modifier = Modifier.size(15.dp)
                                    )
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(
                                        label,
                                        color = if (selected) Color.White else colors.ink,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold
                                    )
                                }
                            }
                        }
                    }

                    // Horizontal Provider Chips inside chosen category
                    val categoryProviders = remember(selectedCategory) {
                        if (selectedCategory == LlmKind.CLOUD) LlmProviderCatalog.cloudProviders
                        else LlmProviderCatalog.localProviders
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        categoryProviders.forEach { spec ->
                            val isSelected = selectedProviderId == spec.id
                            val hasKey = !spec.requiresApiKey || viewModel.getProviderApiKey(spec.id).isNotBlank()
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = if (isSelected) colors.brandSoft else colors.surfaceAlt,
                                border = BorderStroke(
                                    1.dp,
                                    if (isSelected) colors.brand else colors.border
                                ),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(12.dp))
                                    .clickable { selectProvider(spec.id) }
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(6.dp)
                                            .clip(CircleShape)
                                            .background(if (hasKey) colors.success else colors.inkMuted.copy(alpha = 0.4f))
                                    )
                                    Text(
                                        spec.displayName,
                                        color = if (isSelected) colors.brand else colors.ink,
                                        fontSize = 12.sp,
                                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium
                                    )
                                }
                            }
                        }
                    }

                    HorizontalDivider(color = colors.border, thickness = 1.dp)

                    // Curated / Installed Model Chips
                    val supportsModelFetch = activeSpec.id !in setOf("pc_backend", "anthropic")
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            "Select Model",
                            color = colors.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                        if (supportsModelFetch) {
                            val canFetch = !activeSpec.requiresApiKey || inputApiKey.isNotBlank()
                            TextButton(
                                onClick = {
                                    viewModel.refreshProviderModels(
                                        providerId = activeSpec.id,
                                        apiKey = inputApiKey,
                                        customUrl = inputBaseUrl,
                                        announceResult = true
                                    )
                                },
                                enabled = !isFetchingModels && canFetch,
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp)
                            ) {
                                if (isFetchingModels) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(13.dp),
                                        strokeWidth = 1.8.dp,
                                        color = colors.brand
                                    )
                                } else {
                                    Icon(
                                        Icons.Default.Refresh,
                                        null,
                                        tint = if (canFetch) colors.brand else colors.inkMuted,
                                        modifier = Modifier.size(14.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(4.dp))
                                Text(
                                    if (activeSpec.id == "ollama") "Fetch Installed" else "Fetch Models",
                                    color = if (canFetch) colors.brand else colors.inkMuted,
                                    fontSize = 12.sp
                                )
                            }
                        }
                    }

                    val fetchedForProvider = discoveredModels[activeSpec.id].orEmpty()
                    val chipModels = remember(activeSpec.id, discoveredLocalModels, fetchedForProvider) {
                        val liveModels = if (fetchedForProvider.isNotEmpty()) {
                            fetchedForProvider
                        } else if (activeSpec.id == "ollama") {
                            discoveredLocalModels
                        } else {
                            emptyList()
                        }
                        if (liveModels.isNotEmpty()) {
                            (liveModels + activeSpec.defaultModels).distinct()
                        } else {
                            activeSpec.defaultModels
                        }
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        chipModels.forEach { modelOpt ->
                            val isSelected = inputModel.equals(modelOpt, ignoreCase = true)
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                color = if (isSelected) colors.brandSoft else colors.surfaceAlt,
                                border = BorderStroke(1.dp, if (isSelected) colors.brand else colors.border),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(10.dp))
                                    .clickable {
                                        inputModel = modelOpt
                                        saved = false
                                    }
                            ) {
                                Text(
                                    modelOpt,
                                    color = if (isSelected) colors.brand else colors.inkSecondary,
                                    fontSize = 11.sp,
                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                                )
                            }
                        }
                    }

                    OutlinedTextField(
                        value = inputModel,
                        onValueChange = { inputModel = it; saved = false },
                        label = { Text("Active LLM Model ID") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors
                    )

                    if (activeSpec.requiresApiKey) {
                        OutlinedTextField(
                            value = inputApiKey,
                            onValueChange = { inputApiKey = it; saved = false },
                            label = { Text("${activeSpec.displayName} API Key") },
                            placeholder = { Text(activeSpec.keyHint, color = colors.inkMuted, fontSize = 12.sp) },
                            singleLine = true,
                            visualTransformation = if (showApiKey) VisualTransformation.None else PasswordVisualTransformation(),
                            trailingIcon = {
                                IconButton(onClick = { showApiKey = !showApiKey }) {
                                    Icon(
                                        if (showApiKey) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                                        contentDescription = "Toggle Key Visibility",
                                        tint = colors.inkMuted
                                    )
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                            colors = fieldColors
                        )
                    }

                    OutlinedTextField(
                        value = inputBaseUrl,
                        onValueChange = { inputBaseUrl = it; saved = false },
                        label = { Text("Provider Endpoint / Base URL") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        OutlinedButton(
                            onClick = {
                                viewModel.testProviderConnection(
                                    providerId = selectedProviderId,
                                    model = inputModel,
                                    apiKey = inputApiKey,
                                    baseUrl = inputBaseUrl
                                )
                            },
                            enabled = !isTesting,
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, colors.brand)
                        ) {
                            if (isTesting) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(14.dp),
                                    color = colors.brand,
                                    strokeWidth = 2.dp
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("Testing...", color = colors.brand, fontSize = 12.sp)
                            } else {
                                Icon(Icons.Default.Bolt, null, tint = colors.brand, modifier = Modifier.size(15.dp))
                                Spacer(modifier = Modifier.width(4.dp))
                                Text("Test Connection", color = colors.brand, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }

                    if (testStatus != null) {
                        val (ok, msg) = testStatus!!
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = (if (ok) colors.success else colors.danger).copy(alpha = 0.12f),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(
                                text = msg,
                                color = if (ok) colors.success else colors.danger,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)
                            )
                        }
                    }
                }
            }

            // 3. Kubera & PC Backend Card
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = colors.surface,
                border = BorderStroke(1.dp, colors.border),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        "Kubera Trading & PC Relay",
                        color = colors.ink,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    OutlinedTextField(
                        value = inputTradingModel,
                        onValueChange = { inputTradingModel = it; saved = false },
                        label = { Text("Kubera Chart Analysis Model") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors
                    )
                    OutlinedTextField(
                        value = inputTradingUrl,
                        onValueChange = { inputTradingUrl = it; saved = false },
                        label = { Text("Sutra PC Backend URL (LAN / Emulator)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors
                    )
                    Text(
                        "Use http://YOUR_PC_IP:8000 on the same Wi-Fi to share your desktop Sutra brain.",
                        color = colors.inkMuted,
                        fontSize = 11.sp
                    )
                }
            }

            // 4. Appearance Card (Dark Mode Toggle)
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = colors.surface,
                border = BorderStroke(1.dp, colors.border),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        modifier = Modifier.weight(1f)
                    ) {
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = colors.brandSoft
                        ) {
                            Box(modifier = Modifier.padding(8.dp)) {
                                Icon(
                                    imageVector = if (isDarkTheme) Icons.Default.DarkMode else Icons.Default.LightMode,
                                    contentDescription = "Theme Mode",
                                    tint = colors.brand,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                        Column {
                            Text(
                                text = "Dark Mode",
                                color = colors.ink,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            Text(
                                text = if (isDarkTheme) "Sutra Dark surface active" else "Sutra Light surface active",
                                color = colors.inkMuted,
                                fontSize = 12.sp
                            )
                        }
                    }
                    Switch(
                        checked = isDarkTheme,
                        onCheckedChange = { viewModel.updateDarkTheme(it) },
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = Color.White,
                            checkedTrackColor = colors.brand,
                            uncheckedThumbColor = colors.inkMuted,
                            uncheckedTrackColor = colors.surfaceAlt,
                            uncheckedBorderColor = colors.border
                        )
                    )
                }
            }

            // 5. Hands-Free Wake Word & System Overlay Card
            val ctx = LocalContext.current
            val lifecycleOwner = LocalLifecycleOwner.current

            fun checkOverlay() = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(ctx)
            fun checkMic() = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            fun checkBatteryUnrestricted(): Boolean {
                val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
                return pm?.isIgnoringBatteryOptimizations(ctx.packageName) == true
            }

            var hasOverlayPerm by remember { mutableStateOf(checkOverlay()) }
            var hasMicPerm by remember { mutableStateOf(checkMic()) }
            var isBatteryUnrestricted by remember { mutableStateOf(checkBatteryUnrestricted()) }
            val accService by AccessibilityControlService.instance.collectAsState()
            val isWakeServiceRunning by WakeWordService.isServiceRunning.collectAsState()

            DisposableEffect(lifecycleOwner) {
                val obs = LifecycleEventObserver { _, event ->
                    if (event == Lifecycle.Event.ON_RESUME) {
                        hasOverlayPerm = checkOverlay()
                        hasMicPerm = checkMic()
                        isBatteryUnrestricted = checkBatteryUnrestricted()
                    }
                }
                lifecycleOwner.lifecycle.addObserver(obs)
                onDispose { lifecycleOwner.lifecycle.removeObserver(obs) }
            }

            Surface(
                shape = RoundedCornerShape(16.dp),
                color = colors.surface,
                border = BorderStroke(1.dp, colors.border),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "Hands-Free Assistant & Background Overlay",
                        color = colors.ink,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        "Say \"Hey Indra\", \"Hey Sutra\", \"Hey Bro\", or \"Hi Bro\" even when Sutra is minimized or closed. Enable Overlay, Unrestricted Battery, and Accessibility so Android never kills background listening.",
                        color = colors.inkMuted,
                        fontSize = 12.sp
                    )
                    Text(
                        "Voice & Reply Language",
                        color = colors.ink,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        SettingsViewModel.VOICE_LANGUAGE_OPTIONS.forEach { (tag, label) ->
                            val isSelected = voiceLanguage == tag
                            Surface(
                                shape = RoundedCornerShape(999.dp),
                                color = if (isSelected) colors.brandSoft else colors.surfaceAlt,
                                border = BorderStroke(
                                    1.dp,
                                    if (isSelected) colors.brand else colors.border
                                ),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .clickable { viewModel.updateVoiceLanguage(tag) }
                            ) {
                                Text(
                                    text = label,
                                    color = if (isSelected) colors.brand else colors.inkSecondary,
                                    fontSize = 12.sp,
                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                                )
                            }
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            "Mic: ${if (hasMicPerm) "Granted" else "Needed"} • Listener: ${if (isWakeServiceRunning) "Active" else "Off"}",
                            color = if (hasMicPerm && isWakeServiceRunning) colors.success else colors.inkSecondary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            "Display Over Apps: ${if (hasOverlayPerm) "Enabled" else "Off (required outside app)"}",
                            color = if (hasOverlayPerm) colors.success else colors.warning,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.weight(1f)
                        )
                        if (!hasOverlayPerm && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            TextButton(
                                onClick = {
                                    ctx.startActivity(
                                        Intent(
                                            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                                            Uri.parse("package:${ctx.packageName}")
                                        )
                                    )
                                }
                            ) {
                                Text("Enable Overlay", color = colors.brand, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            "Background Battery: ${if (isBatteryUnrestricted) "Unrestricted" else "Restricted (may sleep)"}",
                            color = if (isBatteryUnrestricted) colors.success else colors.warning,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.weight(1f)
                        )
                        if (!isBatteryUnrestricted) {
                            TextButton(
                                onClick = {
                                    @SuppressLint("BatteryLife")
                                    val intent = Intent(
                                        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                        Uri.parse("package:${ctx.packageName}")
                                    )
                                    try {
                                        ctx.startActivity(intent)
                                    } catch (_: Exception) {
                                        ctx.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                                    }
                                }
                            ) {
                                Text("Allow Background", color = colors.brand, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            "Accessibility Watchdog: ${if (accService != null) "Active" else "Off (keeps alive if closed)"}",
                            color = if (accService != null) colors.success else colors.inkSecondary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.weight(1f)
                        )
                        if (accService == null) {
                            TextButton(
                                onClick = {
                                    ctx.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                                }
                            ) {
                                Text("Enable", color = colors.brand, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
            }

            Button(
                onClick = {
                    viewModel.saveLlmConfiguration(
                        routingMode = selectedRoutingMode,
                        providerId = selectedProviderId,
                        model = inputModel,
                        apiKey = inputApiKey,
                        baseUrl = inputBaseUrl,
                        tradingModel = inputTradingModel,
                        pcBackendUrl = inputTradingUrl
                    )
                    saved = true
                },
                colors = ButtonDefaults.buttonColors(
                    containerColor = colors.brand,
                    contentColor = Color.White
                ),
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
            ) {
                Text("Save Settings", fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            }

            if (saved) {
                Text(
                    "Saved ${activeSpec.displayName} (${inputModel.ifBlank { activeSpec.defaultModels.first() }}) as active model.",
                    color = colors.success,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium
                )
            }
        }
    }
}
