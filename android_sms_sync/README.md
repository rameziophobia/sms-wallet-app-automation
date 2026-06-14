# Wallet SMS Sync Android App

Small native Android app for syncing recent bank SMS messages to the existing
`/sms-webhook` worker endpoint.

The app is intentionally thin:

```txt
Read inbox SMS -> filter exact senders -> take newest N -> sign request -> POST
```

Parsing, routing, categorization, idempotency, and Wallet API writes stay in the
Cloudflare Worker.

## Build From VS Code / Terminal

This project does not require Android Studio, but it does require:

- JDK 17+
- Android SDK command-line tools
- Android platform/build tools for API 35

The included `./gradlew` script downloads Gradle 8.9 into this project the
first time it runs, so no global Gradle install is needed.

Once those are installed:

```bash
cd android_sms_sync
./gradlew assembleDebug
adb install app/build/outputs/apk/debug/app-debug.apk
```

From the repo root, you can build and install the debug APK in one step:

```bash
npm run android:push
# or choose a phone and launch after install
npm run android:push -- --device R58N123456A --launch
```

On this Mac, the shell currently does not expose Java or the Android SDK. A
VS Code-only setup path is:

```bash
brew install --cask temurin
brew install --cask android-commandlinetools
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"
```

## App Settings

On the phone, enter:

- API URL, for example `https://sms-wallet-webhook.ramez-automations.workers.dev/sms-webhook`
- SMS Gate signing key, matching `SMS_GATE_SIGNING_KEY` in the worker
- Max messages to sync
- Comma-separated sender names, for example `HSBC,BanK-AlAhly`

The app sends the same JSON shape as SMS Gate:

```json
{
  "event": "sms:received",
  "payload": {
    "sender": "HSBC",
    "message": "message body",
    "receivedAt": "2026-06-14T12:00:00.000Z",
    "messageId": "123"
  }
}
```

Each request includes:

```txt
X-Timestamp: current epoch milliseconds
X-Signature: HMAC-SHA256 hex over rawBody + timestamp
```
