# Work System for iPad

Open your workspace, edit a project, and send a pull request from an iPad. The iPad app uses the desktop workspace, including its app rail, tabs, side-by-side views, and review tools. Git and the working files live on the iPad. An existing Work System server handles shared work. You can use the app without pairing a computer.

![A project channel and its thread open side by side in Work System for iPad](screenshots/channel-and-thread.png)

## Join a workspace

1. Open **Work System** and enter the workspace HTTPS address, or paste an invitation link. For a local server, confirm the HTTP warning only on a network you trust.
2. Sign in with your workspace account. The workspace menu lets you add and switch accounts. **Manage workspaces** also works when the selected server is unreachable.
3. Open a channel and tap a post to read its replies. Use **Open in** to place a thread beside a file. In a narrow window you can open the sidebar from the app rail.

In Safari, choose **Open Work System** on a shared link. The app opens the location with your current account for that server, or the account you last used there. When you need to sign in first, it keeps the destination until sign-in completes. You can also paste a link into **Add a workspace**.

With [push notifications](../../docs/mobile-push.md) configured, allow alerts to receive updates while the iPad is locked or Work System is closed. Tap an alert to open its destination. In **Settings → Notifications**, adjust previews, quiet hours and sound for this iPad. If preview changes cannot sync, alerts may still use your previous settings until the server confirms the change.

If push is unavailable, the app can check for new mentions during [iPadOS background refresh](https://developer.apple.com/documentation/backgroundtasks/choosing-background-strategies-for-your-app). The system can delay or skip a refresh. The app catches up when you return.

A private thread is visible only to its author. Replies to a private parent stay private. Review the scope before choosing **Make public**. Publishing just the parent leaves its private replies with their author.

## Edit a repository

1. Connect GitHub in account settings. Your workspace needs access to the project's repository.
2. In **Files**, select the project, then **Git** and **Link local folder**. Choose **Clone repository** for a new checkout or **Choose existing folder** for a matching working copy. Use **Choose location** to select a different parent folder in Files.
3. Choose the current branch or create one. Edit and save a file. In Git, tap a changed path to inspect its diff. Select the paths to include, enter a message and tap **Commit**.
4. **Push** sends commits to GitHub. Open a pull request from the project to share changes for review. If a send was interrupted, check the branch before retrying.

You can reopen a previously connected workspace and work with a downloaded checkout and its cached editors while disconnected. Commit locally, then push when you reconnect. The app rechecks access before sharing. Losing access prevents the workspace from reopening a revoked project. It does not erase your own files from Files.

Use a regular Git working copy with a full history. The client verifies the linked repository before editing. It does not run repository hooks, shell commands or external Git helpers. Working trees that require symlinks, submodules or unsupported merge bases can require manual resolution. Keep another copy of unpushed work before removing the app.

## Files, data and agents

| Area | What you can do |
| --- | --- |
| Files | Write Markdown, edit text and source files, read PDFs, view images, play media and comment. The four built-in file apps follow the same file permissions as the desktop client. An attachment or a historical revision opens read-only. |
| Structured Data | Inspect a table, edit cells and structure, review local changes, run queries and apply eligible changes. Database changes stay in an account-specific journal until applied or submitted. |
| Issues and pull requests | Create and edit issues, switch the current branch, resolve conflicts, and review file, data or mixed changes. A private pull request stays private until you publish it. |
| Cloud Agents | Mention a connected Cloud Agent in a conversation and review its requests with your workspace permissions. Open synced private history with the account that created it. |

The iPad app does not install external plugins or run Local Agents. The [iPhone and Android apps](../mobile/README.md) keep project files and database records read-only.

## Build from source

Use a Mac with Xcode 26 and an installed iPad simulator runtime to build the app. The deployment target is iPadOS 18. Use the version of pnpm pinned in the root package manifest. From the repository root, run

```sh
pnpm install --frozen-lockfile
bash apps/ipad/scripts/prepare-client.sh
open apps/ipad/ios/WorkSystemPad.xcodeproj
```

Select the **WorkSystemPad** scheme and an iPad destination. For hardware, choose your signing team and a suitable bundle identifier. The Xcode build phase builds the client resources. Set `WORK_SYSTEM_IPAD_PREBUILT=1` only when reusing a fresh local bundle.

For the installed-app test, run `pnpm exec playwright install chromium` and `bash apps/ipad/scripts/simulator.sh`. The [iPad workflow](../../.github/workflows/ipad.yml) uses separate simulators and isolated workspaces for conversations and project files. It checks private replies and the restored conversation in both appearances, follows a link to a table, then selects a local repository through Files. After the app commits one of two changes, the test reopens the working copy, edits Markdown and checks the files and Git history on disk. It never pushes the test repository. Set `PAD_TEST_SUITE=conversations` or `PAD_TEST_SUITE=project` to run just one of the installed flows. The default runs both on a single device. Use the simulator archive in Simulator. The unsigned device archive requires provisioning and signing.

## Test the device services

The macOS Swift harness uses the same session, file access, Git transport and storage as the tablet. It substitutes a temporary registration store, a folder selection and a local Git peer for device presentation and GitHub. The tests require no production accounts or signing credentials.

```sh
bash apps/ipad/test/loopback/run.sh
bash apps/ipad/test/disk/run.sh
bash apps/ipad/test/notice/run.sh
bash apps/ipad/test/links/run.sh
pnpm exec playwright install webkit
bash apps/ipad/scripts/test-workspace.sh
```

The integration script packages the included editors from the checked-out commit. Use a fresh matching catalog through `WORK_SYSTEM_REFERENCE_PACKAGES` to test uncommitted editor changes. Check the native document picker, system sharing, device keyboard and Apple Pencil separately on an iPad.
