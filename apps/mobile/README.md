# Work System for iPhone and Android

Open an existing Work System workspace from your phone. Write private notes, read and reply to threads, follow conversations, share messages, react, save items for later and search across the workspace. You can follow a project link into a file or a database record and return to your conversation.

## Connect

1. Update the workspace server and finish setup, including the first shared model. Use a server from the same release as the app for GitHub file access, issue editing, thread summary resets and publication checks across devices.
2. In the phone app, enter the workspace HTTPS address or paste an invitation link. For a local server on a trusted network, use its LAN address and confirm the HTTP warning.
3. Use your workspace account. An invitation sets up a new account. To reset a password, paste the link from the recovery email in the workspace address field.

Project files come from the workspace’s GitHub App. You can leave your computer off when the workspace server runs elsewhere. Push local changes to the linked repository to make them available on the phone. The file browser opens the default branch. A link to a specific revision stays on that revision. The file menu can save a separate copy to the device.

| Area | Mobile behavior |
| --- | --- |
| Conversations | Workspace and project channels, direct and group messages, threads and nested replies, attachments, mentions, saved items, issues and activity |
| Issues | Create an issue or update its title, assignee, due date, priority and status with your existing project permissions |
| Files | Read Markdown, text, code, images, audio, video and PDF documents with the bundled readers |
| Structured Data | Browse tables and views, check individual records and references, inspect schemas and query available metrics |
| Access | The server checks the current member’s permissions. Cloud Agent mentions use workspace connections. You can read synced Private Threads and write private notes and replies. Local Agent execution and community plugin installation are excluded. |

File and database views are read-only. If you have permission to post, you can discuss a file, table or metric without changing it. You can send direct messages to people and groups. The app receives workspace events while it is open and catches up after reconnecting. When your workspace and app build support [push notifications](../../docs/mobile-push.md), allow alerts after signing in. You can then receive a reply or mention while the phone is locked or the app is closed. Tap the alert to open the conversation.

Open **Settings → Notifications** to check this device or change **Show message previews**. Turning previews off keeps names, locations and messages out of future alerts once the change syncs. If a sync warning appears, use **Try again**. Your existing workspace and channel settings still determine which alerts arrive.

## Work in a thread

- **Read new replies at your pace.** While you are reading older messages, use **New replies** to return to the latest one. Your unsent text stays in the composer.
- **Choose who sees a reply.** Use **Also send to** to share that reply with the channel. The next reply stays in the thread unless you select the option again.
- **See who reacted.** Hold a reaction, then switch between emoji to see the people behind each count. Tap a reaction on the message to add or remove your own. Checked emoji in **Add reaction** are yours.
- **Find the source of a number.** Open the query menu in a posted report and choose **View query** to see the SQL, result rows and the time returned by the server when available. Dismiss the sheet to return to the same post. The copy of the report in Files keeps its own filters.

To reset an edited summary, open **View context**, choose the section and confirm the reset. If someone changed the summary in the meantime, reopen it to see their edit. A reset applies only to the version you confirmed and leaves the conversation intact.

### When a status change affects a pull request

You can update an issue on your phone even if it has a linked pull request. If setting **Need review** would publish a draft for review, **Closed** would close a pull request, or **Completed** would merge files or apply data, make that change on desktop. For example, you can still choose **Need review** on your phone when the pull request is already open for review.

The server checks the links again when you save. If another person has just linked a pull request that requires one of these actions, the whole edit stays unsaved. Your draft remains available so you can keep the previous status and save your other edits.

## Build

The native targets package the mobile client and reader assets locally. From the repository root, install the pinned workspace dependencies and build those assets before running either target. Rebuild after changing a shared screen or reader.

```sh
pnpm install --frozen-lockfile
pnpm --filter @work-system/mobile check
```

### iPhone

Xcode reuses the prepared client in `apps/mobile/dist`. A direct build from a clean checkout needs Node.js and npm or pnpm on the build path. If the client is missing, Xcode installs the mobile dependencies from the frozen lockfile on an empty checkout and builds the client before copying resources. After editing the client, run the build above again.

Open [WorkSystem.xcodeproj](ios/WorkSystem.xcodeproj) in Xcode 26 or later. Select **WorkSystem** and an iPhone simulator. The deployment target is iOS 16.4. On iOS 26, the app uses the system’s Liquid Glass navigation, tab bar and menus. For a physical phone, configure signing with your development team and select that device. Use an App ID and provisioning profile with Push Notifications enabled. Debug selects the APNs sandbox. Release selects production. The simulator build cannot be installed on a phone.

### Android

Use JDK 21 and Android SDK platform 37. The minimum Android API level is 28. Set `ANDROID_HOME` and ensure the device has a current Android System WebView. To enable push, supply the [Firebase client file for each build variant](../../docs/mobile-push.md#android). Without that file the variant omits Firebase Messaging and runs with in-app notifications.

```sh
cd apps/mobile/android
./gradlew --no-daemon :app:testDebugUnitTest :app:assembleDebug :app:bundleRelease
```

The debug APK is written to `app/build/outputs/apk/debug/app-debug.apk`. The release bundle in `app/build/outputs/bundle/release/` requires release signing for distribution. The debug application ID has a separate `.debug` suffix.

## Integration tests

Run these from the repository root after building. Local WebKit and Chromium runs exercise the bundled mobile interface with a test transport. Use the native suites to verify the platform session store, navigation, keyboard and system controls.

```sh
pnpm exec playwright install chromium webkit
pnpm exec playwright test -c apps/mobile/playwright.config.ts push.spec.ts push-settings.spec.ts
bash apps/mobile/scripts/check-fcm.sh
pnpm exec playwright test -c apps/mobile/playwright.config.ts chat.spec.ts journeys.spec.ts arrivals.spec.ts reactions.spec.ts
pnpm exec playwright test -c apps/mobile/playwright.config.ts issue-guard.spec.ts issue-pages.spec.ts discussions.spec.ts private-threads.spec.ts --project=chromium
MOBILE_CAPTURE=1 pnpm exec playwright test -c apps/mobile/playwright.config.ts baseline.spec.ts
MOBILE_MEDIA_LIMITS=1 pnpm exec playwright test -c apps/mobile/playwright.config.ts limits.spec.ts --project=chromium
```

On a Mac with an installed iPhone simulator runtime, run `bash apps/mobile/scripts/simulator.sh`. It creates a temporary simulator, builds the simulator app and an unsigned device target, runs XCTest against a disposable workspace and removes the simulator. Set `MOBILE_ARTIFACTS` to save the simulator app and screen attachments in a specific folder.

The default run exercises all three suites. CI gives each suite its own simulator and disposable server. `PhoneFlow` covers account navigation and conversations. `ReaderFlow` opens GitHub files, tables and attachments. `RecoveryFlow` keeps the original post, interrupted delivery, later draft, live reply and linked issue checks together across restarts. To reproduce just one CI job, set `MOBILE_IPHONE_SUITE` to the corresponding suite name.

On a dedicated Android emulator, install and open a fresh debug app before starting the native suite. Replace the example serial with the emulator’s serial. Use a fresh installation for each flow.

```sh
MOBILE_ANDROID_SERIAL=emulator-5554 pnpm exec playwright test -c apps/mobile/playwright.config.ts '/android\.spec\.ts$' --project=chromium
```

To check delivery between two devices, open fresh debug installations on two dedicated emulators. The test holds the response after the server stores the message and then checks for a single copy on the other phone.

```sh
MOBILE_ANDROID_SERIAL=emulator-5554 MOBILE_PEER_SERIAL=emulator-5556 \
  pnpm exec playwright test -c apps/mobile/playwright.config.ts peers.spec.ts \
  --project=chromium -g 'an attachment reaches a suspended second phone'
```

The suites create temporary accounts, a Git repository, PostgreSQL data and test GitHub responses. Production servers, personal accounts and real GitHub App secrets are unnecessary. The [Mobile workflow](../../.github/workflows/mobile.yml) builds both targets and retains its test artifacts for seven days.

To exercise named queries, dropdowns and metrics with the server's packaged readers, point `WORK_SYSTEM_REFERENCE_PACKAGES` at the included catalog built from this revision. The test reads the same report as a post and as a file. Run the following commands from a clean checkout with the dependencies installed.

```sh
pnpm --filter @work-system/server exec tsx "$PWD/ops/package-included-plugins.mjs" "$PWD" "$(command -v pnpm)"
WORK_SYSTEM_REFERENCE_PACKAGES="$PWD/apps/server/dist/included-plugins" \
  pnpm exec playwright test -c apps/mobile/playwright.config.ts reports.spec.ts --project=chromium
```

## Conversation scope

Select **Private** before sending a note or reply to keep it visible only to you. A private reply turns off **Also send**. Replies to a private thread stay private. Closing the app preserves this choice with your draft and each unconfirmed delivery. A successful send resets the choice for a new post unless its parent is private.

Private replies to a public thread are folded for the author. Expand the private count to read them in order. Other members do not see the count. A private issue may have an assignee, but assignment does not grant access or send an alert before publication.

**Make public** opens a confirmation for the current audience. **Thread only** keeps the replies private. **Thread and all replies** includes nested replies. Publication cannot be reversed. If another device edits a message or a reply in the selected scope, review the changes and confirm again. Unsent messages and drafts keep their private audience. You must publish a private parent before publishing an individual reply. Use desktop to publish pull requests and submit reviews. For a synced Agent thread, only the thread itself can be published during an active run. After the run finishes you can choose whether to include work logs when publishing all replies.

The server checks the signed-in member before counting and paging posts, files, discussions, notifications and search results. A link grants no access. Public context summaries still request `excludePrivateThreads`, and inbox requests use `excludeRunEvents` to avoid acknowledging local run events. Private replies never advance a public reply cursor. Ordinary direct messages retain their existing participants and behavior.

The phone requests `includeDiscussionScope` in `me.get`. Servers that return `supportsDiscussionScope` filter file anchors, entity discussions, table and row counts with the same rule. On older servers the app can still read the tables without sending unknown fields. Entity discussion previews which lack visibility information are omitted. Use a matching server build for complete coverage.

The client sends `issueOnly: true` for transitions that could affect a linked pull request. The server checks the current file, data and mixed pull states under the issue lock. A `409 linked_pull_change` response cancels the update before any part of the edit is stored. Never retry by removing the flag. Use the matching server revision when testing these flows.

## Remote reader contract

The app uses the existing project commands for directory listings, text and images. The [project media endpoint](../server/src/modules/projects/media.ts) handles PDF documents up to 50 MiB and built-in audio and video formats up to 100 MiB. Update the workspace server alongside the clients to use those project readers.

The native transport sends the project ID, a project-relative path and any authorized commit context. Only the server resolves the repository and opens the GitHub blob. It rechecks project membership, installation status and session validity during transfer. Refreshing an open file checks the current revision so an unchanged video can keep playing. Native transfers close on cancellation and sign-out. Attachment reads continue to use the conversation commands.

The [document reader](../server/src/modules/structured-data/reader-document.ts) accepts a document source, revision and declared query, dropdown or metric name. The server reads the stored text and checks access to both the source and the referenced data. A file must belong to the active bundled Markdown reader. The app never runs a downloaded plugin package.

The [command allowlist](public/commands.json) is packaged in both apps. Changes to it need corresponding protocol, permission and native bridge tests. Keep project writes, arbitrary SQL and plugin installation out of the mobile reader.
