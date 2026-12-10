package com.neuralai.agent.ui.screens

import android.content.res.Configuration
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.neuralai.agent.ui.AgentWorkspaceViewModel
import com.neuralai.agent.ui.theme.SutraTheme

private data class VajraQuickCategory(
    val title: String,
    val icon: ImageVector,
    val ops: List<Triple<String, String, String>> // Label, Summary, Prompt
)

private val vajraQuickCategories = listOf(
    VajraQuickCategory(
        title = "Web Security",
        icon = Icons.Default.Language,
        ops = listOf(
            Triple("SQLi Assessment", "Parameterized checks & payload audit", "Explain defensive SQL injection testing steps and parameterized query remediation for web login forms."),
            Triple("XSS & CSP Audit", "Strict header policy & input escaping", "Generate an XSS vulnerability test checklist and strict Content-Security-Policy configuration."),
            Triple("OWASP Top 10", "Structured API & SPA vulnerability checklist", "Provide a structured OWASP Top 10 audit checklist for a modern REST API and React client.")
        )
    ),
    VajraQuickCategory(
        title = "Network",
        icon = Icons.Default.Lan,
        ops = listOf(
            Triple("Port & Service Scan", "Service banner & baseline review", "Give nmap service detection and firewall hardening commands for authorized workstation auditing."),
            Triple("TLS / SSL Inspect", "Certificate chain & cipher validation", "How to verify TLS 1.3 cipher suites and certificate chains using openssl?"),
            Triple("Firewall Hardening", "Zero-trust inbound baseline rules", "Create a strict inbound firewall baseline for Linux and Windows dev workstations.")
        )
    ),
    VajraQuickCategory(
        title = "WiFi & Radio",
        icon = Icons.Default.Wifi,
        ops = listOf(
            Triple("WPA3 / PMF Audit", "Protected management frames & VLANs", "Review home and office WiFi hardening steps (WPA3-SAE, PMF, guest VLAN isolation)."),
            Triple("Rogue AP Check", "Detect spoofed BSSID or evil twin AP", "How do security engineers detect rogue access points or evil-twin BSSID spoofing?")
        )
    ),
    VajraQuickCategory(
        title = "App Audit",
        icon = Icons.Default.PhonelinkLock,
        ops = listOf(
            Triple("Android APK Audit", "Exported receivers, keystore & manifest", "List security review steps for Android APK manifests (exported components, cleartext traffic, keystore)."),
            Triple("REST Auth & IDOR", "JWT claims & authorization enforcement", "Explain how to audit REST endpoints for broken object level authorization (IDOR) and JWT flaws.")
        )
    ),
    VajraQuickCategory(
        title = "OSINT",
        icon = Icons.Default.TravelExplore,
        ops = listOf(
            Triple("DNS & Certs", "Passive CT log & DNS inventory", "List authorized passive DNS, WHOIS, and certificate transparency recon techniques."),
            Triple("Secret Hygiene", "Pre-commit scanners & key rotation", "How to configure pre-commit secret detection and safely rotate exposed API tokens?")
        )
    )
)

@Composable
fun VajraScreen(
    viewModel: AgentWorkspaceViewModel = hiltViewModel()
) {
    val colors = SutraTheme.colors
    val accent = Color(0xFFC62828)
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val isLandscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE

    val messages by viewModel.vajraMessages.collectAsState()
    val isBusy by viewModel.isVajraBusy.collectAsState()
    val localNet by viewModel.localNetSummary.collectAsState()

    var selectedTab by remember { mutableIntStateOf(0) } // 0 = Console, 1 = Quick Ops Catalog
    var selectedCategory by remember { mutableIntStateOf(0) }
    var promptText by remember { mutableStateOf("") }
    val listState = rememberLazyListState()

    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(messages.lastIndex)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        SutraHeroBanner(
            title = "Vajra",
            subtitle = "Security Auditing, Hardening & Recon Workbench",
            accent = accent,
            icon = Icons.Default.Security,
            badgeLabel = "SENTINEL",
            isBusy = isBusy,
            onClear = { viewModel.clearVajraMessages() },
            trailingAction = {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = accent.copy(alpha = 0.14f),
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { viewModel.refreshLocalNetworkInfo() }
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(Icons.Default.Refresh, null, tint = accent, modifier = Modifier.size(13.dp))
                        Text("Scan Net", color = accent, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            },
            bottomStats = {
                SutraTelemetryPill("INTERFACE", localNet, accent, Modifier.weight(1f))
                SutraTelemetryPill("PLAYBOOKS", "${vajraQuickCategories.sumOf { it.ops.size }} Ready", colors.ink, Modifier.widthIn(min = 82.dp))
            }
        )

        if (!isLandscape) {
            SutraSegmentedTabs(
                tabs = listOf("Security Console", "Quick Ops (${vajraQuickCategories.size})"),
                selectedIndex = selectedTab,
                accent = accent,
                onSelect = { selectedTab = it }
            )
        }

        if (isLandscape) {
            Row(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                VajraQuickOpsPane(
                    selectedCategory = selectedCategory,
                    onSelectCategory = { selectedCategory = it },
                    accent = accent,
                    isBusy = isBusy,
                    onRunOp = { viewModel.sendVajraCommand(it) },
                    modifier = Modifier.weight(0.95f).fillMaxHeight()
                )
                VajraConsolePane(
                    messages = messages,
                    listState = listState,
                    accent = accent,
                    promptText = promptText,
                    onPromptChange = { promptText = it },
                    isBusy = isBusy,
                    onSend = {
                        val q = promptText
                        promptText = ""
                        viewModel.sendVajraCommand(q)
                    },
                    onCopy = {
                        clipboard.setText(AnnotatedString(it))
                        Toast.makeText(context, "Copied response", Toast.LENGTH_SHORT).show()
                    },
                    modifier = Modifier.weight(1.35f).fillMaxHeight()
                )
            }
        } else {
            if (selectedTab == 0) {
                VajraConsolePane(
                    messages = messages,
                    listState = listState,
                    accent = accent,
                    promptText = promptText,
                    onPromptChange = { promptText = it },
                    isBusy = isBusy,
                    onSend = {
                        val q = promptText
                        promptText = ""
                        viewModel.sendVajraCommand(q)
                    },
                    onCopy = {
                        clipboard.setText(AnnotatedString(it))
                        Toast.makeText(context, "Copied response", Toast.LENGTH_SHORT).show()
                    },
                    modifier = Modifier.weight(1f).fillMaxWidth()
                )
            } else {
                VajraQuickOpsPane(
                    selectedCategory = selectedCategory,
                    onSelectCategory = { selectedCategory = it },
                    accent = accent,
                    isBusy = isBusy,
                    onRunOp = { cmd ->
                        selectedTab = 0
                        viewModel.sendVajraCommand(cmd)
                    },
                    modifier = Modifier.weight(1f).fillMaxWidth()
                )
            }
        }
    }
}

@Composable
private fun VajraQuickOpsPane(
    selectedCategory: Int,
    onSelectCategory: (Int) -> Unit,
    accent: Color,
    isBusy: Boolean,
    onRunOp: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            vajraQuickCategories.forEachIndexed { idx, cat ->
                val selected = idx == selectedCategory
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = if (selected) accent else colors.surface,
                    border = BorderStroke(1.dp, if (selected) accent else colors.border),
                    modifier = Modifier
                        .clip(RoundedCornerShape(12.dp))
                        .clickable { onSelectCategory(idx) }
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp)
                    ) {
                        Icon(cat.icon, null, tint = if (selected) Color.White else accent, modifier = Modifier.size(14.dp))
                        Text(cat.title, color = if (selected) Color.White else colors.ink, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }

        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(vajraQuickCategories[selectedCategory].ops) { (label, desc, cmd) ->
                Surface(
                    shape = RoundedCornerShape(15.dp),
                    color = colors.surface,
                    border = BorderStroke(1.dp, colors.border),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(15.dp))
                        .clickable(enabled = !isBusy) { onRunOp(cmd) }
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(36.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(accent.copy(alpha = 0.12f)),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(vajraQuickCategories[selectedCategory].icon, null, tint = accent, modifier = Modifier.size(18.dp))
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(label, color = colors.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            Text(desc, color = colors.inkMuted, fontSize = 11.sp)
                        }
                        Surface(shape = RoundedCornerShape(8.dp), color = accent.copy(alpha = 0.14f)) {
                            Text("Run", color = accent, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun VajraConsolePane(
    messages: List<com.neuralai.agent.ui.AgentConsoleMsg>,
    listState: androidx.compose.foundation.lazy.LazyListState,
    accent: Color,
    promptText: String,
    onPromptChange: (String) -> Unit,
    isBusy: Boolean,
    onSend: () -> Unit,
    onCopy: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = colors.surfaceAlt.copy(alpha = 0.5f),
            border = BorderStroke(1.dp, colors.border),
            modifier = Modifier.weight(1f).fillMaxWidth()
        ) {
            LazyColumn(
                state = listState,
                contentPadding = PaddingValues(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(messages, key = { it.id }) { msg ->
                    AgentConsoleBubble(msg = msg, accent = accent, onCopy = onCopy)
                }
            }
        }

        AgentPromptBar(
            value = promptText,
            onValueChange = onPromptChange,
            placeholder = "Ask Vajra to audit, inspect, or harden...",
            accent = accent,
            isBusy = isBusy,
            onSend = onSend
        )
    }
}
