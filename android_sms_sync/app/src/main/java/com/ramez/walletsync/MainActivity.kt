package com.ramez.walletsync

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.BaseColumns
import android.provider.Telephony
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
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
    "https://sms-wallet-webhook.ramez-automations.workers.dev/sms-webhook"
private const val DEFAULT_SENDERS = "HSBC,BanK-AlAhly"
private const val DEFAULT_MAX_MESSAGES = "20"
private const val PREFS_NAME = "wallet_sms_sync_settings"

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
    MaterialTheme {
        Surface(modifier = Modifier.fillMaxSize()) {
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
    var expandedResultId by rememberSaveable {
        mutableStateOf<String?>(null)
    }
    val requestResults = remember {
        mutableStateListOf<RequestResult>()
    }

    fun startSync() {
        val config = SyncConfig.from(apiUrl, signingKey, maxMessages, senders)
        if (config == null) {
            status = "Enter a valid API URL, max count, and at least one sender."
            return
        }

        prefs.edit()
            .putString("apiUrl", apiUrl.trim())
            .putString("signingKey", signingKey)
            .putString("maxMessages", maxMessages.trim())
            .putString("senders", senders.trim())
            .apply()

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

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            startSync()
        } else {
            status = "SMS permission denied."
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Wallet SMS Sync", style = MaterialTheme.typography.headlineSmall)
        OutlinedTextField(
            value = apiUrl,
            onValueChange = { apiUrl = it },
            label = { Text("API URL") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = signingKey,
            onValueChange = { signingKey = it },
            label = { Text("Signing key") },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = maxMessages,
            onValueChange = { maxMessages = it },
            label = { Text("Last X messages") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = senders,
            onValueChange = { senders = it },
            label = { Text("Y senders, comma-separated") },
            singleLine = false,
            minLines = 2,
            modifier = Modifier.fillMaxWidth(),
        )
        Button(
            onClick = {
                val hasPermission = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.READ_SMS,
                ) == PackageManager.PERMISSION_GRANTED

                if (hasPermission) {
                    startSync()
                } else {
                    permissionLauncher.launch(Manifest.permission.READ_SMS)
                }
            },
            enabled = !isSyncing,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(if (isSyncing) "Syncing..." else "Sync SMS")
        }
        if (isSyncing) {
            CircularProgressIndicator()
        }
        Spacer(modifier = Modifier.height(4.dp))
        Text(status, style = MaterialTheme.typography.bodyMedium)
        if (requestResults.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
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
    }
}

@Composable
private fun RequestResultRow(
    result: RequestResult,
    expanded: Boolean,
    onClick: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            text = result.oneLine,
            style = MaterialTheme.typography.bodyMedium,
            maxLines = if (expanded) Int.MAX_VALUE else 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (expanded) {
            Text(
                text = result.details,
                style = MaterialTheme.typography.bodySmall,
            )
        }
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
    val oneLine: String,
    val details: String,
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
}

private val httpClient = OkHttpClient()
private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

private suspend fun syncRecentMessages(
    context: Context,
    config: SyncConfig,
    onProgress: (String) -> Unit,
    onResult: (RequestResult) -> Unit,
): SyncSummary = withContext(Dispatchers.IO) {
    val messages = readRecentSms(context, config)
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
    val statusLabel = if (postResult.ok) "OK" else "FAIL"
    val snippet = body
        .replace(Regex("\\s+"), " ")
        .take(60)
    val oneLine = "$statusLabel ${postResult.shortStatus} - $sender - $snippet"
    val details = buildString {
        appendLine("Sender: $sender")
        appendLine("Received: $receivedAt")
        appendLine("Message ID: $id")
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
        oneLine = oneLine,
        details = details,
    )
}

private fun hmacSha256Hex(secret: String, message: String): String {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
    return mac.doFinal(message.toByteArray(Charsets.UTF_8)).joinToString("") { byte ->
        "%02x".format(byte.toInt() and 0xff)
    }
}
