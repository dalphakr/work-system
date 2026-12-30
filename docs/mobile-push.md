# Push notifications on iPhone, iPad and Android

A signed-in device can receive a notification with Work System closed or the screen locked. The workspace server sends alerts directly to Apple Push Notification service (APNs) or Firebase Cloud Messaging (FCM). The device needs a matching app build, network access and system notification permission. You can configure either provider independently.

## Configure the workspace server

Use the credentials for the app builds you control. Keep provider keys on the server, outside the repository, app bundles, image layers and web root. Never distribute a private key to other workspace operators. If you maintain a separate distribution, use your own app identifiers, provisioning and credentials.

1. Place `push.json` in a private directory readable by the server account. Restrict the directory and credential files to that account. In a container, mount the directory read-only.
2. Set `WORK_SYSTEM_PUSH_CONFIG` to the absolute path of that file in the server process. The default is `push.json` in the server data directory. On the integrated Mac app this is `~/Library/Application Support/app.work-system.integrated/server/db/first/push.json`. The integrated launcher selects its own data directory. Keep the key files outside the database and its backups. File paths inside the configuration resolve relative to the configuration file.
3. Configure the same destinations on each server replica. Restart after changing settings or rotating credentials. The server applies the additive database migration at startup. Keep the normal workspace secret stable so the server can decrypt existing registrations.
4. Check the startup log for skipped destinations. If a destination is missing or invalid, the other configured platforms can still receive alerts. Existing in-app notifications continue without a push configuration.

This example uses production Apple certificates and one Firebase project. Replace the example number with the Firebase **project number**. Omit unused entries.

```json
{
  "apns": [
    {
      "platform": "iphone",
      "environment": "production",
      "topic": "app.work-system.mobile",
      "certificateFile": "iphone-chain.pem",
      "privateKeyFile": "iphone.key"
    },
    {
      "platform": "ipad",
      "environment": "production",
      "topic": "app.work-system.ipad",
      "certificateFile": "ipad-chain.pem",
      "privateKeyFile": "ipad.key"
    }
  ],
  "fcm": {
    "projectNumber": "123456789012",
    "serviceAccountFile": "messaging-service.json"
  }
}
```

## iPhone and iPad

Enable Push Notifications on each explicit App ID and regenerate its provisioning profile. Check the signed app's `aps-environment` entitlement against the build. Debug uses `development` and needs a server entry with `"environment": "sandbox"`. Release, including TestFlight, uses `production`. Configure one entry per app and environment that you serve. The topic must match the app's bundle identifier.

For [certificate authentication](https://developer.apple.com/help/account/capabilities/communicate-with-apns-using-a-tls-certificate/), place the PEM leaf and issuing intermediate certificates in order in the chain file. Use the matching private key in PEM format. Renew these certificates before expiry.

For [token authentication](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns), omit `certificateFile` and supply `teamId`, `keyId` and `privateKeyFile` pointing to your APNs signing key. Allow outbound HTTP/2 over TLS on port 443 to `api.push.apple.com` or `api.sandbox.push.apple.com` as appropriate.

## Android

1. [Register the app in Firebase](https://firebase.google.com/docs/android/setup) for each Android application ID you ship. The project must have the Firebase Cloud Messaging API enabled. Use an Android device or emulator with Google Play services.
2. Download the client configuration for the selected application ID. Point the relevant environment variable at its absolute path **before** running Gradle. A missing variable builds that variant without FCM. A mismatched file fails the build.

   | Variant | Application ID | Client configuration variable |
   | --- | --- | --- |
   | Debug | `app.worksystem.mobile.debug` | `WORK_SYSTEM_ANDROID_GOOGLE_SERVICES_DEBUG` |
   | Release | `app.worksystem.mobile` | `WORK_SYSTEM_ANDROID_GOOGLE_SERVICES_RELEASE` |

3. Follow the [Android build steps](../apps/mobile/README.md#android). The app packages the matching Firebase client options. Only the server uses the service account key. The SDK registers a [Firebase installation ID](https://firebase.google.com/docs/cloud-messaging/migrate/tokens-to-fids) after the workspace project number and system permission checks.
4. Use a dedicated [service account](https://firebase.google.com/docs/cloud-messaging/auth-server) for the same project. Grant it the [permission to send messages](https://docs.cloud.google.com/iam/docs/roles-permissions/firebasecloudmessaging) (`cloudmessaging.messages.create`). Set `serviceAccountFile` to its private JSON file and `projectNumber` to the numeric sender ID as a string. Allow outbound HTTPS to `oauth2.googleapis.com` and `fcm.googleapis.com`.

The server sends high-priority data messages via HTTP v1. The app checks the current signed-in binding and posts to Android's notification manager immediately. The system's notification channels, lock-screen privacy and [delivery controls](https://firebase.google.com/docs/cloud-messaging/android-message-priority) apply. After an Android **Force stop**, open Work System again to resume delivery.

## Confirm delivery

- Sign in to the configured build and allow notifications. Open **Settings → Notifications**. Recover a denied permission from the system settings. Check channel and account filters, quiet hours, Focus and system lock-screen settings.
- From a second test account, mention the recipient in an accessible thread. Repeat with a direct message after leaving the recipient app and locking the screen. Check for one alert per eligible device. Tap the alert and verify the exact post or reply opens and the inbox updates.
- Turn off **Show message previews** and wait for confirmation. The next alert should contain only **Work System** and **You have a new notification.** A failed sync can leave the previous setting active. Retry before relying on the change. Clear previously delivered notifications from the device if needed.
- Sign out and verify that a later message does not alert the old session. After a new sign-in, confirm that an old alert cannot open a conversation under the new account.

## Recognize the new settings

The same account and workspace are shown in the client before and after the update. The iPhone images show the content below the native toolbar.

| Device | Previous client | Updated client |
| --- | --- | --- |
| iPhone, alerts enabled | <img src="assets/mobile-alerts/ios-before-light.png" alt="iPhone settings with an in-app activity note" width="230"> | <img src="assets/mobile-alerts/ios-active-light.png" alt="Push alerts on with previews enabled" width="230"> |
| Android, previews disabled | <img src="assets/mobile-alerts/android-before-light.png" alt="Android settings with an in-app activity note" width="230"> | <img src="assets/mobile-alerts/android-off-light.png" alt="Push alerts on with a generic preview" width="230"> |
| iPad, retry needed | <img src="assets/mobile-alerts/ipad-before-sync-light.png" alt="Local preview setting switched off" width="342"> | <img src="assets/mobile-alerts/ipad-sync-light.png" alt="Previews are off locally and the server update needs a retry" width="342"> |

## Delivery and privacy

The server encrypts the device address and ties it to the authenticated session. Inbox writes and their delivery jobs commit together. A job contains identifiers and the settings at arrival. The worker loads the current authorized content, checks read state and reapplies current settings before sending. A later relaxation of those settings cannot restore previews or sounds disabled at arrival. The worker retries transient errors for up to ten minutes. It discards expired jobs, stale sessions and confirmed invalid destinations. Provider acceptance does not guarantee display. Devices catch up from the inbox on reconnect.

Apple or Google receives a delivery address, opaque routing data and the visible alert. Previews can include names, locations and message excerpts. Private Threads always use generic text. A push cannot authorize a read. On a tap, the app checks the signed-in account and requests the notification again using existing workspace permissions. A deleted or inaccessible destination cannot be opened through its alert.
