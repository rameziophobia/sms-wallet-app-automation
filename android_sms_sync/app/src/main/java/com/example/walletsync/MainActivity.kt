package com.example.walletsync

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.BaseColumns
import android.provider.Telephony
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

private const val DEFAULT_API_URL =
    "https://sms-wallet-webhook.example.workers.dev/sms-webhook"
private const val DEFAULT_SENDERS = "HSBC,BanK-AlAhly"
private const val DEFAULT_MAX_MESSAGES = "20"
private const val PREFS_NAME = "wallet_sms_sync_settings"

private val appColorScheme = lightColorScheme(
    primary = Color(0xFF1F6FEB),
    background = Color(0xFFF6F8FA),
    surface = Color.White,
    surfaceVariant = Color(0xFFEFF3F7),
    onSurface = Color(0xFF1F2328),
    onSurfaceVariant = Color(0xFF59636E),
)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            WalletSmsSyncApp()
        }
    }
}

@Composable
private fun WalletSmsSyncApp() {
    MaterialTheme(colorScheme = appColorScheme) {
        Surface(
            modifier = Modifier.fillMaxSize(),
            color = MaterialTheme.colorScheme.background,
        ) {
            SyncScreen()
        }
    }
}

@Composable
private fun SyncScreen() {
    val context = LocalContext.current
    val prefs = remember {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }
    val scope = rememberCoroutineScope()

    var apiUrl by rememberSaveable {
        mutableStateOf(prefs.getString("apiUrl", DEFAULT_API_URL) ?: DEFAULT_API_URL)
    }
    var signingKey by rememberSaveable {
        mutableStateOf(prefs.getString("signingKey", "") ?: "")
    }
    var maxMessages by rememberSaveable {
        mutableStateOf(prefs.getString("maxMessages", DEFAULT_MAX_MESSAGES) ?: DEFAULT_MAX_MESSAGES)
    }
    var senders by rememberSaveable {
        mutableStateOf(prefs.getString("senders", DEFAULT_SENDERS) ?: DEFAULT_SENDERS)
    }
    var status by rememberSaveable {
        mutableStateOf("Ready")
    }
    var isSyncing by rememberSaveable {
        mutableStateOf(false)
    }
    var isLoadingMessages by rememberSaveable {
        mutableStateOf(false)
    }
    var expandedResultId by rememberSaveable {
        mutableStateOf<String?>(null)
    }
    var pendingPermissionAction by remember {
        mutableStateOf<PendingPermissionAction?>(null)
    }
    val requestResults = remember {
        mutableStateListOf<RequestResult>()
    }
    val candidateMessages = remember {
        mutableStateListOf<SmsMessage>()
    }
    val selectedMessageIds = remember {
        mutableStateListOf<String>()
    }

    fun saveSettings() {
        prefs.edit()
            .putString("apiUrl", apiUrl.trim())
            .putString("signingKey", signingKey)
            .putString("maxMessages", maxMessages.trim())
            .putString("senders", senders.trim())
            .apply()
    }

    fun validatedConfig(): SyncConfig? {
        val config = SyncConfig.from(apiUrl, signingKey, maxMessages, senders)
        if (config == null) {
            status = "Enter a valid API URL, max count, and at least one sender."
            return null
        }

        saveSettings()
        return config
    }

    fun startSyncRecent() {
        val config = validatedConfig() ?: return

        isSyncing = true
        status = "Reading SMS..."
        expandedResultId = null
        requestResults.clear()

        scope.launch {
            val result = runCatching {
                syncRecentMessages(
                    context = context.applicationContext,
                    config = config,
                    onProgress = { progress -> status = progress },
                    onResult = { requestResult -> requestResults += requestResult },
                )
            }

            status = result.fold(
                onSuccess = { summary ->
                    "Done. Found ${summary.found}, synced ${summary.synced}, failed ${summary.failed}."
                },
                onFailure = { error ->
                    "Sync failed: ${error.message ?: error::class.java.simpleName}"
                },
            )
            isSyncing = false
        }
    }

    fun loadMessagesForSelection() {
        val config = validatedConfig() ?: return

        isLoadingMessages = true
        status = "Loading matching SMS..."
        candidateMessages.clear()
        selectedMessageIds.clear()

        scope.launch {
            val result = runCatching {
                withContext(Dispatchers.IO) {
                    readRecentSms(
                        context = context.applicationContext,
                        config = config,
                    )
                }
            }

            result.fold(
                onSuccess = { messages ->
                    candidateMessages.addAll(messages)
                    status = "Loaded ${messages.size} messages. Select the ones to sync."
                },
                onFailure = { error ->
                    status = "Load failed: ${error.message ?: error::class.java.simpleName}"
                },
            )
            isLoadingMessages = false
        }
    }

    fun startSyncSelected() {
        val config = validatedConfig() ?: return
        val selectedMessages = candidateMessages.filter { it.id in selectedMessageIds }

        if (selectedMessages.isEmpty()) {
            status = "Select at least one message to sync."
            return
        }

        isSyncing = true
        status = "Syncing selected messages..."
        expandedResultId = null
        requestResults.clear()

        scope.launch {
            val result = runCatching {
                syncMessages(
                    messages = selectedMessages,
                    config = config,
                    onProgress = { progress -> status = progress },
                    onResult = { requestResult -> requestResults += requestResult },
                )
            }

            status = result.fold(
                onSuccess = { summary ->
                    "Done. Selected ${summary.found}, synced ${summary.synced}, failed ${summary.failed}."
                },
                onFailure = { error ->
                    "Sync failed: ${error.message ?: error::class.java.simpleName}"
                },
            )
            isSyncing = false
        }
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            when (pendingPermissionAction) {
                PendingPermissionAction.SyncRecent -> startSyncRecent()
                PendingPermissionAction.LoadMessages -> loadMessagesForSelection()
                null -> status = "SMS permission granted."
            }
        } else {
            status = "SMS permission denied."
        }
        pendingPermissionAction = null
    }

    fun runWithSmsPermission(action: PendingPermissionAction) {
        val hasPermission = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_SMS,
        ) == PackageManager.PERMISSION_GRANTED

        if (hasPermission) {
            when (action) {
                PendingPermissionAction.SyncRecent -> startSyncRecent()
                PendingPermissionAction.LoadMessages -> loadMessagesForSelection()
            }
        } else {
            pendingPermissionAction = action
            permissionLauncher.launch(Manifest.permission.READ_SMS)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        AppHeader()
        SettingsPanel(
            apiUrl = apiUrl,
            onApiUrlChange = { apiUrl = it },
            signingKey = signingKey,
            onSigningKeyChange = { signingKey = it },
            maxMessages = maxMessages,
            onMaxMessagesChange = { maxMessages = it },
            senders = senders,
            onSendersChange = { senders = it },
        )
        SyncActionsPanel(
            maxMessages = maxMessages,
            isSyncing = isSyncing,
            isLoadingMessages = isLoadingMessages,
            onSyncRecent = { runWithSmsPermission(PendingPermissionAction.SyncRecent) },
            onLoadMessages = { runWithSmsPermission(PendingPermissionAction.LoadMessages) },
        )
        StatusBanner(status)
        if (requestResults.isNotEmpty()) {
            Spacer(modifier = Modifier.height(2.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "Results",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "${requestResults.size}",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                requestResults.forEach { result ->
                    RequestResultRow(
                        result = result,
                        expanded = expandedResultId == result.id,
                        onClick = {
                            expandedResultId =
                                if (expandedResultId == result.id) null else result.id
                        },
                    )
                }
            }
        }
        if (candidateMessages.isNotEmpty()) {
            Spacer(modifier = Modifier.height(2.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "Choose messages",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "${candidateMessages.size} loaded",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(8.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, Color(0xFFD8DEE4)),
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                "${selectedMessageIds.size} selected",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                "Review the list, then sync only what you choose.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        StatusPill(
                            status = if (selectedMessageIds.isEmpty()) "none" else "ready",
                            tone = if (selectedMessageIds.isEmpty()) StatusTone.Neutral else StatusTone.Info,
                        )
                    }
                    Button(
                        onClick = { startSyncSelected() },
                        enabled = !isSyncing && selectedMessageIds.isNotEmpty(),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("Sync selected")
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedButton(
                            onClick = {
                                selectedMessageIds.clear()
                                selectedMessageIds.addAll(candidateMessages.map { it.id })
                            },
                            enabled = selectedMessageIds.size != candidateMessages.size,
                            modifier = Modifier.weight(1f),
                        ) {
                            Text("Select all")
                        }
                        OutlinedButton(
                            onClick = { selectedMessageIds.clear() },
                            enabled = selectedMessageIds.isNotEmpty(),
                            modifier = Modifier.weight(1f),
                        ) {
                            Text("Clear")
                        }
                    }
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                candidateMessages.forEach { message ->
                    SelectableSmsRow(
                        message = message,
                        selected = message.id in selectedMessageIds,
                        onToggle = {
                            if (message.id in selectedMessageIds) {
                                selectedMessageIds.remove(message.id)
                            } else {
                                selectedMessageIds.add(message.id)
                            }
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun AppHeader() {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    "Wallet SMS Sync",
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "Review, select, and post bank SMS messages.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            StatusPill("SMS", StatusTone.Info)
        }
    }
}

@Composable
private fun SettingsPanel(
    apiUrl: String,
    onApiUrlChange: (String) -> Unit,
    signingKey: String,
    onSigningKeyChange: (String) -> Unit,
    maxMessages: String,
    onMaxMessagesChange: (String) -> Unit,
    senders: String,
    onSendersChange: (String) -> Unit,
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(8.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, Color(0xFFD8DEE4)),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            PanelHeading(
                title = "Connection",
                subtitle = "Saved on this device after each valid run.",
            )
            OutlinedTextField(
                value = apiUrl,
                onValueChange = onApiUrlChange,
                label = { Text("API URL") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = signingKey,
                onValueChange = onSigningKeyChange,
                label = { Text("Signing key") },
                singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                modifier = Modifier.fillMaxWidth(),
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = maxMessages,
                    onValueChange = onMaxMessagesChange,
                    label = { Text("Load") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.weight(0.42f),
                )
                OutlinedTextField(
                    value = senders,
                    onValueChange = onSendersChange,
                    label = { Text("Senders") },
                    singleLine = true,
                    modifier = Modifier.weight(0.58f),
                )
            }
        }
    }
}

@Composable
private fun SyncActionsPanel(
    maxMessages: String,
    isSyncing: Boolean,
    isLoadingMessages: Boolean,
    onSyncRecent: () -> Unit,
    onLoadMessages: () -> Unit,
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(8.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, Color(0xFFD8DEE4)),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            PanelHeading(
                title = "Sync",
                subtitle = "Post immediately or choose exact messages first.",
            )
            Button(
                onClick = onSyncRecent,
                enabled = !isSyncing,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (isSyncing) "Syncing..." else "Sync last $maxMessages")
            }
            OutlinedButton(
                onClick = onLoadMessages,
                enabled = !isSyncing && !isLoadingMessages,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (isLoadingMessages) "Loading messages..." else "Choose specific messages")
            }
            if (isSyncing || isLoadingMessages) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(22.dp))
                    Text(
                        if (isSyncing) "Posting messages" else "Reading inbox",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun PanelHeading(title: String, subtitle: String) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
            title,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
        )
        Text(
            subtitle,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun StatusBanner(status: String) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(8.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            StatusPill(status.statusBannerLabel(), status.statusBannerTone())
            Text(
                status,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun SelectableSmsRow(
    message: SmsMessage,
    selected: Boolean,
    onToggle: () -> Unit,
) {
    val meta = message.displayMeta()
    val selectedBackground = Color(0xFFEAF2FF)
    val selectedBorder = Color(0xFF8DB8FF)

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onToggle),
        shape = RoundedCornerShape(8.dp),
        color = if (selected) selectedBackground else MaterialTheme.colorScheme.surface,
        border = BorderStroke(
            width = if (selected) 2.dp else 1.dp,
            color = if (selected) selectedBorder else Color(0xFFD8DEE4),
        ),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.Top,
        ) {
            Checkbox(
                checked = selected,
                onCheckedChange = { onToggle() },
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = message.sender,
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = meta.receivedLabel,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                    )
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (meta.amountLabel != null) {
                        AmountPill(meta.amountLabel)
                    }
                    Text(
                        text = meta.primaryLabel,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
                Text(
                    text = meta.preview,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun AmountPill(amount: String) {
    Surface(
        shape = RoundedCornerShape(999.dp),
        color = Color(0xFFE8F5EE),
        border = BorderStroke(1.dp, Color(0xFFB7E2C5)),
    ) {
        Text(
            text = amount,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            style = MaterialTheme.typography.labelSmall,
            color = Color(0xFF176A3A),
            fontWeight = FontWeight.Bold,
            maxLines = 1,
        )
    }
}

@Composable
private fun RequestResultRow(
    result: RequestResult,
    expanded: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(8.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, Color(0xFFD8DEE4)),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                StatusPill(result.statusText, result.statusTone)
                Text(
                    text = result.oneLine,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (expanded) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(6.dp),
                    color = Color(0xFFF6F8FA),
                ) {
                    Text(
                        text = result.details,
                        modifier = Modifier.padding(10.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }
    }
}

@Composable
private fun StatusPill(status: String, tone: StatusTone) {
    val colors = tone.colors()
    Surface(
        shape = RoundedCornerShape(999.dp),
        color = colors.background,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Text(
            text = status.uppercase(Locale.US),
            modifier = Modifier
                .defaultMinSize(minWidth = 72.dp)
                .padding(horizontal = 10.dp, vertical = 4.dp),
            style = MaterialTheme.typography.labelSmall,
            color = colors.content,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private data class SyncConfig(
    val apiUrl: String,
    val signingKey: String,
    val maxMessages: Int,
    val senders: Set<String>,
) {
    companion object {
        fun from(
            apiUrl: String,
            signingKey: String,
            maxMessages: String,
            senders: String,
        ): SyncConfig? {
            val trimmedUrl = apiUrl.trim()
            val parsedMax = maxMessages.trim().toIntOrNull()
            val parsedSenders = senders
                .split(",")
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .toSet()

            if (!trimmedUrl.startsWith("https://")) return null
            if (parsedMax == null || parsedMax < 1) return null
            if (parsedSenders.isEmpty()) return null

            return SyncConfig(
                apiUrl = trimmedUrl,
                signingKey = signingKey,
                maxMessages = parsedMax,
                senders = parsedSenders,
            )
        }
    }
}

private data class SmsMessage(
    val id: String,
    val sender: String,
    val body: String,
    val receivedAt: String,
)

private data class SmsDisplayMeta(
    val amountLabel: String?,
    val primaryLabel: String,
    val preview: String,
    val receivedLabel: String,
)

private fun SmsMessage.displayMeta(): SmsDisplayMeta {
    val compactBody = body.replace(Regex("\\s+"), " ").trim()
    val merchant = extractMerchantLabel(compactBody)

    return SmsDisplayMeta(
        amountLabel = extractAmountLabel(compactBody),
        primaryLabel = merchant ?: sender,
        preview = cleanSmsPreview(compactBody),
        receivedLabel = formatReceivedAtLabel(receivedAt),
    )
}

private fun extractAmountLabel(body: String): String? {
    val currencyFirst = Regex("\\b([A-Z]{3})\\s*([\\d,]+(?:\\.\\d{1,2})?)").find(body)
    if (currencyFirst != null) {
        return "${currencyFirst.groupValues[1]} ${currencyFirst.groupValues[2]}"
    }

    val nbeAmount = Regex("([\\d,]+(?:\\.\\d{1,2})?)\\s*(?:EGP|جم)").find(body)
    return nbeAmount?.let { "EGP ${it.groupValues[1]}" }
}

private fun extractMerchantLabel(body: String): String? {
    if (body.contains("Cashback", ignoreCase = true)) return "HSBC Cashback"

    Regex("\\bat\\s+(.+?)(?:\\. Your available|$)", RegexOption.IGNORE_CASE)
        .find(body)
        ?.groupValues
        ?.getOrNull(1)
        ?.trim()
        ?.takeIf { it.isNotBlank() }
        ?.let { return it }

    Regex("عند\\s+(.+?)\\s+يوم").find(body)
        ?.groupValues
        ?.getOrNull(1)
        ?.trim()
        ?.takeIf { it.isNotBlank() }
        ?.let { return it }

    return null
}

private fun cleanSmsPreview(body: String): String =
    body
        .replace(Regex("\\.?\\s*Your available (?:limit|balance) is\\s+[A-Z]{3}\\s*[\\d.,]+\\.?"), "")
        .replace(Regex("\\s+المتاح\\s+[\\d.,]+\\s*جم.*$"), "")
        .trim()

private fun formatReceivedAtLabel(receivedAt: String): String {
    val parser = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
        timeZone = TimeZone.getTimeZone("UTC")
    }
    val parsed = runCatching { parser.parse(receivedAt) }.getOrNull()
        ?: return receivedAt.take(16)

    return SimpleDateFormat("MMM d, HH:mm", Locale.US).format(parsed)
}

private enum class PendingPermissionAction {
    SyncRecent,
    LoadMessages,
}

private data class SyncSummary(
    val found: Int,
    val synced: Int,
    val failed: Int,
)

private data class RequestResult(
    val id: String,
    val ok: Boolean,
    val sender: String,
    val receivedAt: String,
    val statusText: String,
    val statusTone: StatusTone,
    val oneLine: String,
    val details: String,
)

private enum class StatusTone {
    Success,
    Warning,
    Info,
    Error,
    Neutral,
}

private data class StatusColors(
    val background: Color,
    val content: Color,
    val border: Color,
)

private data class PostResult(
    val ok: Boolean,
    val statusCode: Int?,
    val statusMessage: String?,
    val requestBody: String,
    val responseBody: String?,
    val error: String?,
) {
    val shortStatus: String
        get() = when {
            statusCode != null -> "$statusCode ${statusMessage.orEmpty()}".trim()
            error != null -> "ERROR"
            else -> "NO RESPONSE"
        }

    val workerStatus: String?
        get() = responseField("status") ?: responseField("error")

    private fun responseField(name: String): String? {
        val body = responseBody ?: return null
        return runCatching {
            JSONObject(body).optString(name).takeIf { it.isNotBlank() }
        }.getOrNull()
    }
}

private val httpClient = OkHttpClient()
private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

private suspend fun syncRecentMessages(
    context: Context,
    config: SyncConfig,
    onProgress: (String) -> Unit,
    onResult: (RequestResult) -> Unit,
): SyncSummary = withContext(Dispatchers.IO) {
    syncMessages(
        messages = readRecentSms(context, config),
        config = config,
        onProgress = onProgress,
        onResult = onResult,
    )
}

private suspend fun syncMessages(
    messages: List<SmsMessage>,
    config: SyncConfig,
    onProgress: (String) -> Unit,
    onResult: (RequestResult) -> Unit,
): SyncSummary = withContext(Dispatchers.IO) {
    var synced = 0
    var failed = 0

    messages.forEachIndexed { index, message ->
        withContext(Dispatchers.Main) {
            onProgress("Syncing ${index + 1}/${messages.size} from ${message.sender}...")
        }
        val postResult = postSms(config, message)
        if (postResult.ok) {
            synced += 1
        } else {
            failed += 1
        }
        withContext(Dispatchers.Main) {
            onResult(message.toRequestResult(postResult))
        }
    }

    SyncSummary(found = messages.size, synced = synced, failed = failed)
}

private fun readRecentSms(context: Context, config: SyncConfig): List<SmsMessage> {
    val projection = arrayOf(
        BaseColumns._ID,
        Telephony.Sms.ADDRESS,
        Telephony.Sms.BODY,
        Telephony.Sms.DATE,
    )
    val selection = config.senders.joinToString(" OR ") {
        "${Telephony.Sms.ADDRESS} = ?"
    }
    val selectionArgs = config.senders.toTypedArray()
    val sortOrder = "${Telephony.Sms.DATE} DESC"
    val messages = mutableListOf<SmsMessage>()
    val utcFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
        timeZone = TimeZone.getTimeZone("UTC")
    }

    context.contentResolver.query(
        Telephony.Sms.Inbox.CONTENT_URI,
        projection,
        selection,
        selectionArgs,
        sortOrder,
    )?.use { cursor ->
        val idIndex = cursor.getColumnIndexOrThrow(BaseColumns._ID)
        val senderIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
        val bodyIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.BODY)
        val dateIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.DATE)

        while (cursor.moveToNext() && messages.size < config.maxMessages) {
            val sender = cursor.getString(senderIndex) ?: continue
            val body = cursor.getString(bodyIndex) ?: continue
            val dateMillis = cursor.getLong(dateIndex)

            messages += SmsMessage(
                id = cursor.getLong(idIndex).toString(),
                sender = sender,
                body = body,
                receivedAt = utcFormat.format(Date(dateMillis)),
            )
        }
    }

    return messages
}

private fun postSms(config: SyncConfig, message: SmsMessage): PostResult {
    val bodyJson = JSONObject()
        .put("event", "sms:received")
        .put(
            "payload",
            JSONObject()
                .put("sender", message.sender)
                .put("message", message.body)
                .put("receivedAt", message.receivedAt)
                .put("messageId", message.id),
        )
        .toString()

    val timestamp = System.currentTimeMillis().toString()
    val requestBuilder = Request.Builder()
        .url(config.apiUrl)
        .post(bodyJson.toRequestBody(jsonMediaType))
        .header("Content-Type", "application/json")

    if (config.signingKey.isNotBlank()) {
        requestBuilder
            .header("X-Timestamp", timestamp)
            .header("X-Signature", hmacSha256Hex(config.signingKey, bodyJson + timestamp))
    }

    return runCatching {
        httpClient.newCall(requestBuilder.build()).execute().use { response ->
            PostResult(
                ok = response.isSuccessful,
                statusCode = response.code,
                statusMessage = response.message,
                requestBody = bodyJson,
                responseBody = response.body?.string(),
                error = null,
            )
        }
    }.getOrElse { error ->
        PostResult(
            ok = false,
            statusCode = null,
            statusMessage = null,
            requestBody = bodyJson,
            responseBody = null,
            error = error.message ?: error::class.java.simpleName,
        )
    }
}

private fun SmsMessage.toRequestResult(postResult: PostResult): RequestResult {
    val statusText = postResult.displayStatus()
    val statusTone = statusText.statusTone(postResult.ok)
    val snippet = body
        .replace(Regex("\\s+"), " ")
        .take(90)
    val oneLine = "$sender - $snippet"
    val details = buildString {
        appendLine("Sender: $sender")
        appendLine("Received: $receivedAt")
        appendLine("Message ID: $id")
        appendLine("Status: $statusText")
        appendLine("HTTP: ${postResult.shortStatus}")
        if (postResult.error != null) {
            appendLine("Error: ${postResult.error}")
        }
        appendLine()
        appendLine("SMS")
        appendLine(body)
        appendLine()
        appendLine("Request")
        appendLine(postResult.requestBody)
        appendLine()
        appendLine("Response")
        appendLine(postResult.responseBody ?: "")
    }

    return RequestResult(
        id = id,
        ok = postResult.ok,
        sender = sender,
        receivedAt = receivedAt,
        statusText = statusText,
        statusTone = statusTone,
        oneLine = oneLine,
        details = details,
    )
}

private fun PostResult.displayStatus(): String {
    val parsedStatus = workerStatus?.trim()?.lowercase(Locale.US)
    return when {
        !parsedStatus.isNullOrBlank() -> parsedStatus
        error != null -> "error"
        ok -> "posted"
        else -> "failed"
    }
}

private fun String.statusTone(ok: Boolean): StatusTone =
    when (lowercase(Locale.US)) {
        "posted" -> StatusTone.Success
        "duplicate" -> StatusTone.Warning
        "skipped" -> StatusTone.Info
        "error", "failed", "internal_error", "invalid_json", "method_not_allowed" -> StatusTone.Error
        else -> if (ok) StatusTone.Neutral else StatusTone.Error
    }

private fun String.statusBannerLabel(): String {
    val normalized = lowercase(Locale.US)
    return when {
        normalized.startsWith("done") -> "done"
        normalized.contains("failed") || normalized.contains("denied") -> "error"
        normalized.contains("syncing") -> "sync"
        normalized.contains("loading") || normalized.contains("loaded") -> "load"
        normalized == "ready" -> "ready"
        else -> "status"
    }
}

private fun String.statusBannerTone(): StatusTone {
    val normalized = lowercase(Locale.US)
    return when {
        normalized.startsWith("done") -> StatusTone.Success
        normalized.contains("failed") || normalized.contains("denied") -> StatusTone.Error
        normalized.contains("syncing") || normalized.contains("loading") -> StatusTone.Info
        normalized.contains("loaded") -> StatusTone.Info
        else -> StatusTone.Neutral
    }
}

private fun StatusTone.colors(): StatusColors =
    when (this) {
        StatusTone.Success -> StatusColors(
            background = Color(0xFFE8F5EE),
            content = Color(0xFF176A3A),
            border = Color(0xFFB7E2C5),
        )
        StatusTone.Warning -> StatusColors(
            background = Color(0xFFFFF4D6),
            content = Color(0xFF8A5A00),
            border = Color(0xFFF0D48A),
        )
        StatusTone.Info -> StatusColors(
            background = Color(0xFFEAF2FF),
            content = Color(0xFF245CA8),
            border = Color(0xFFC4D8FF),
        )
        StatusTone.Error -> StatusColors(
            background = Color(0xFFFDECEC),
            content = Color(0xFFB42318),
            border = Color(0xFFF4B8B0),
        )
        StatusTone.Neutral -> StatusColors(
            background = Color(0xFFF1F3F5),
            content = Color(0xFF59636E),
            border = Color(0xFFD8DEE4),
        )
    }

private fun hmacSha256Hex(secret: String, message: String): String {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
    return mac.doFinal(message.toByteArray(Charsets.UTF_8)).joinToString("") { byte ->
        "%02x".format(byte.toInt() and 0xff)
    }
}
