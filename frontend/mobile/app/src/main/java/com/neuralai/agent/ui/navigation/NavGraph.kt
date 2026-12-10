package com.neuralai.agent.ui.navigation

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.neuralai.agent.services.WakeWordService
import com.neuralai.agent.ui.MainViewModel
import com.neuralai.agent.ui.SettingsViewModel
import com.neuralai.agent.ui.components.RainbowEdgeOverlay
import com.neuralai.agent.ui.components.StatusHUD
import com.neuralai.agent.ui.components.SutraSidebarContent
import com.neuralai.agent.ui.screens.CameraScreen
import com.neuralai.agent.ui.screens.CodeEditorScreen
import com.neuralai.agent.ui.screens.DashboardScreen
import com.neuralai.agent.ui.screens.HistoryScreen
import com.neuralai.agent.ui.screens.MainScreen
import com.neuralai.agent.ui.screens.SetuScreen
import com.neuralai.agent.ui.screens.SettingsScreen
import com.neuralai.agent.ui.screens.TradingScreen
import com.neuralai.agent.ui.screens.VajraScreen
import com.neuralai.agent.ui.screens.VaniScreen
import com.neuralai.agent.ui.screens.VayuScreen
import com.neuralai.agent.ui.theme.SutraTheme
import kotlinx.coroutines.launch

object Destinations {
    const val MAIN = "main"
    const val DASHBOARD = "dashboard"
    const val SETTINGS = "settings"
    const val HISTORY = "history"
    const val CAMERA = "camera"
    const val TRADING = "trading"
    const val CODE_EDITOR = "code_editor"
    const val VAJRA = "vajra"
    const val VAYU = "vayu"
    const val SETU = "setu"
    const val VANI = "vani"
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

@Composable
fun AppNavigation(
    mainViewModel: MainViewModel = hiltViewModel(),
    settingsViewModel: SettingsViewModel = hiltViewModel()
) {
    val navController = rememberNavController()
    val colors = SutraTheme.colors
    val context = LocalContext.current
    val activity = remember(context) { context.findActivity() }
    val isLandscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE

    val aiState by mainViewModel.aiState.collectAsState()
    val systemStatus by mainViewModel.systemStatus.collectAsState()
    val messages by mainViewModel.messages.collectAsState()
    val chatSessions by mainViewModel.chatSessions.collectAsState()
    val activeSessionId by mainViewModel.activeSessionId.collectAsState()
    val isProcessing by mainViewModel.isProcessing.collectAsState()
    val currentSpeechText by mainViewModel.currentSpeechText.collectAsState()
    val audioRms by mainViewModel.audioRms.collectAsState()
    val isWakeListening by mainViewModel.isWakeListening.collectAsState()
    val isDarkTheme by settingsViewModel.isDarkTheme.collectAsState()
    val selectedAgent by settingsViewModel.selectedAgent.collectAsState()
    val overlayPhase by WakeWordService.overlayPhase.collectAsState()
    val overlayTitle by WakeWordService.overlayTitle.collectAsState()
    val overlayCommand by WakeWordService.overlayCommand.collectAsState()
    val overlayTasks by WakeWordService.overlayTasks.collectAsState()
    val overlayReply by WakeWordService.overlayReply.collectAsState()
    val isSystemOverlayAttached by WakeWordService.isSystemOverlayAttached.collectAsState()

    val visionEngine = mainViewModel.visionEngine

    val navBackStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = navBackStackEntry?.destination?.route

    // Lock strict horizontal orientation when Shilpi Code IDE is active
    DisposableEffect(currentRoute, activity) {
        if (activity != null) {
            activity.requestedOrientation = if (currentRoute == Destinations.CODE_EDITOR) {
                ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            } else {
                ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
        onDispose {
            if (activity != null && currentRoute == Destinations.CODE_EDITOR) {
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
    }

    var isDesktopSidebarVisible by remember { mutableStateOf(true) }
    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val scope = rememberCoroutineScope()

    val navigateToRoute: (String) -> Unit = remember(navController) {
        { route ->
            navController.navigate(route) {
                navController.graph.startDestinationRoute?.let { startRoute ->
                    popUpTo(startRoute) { saveState = true }
                }
                launchSingleTop = true
                restoreState = true
            }
        }
    }

    val handleSelectAgent: (String) -> Unit = remember(navigateToRoute, settingsViewModel) {
        { agentName ->
            settingsViewModel.updateSelectedAgent(agentName)
            when (agentName.lowercase()) {
                "shilpi" -> navigateToRoute(Destinations.CODE_EDITOR)
                "kubera" -> navigateToRoute(Destinations.TRADING)
                "vajra" -> navigateToRoute(Destinations.VAJRA)
                "vayu" -> navigateToRoute(Destinations.VAYU)
                "setu" -> navigateToRoute(Destinations.SETU)
                "vani" -> navigateToRoute(Destinations.VANI)
                else -> navigateToRoute(Destinations.MAIN)
            }
        }
    }

    val handleSelectFeature: (String) -> Unit = remember(navigateToRoute) {
        { featureId ->
            when (featureId.lowercase()) {
                "camera", "cctv" -> navigateToRoute(Destinations.CAMERA)
                "system", "dashboard" -> navigateToRoute(Destinations.DASHBOARD)
                "history" -> navigateToRoute(Destinations.HISTORY)
                "settings" -> navigateToRoute(Destinations.SETTINGS)
                else -> navigateToRoute(Destinations.MAIN)
            }
        }
    }

    val currentFeature: String? = when (currentRoute) {
        Destinations.CAMERA -> "camera"
        Destinations.DASHBOARD -> "dashboard"
        Destinations.HISTORY -> "history"
        Destinations.SETTINGS -> "settings"
        else -> null
    }

    val displayedAgent = when (currentRoute) {
        Destinations.CODE_EDITOR -> "Shilpi"
        Destinations.TRADING -> "Kubera"
        Destinations.VAJRA -> "Vajra"
        Destinations.VAYU -> "Vayu"
        Destinations.SETU -> "Setu"
        Destinations.VANI -> "Vani"
        Destinations.MAIN -> "Indra"
        else -> selectedAgent
    }

    val isShilpi = currentRoute == Destinations.CODE_EDITOR

    // Drawer holds all Agents + Features + History + Settings (clean navigation with no bottom bar)
    Box(modifier = Modifier.fillMaxSize()) {
        ModalNavigationDrawer(
            drawerState = drawerState,
            gesturesEnabled = (!isLandscape || isShilpi) && currentRoute != Destinations.TRADING && currentRoute != Destinations.CAMERA,
        drawerContent = {
            ModalDrawerSheet(
                drawerContainerColor = if (colors.isDark) colors.background else Color(0xFFECEEF7),
                modifier = Modifier.width(292.dp)
            ) {
                SutraSidebarContent(
                    activeAgent = displayedAgent,
                    activeFeature = currentFeature,
                    isDarkTheme = isDarkTheme,
                    chatSessions = chatSessions,
                    activeSessionId = activeSessionId,
                    onNewChat = {
                        mainViewModel.startNewChat()
                        handleSelectAgent("Indra")
                    },
                    onSelectSession = { sid -> mainViewModel.selectChatSession(sid) },
                    onDeleteSession = { sid -> mainViewModel.deleteChatSession(sid) },
                    onSelectAgent = handleSelectAgent,
                    onSelectFeature = handleSelectFeature,
                    onToggleDarkTheme = { settingsViewModel.toggleDarkTheme() },
                    onCloseDrawer = { scope.launch { drawerState.close() } },
                    modifier = Modifier.fillMaxSize()
                )
            }
        }
    ) {
        if (isLandscape) {
            // ===== HORIZONTAL MODE: Full Desktop Sutra Replica (No sidebar on Shilpi) =====
            val desktopBackdrop = if (colors.isDark) colors.background else Color(0xFFECEEF7)
            val showPersistentSidebar = isDesktopSidebarVisible && !isShilpi
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .background(desktopBackdrop)
            ) {
                if (currentRoute != Destinations.CAMERA) {
                    StatusHUD(
                        aiState = aiState,
                        systemStatus = systemStatus,
                        activeAgent = displayedAgent,
                        isDarkTheme = isDarkTheme,
                        isLandscape = true,
                        isWakeListening = isWakeListening,
                        onMenuClick = {
                            if (isShilpi) {
                                scope.launch { drawerState.open() }
                            } else {
                                isDesktopSidebarVisible = !isDesktopSidebarVisible
                            }
                        },
                        onToggleTheme = { settingsViewModel.toggleDarkTheme() },
                        onSettingsClick = { navigateToRoute(Destinations.SETTINGS) }
                    )
                }

                Row(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(
                            start = if (isShilpi) 10.dp else 0.dp,
                            end = 10.dp,
                            bottom = 10.dp
                        )
                ) {
                    AnimatedVisibility(visible = showPersistentSidebar) {
                        SutraSidebarContent(
                            activeAgent = displayedAgent,
                            activeFeature = currentFeature,
                            isDarkTheme = isDarkTheme,
                            chatSessions = chatSessions,
                            activeSessionId = activeSessionId,
                            onNewChat = {
                                mainViewModel.startNewChat()
                                handleSelectAgent("Indra")
                            },
                            onSelectSession = { sid -> mainViewModel.selectChatSession(sid) },
                            onDeleteSession = { sid -> mainViewModel.deleteChatSession(sid) },
                            onSelectAgent = handleSelectAgent,
                            onSelectFeature = handleSelectFeature,
                            onToggleDarkTheme = { settingsViewModel.toggleDarkTheme() },
                            modifier = Modifier.width(228.dp)
                        )
                    }

                    // Floating Right Surface Container (100% full width on Shilpi)
                    Surface(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .padding(start = if (showPersistentSidebar) 4.dp else if (isShilpi) 0.dp else 10.dp),
                        shape = RoundedCornerShape(20.dp),
                        color = colors.surface,
                        border = BorderStroke(1.dp, colors.border),
                        shadowElevation = if (colors.isDark) 0.dp else 4.dp
                    ) {
                        SutraNavHost(
                            navController = navController,
                            mainViewModel = mainViewModel,
                            settingsViewModel = settingsViewModel,
                            visionEngine = visionEngine,
                            aiState = aiState,
                            systemStatus = systemStatus,
                            messages = messages,
                            isProcessing = isProcessing,
                            currentSpeechText = currentSpeechText,
                            audioRms = audioRms,
                            isWakeListening = isWakeListening,
                            displayedAgent = displayedAgent
                        )
                    }
                }
            }
        } else {
            // ===== PORTRAIT MODE: Clean Header (Burger Left | Centered Sutra Logo | Status Right), Zero Bottom Bar =====
            Scaffold(
                containerColor = colors.background,
                topBar = {
                    if (currentRoute != Destinations.CAMERA) {
                        StatusHUD(
                            aiState = aiState,
                            systemStatus = systemStatus,
                            activeAgent = displayedAgent,
                            isDarkTheme = isDarkTheme,
                            isLandscape = false,
                            isWakeListening = isWakeListening,
                            onMenuClick = { scope.launch { drawerState.open() } },
                            onToggleTheme = { settingsViewModel.toggleDarkTheme() },
                            onSettingsClick = { navigateToRoute(Destinations.SETTINGS) }
                        )
                    }
                }
            ) { innerPadding ->
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding)
                ) {
                    SutraNavHost(
                        navController = navController,
                        mainViewModel = mainViewModel,
                        settingsViewModel = settingsViewModel,
                        visionEngine = visionEngine,
                        aiState = aiState,
                        systemStatus = systemStatus,
                        messages = messages,
                        isProcessing = isProcessing,
                        currentSpeechText = currentSpeechText,
                        audioRms = audioRms,
                        isWakeListening = isWakeListening,
                        displayedAgent = displayedAgent
                    )
                }
            }
        }
    }

        RainbowEdgeOverlay(
            aiState = aiState,
            overlayPhase = overlayPhase,
            audioRms = audioRms,
            title = overlayTitle,
            commandText = overlayCommand,
            tasks = overlayTasks,
            replyPreview = overlayReply,
            isSystemOverlayActive = isSystemOverlayAttached,
            onDismissRequested = {
                mainViewModel.stopProcessing()
                WakeWordService.cancelActiveInteraction()
            },
            modifier = Modifier.fillMaxSize()
        )
    }
}

@Composable
private fun SutraNavHost(
    navController: NavHostController,
    mainViewModel: MainViewModel,
    settingsViewModel: SettingsViewModel,
    visionEngine: com.neuralai.agent.core.skills.vision.VisionEngine,
    aiState: com.neuralai.agent.core.AIState,
    systemStatus: String,
    messages: List<com.neuralai.agent.data.entities.ChatMessage>,
    isProcessing: Boolean,
    currentSpeechText: String,
    audioRms: Float,
    isWakeListening: Boolean,
    displayedAgent: String
) {
    NavHost(
        navController = navController,
        startDestination = Destinations.MAIN,
        modifier = Modifier.fillMaxSize()
    ) {
        composable(Destinations.MAIN) {
            MainScreen(
                aiState = aiState,
                systemStatus = systemStatus,
                messages = messages,
                isProcessing = isProcessing,
                currentSpeechText = currentSpeechText,
                audioRms = audioRms,
                isWakeListening = isWakeListening,
                onSendMessage = { text, attachments -> mainViewModel.submitCommand(text, attachments) },
                onStopProcessing = { mainViewModel.stopProcessing() },
                onMicClick = { mainViewModel.toggleListening() },
                onCameraClick = { navController.navigate(Destinations.CAMERA) },
                onGlobeClick = { mainViewModel.triggerVoiceCommand() },
                activeAgent = displayedAgent
            )
        }

        composable(Destinations.CAMERA) {
            CameraScreen(
                visionEngine = visionEngine,
                onBack = { navController.popBackStack() }
            )
        }

        composable(Destinations.DASHBOARD) {
            DashboardScreen(onBack = { navController.popBackStack() })
        }

        composable(Destinations.SETTINGS) {
            SettingsScreen(
                viewModel = settingsViewModel,
                onBack = { navController.popBackStack() }
            )
        }

        composable(Destinations.HISTORY) {
            HistoryScreen(
                messages = messages,
                onBack = { navController.popBackStack() },
                onOpenSession = {
                    navController.navigate(Destinations.MAIN) {
                        popUpTo(Destinations.MAIN) { inclusive = true }
                        launchSingleTop = true
                    }
                }
            )
        }

        composable(Destinations.TRADING) {
            TradingScreen(onBack = { navController.popBackStack() })
        }

        composable(Destinations.CODE_EDITOR) {
            CodeEditorScreen()
        }

        composable(Destinations.VAJRA) {
            VajraScreen()
        }

        composable(Destinations.VAYU) {
            VayuScreen()
        }

        composable(Destinations.SETU) {
            SetuScreen()
        }

        composable(Destinations.VANI) {
            VaniScreen()
        }
    }
}
