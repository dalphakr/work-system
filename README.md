<h1 align="center">
  <img src="docs/assets/work-system.png" width="40" height="40" align="top" alt="">
  Work System
</h1>

<p align="center">
  <strong>A self-hosted workspace where your team and AI agents work in the same threads.</strong><br>
  Start a conversation with your team, continue it with Codex or Claude Code, and review the changes together.
</p>

<p align="center">
  <strong><a href="https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg">Download for Mac</a></strong> ·
  <a href="https://work-system.dalpha.so/">See it in action</a> ·
  <a href="https://work-system.dalpha.so/docs/">Documentation</a> ·
  <a href="https://github.com/dalphakr/work-system-plugin">Plugins</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  Apple silicon · macOS 15 or later · <a href="#get-started">Join a team or host on Linux</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workspace-en-dark.png">
  <img width="100%" src="docs/assets/workspace-en.png" alt="A project channel shows daily ad budgets on the left. In a private thread on the right, an agent checks how a teammate’s proposal would change them.">
</picture>

## Why Work System

Working with AI on a team often means explaining the same task twice. First you bring the agent up to speed on what the team decided. Then you walk your teammates through the work you did with the agent. It’s easy to leave out an exception someone raised or the reason you ruled out another approach.

**In Work System, the thread is also the agent session.** Start from a teammate’s reply and the agent can use the conversation that led to it. Explore alternatives privately, then publish the parts your team needs in the original thread.

Your team’s decisions show up in documents, code and data. That’s why you can turn the reply that settles a question into an issue and review the file and database changes right beneath it. From a changed line or a new value in a table, you can follow the thread back to the reason for the edit.

[Explore an example thread →](https://work-system.dalpha.so/#/t/one-thread) · [Get started →](#get-started)

## Features

[Threads](#threads-and-channels) · [Projects](#projects-and-git) · [AI agents](#ai-models-and-agents) · [Transcription](#meeting-transcripts) · [Files](#project-files) · [Plugins](#custom-apps-and-plugins) · [Data](#structured-data) · [Search and tabs](#search-and-tabs)

### Threads and channels

**Channel posts, file comments, issues and pull requests (PRs) are all [threads](https://work-system.dalpha.so/docs/concepts/threads/).** You can pick up a discussion where it started and bring in an agent with the conversation so far.

#### Unlimited nested replies

**Every reply can have a discussion of its own.** When several people suggest different approaches, open each proposal to discuss it separately. Even when one proposal raises several more questions, you can still tell which question each reply addresses.

Open any reply and you’ll see the path from the original question to that reply. A teammate joining later can see how the decision took shape without reading through the other proposals.

![Two people answer the same question. The discussion under the first proposal compares the capacity of two rooms.](docs/assets/readme/file-threads-en.png)

#### Private threads

You can start a [private thread](https://work-system.dalpha.so/docs/threads/private/) right under a public post. Leave yourself a note or work with a local agent in private. When you return to the post, you can open your notes alongside the team’s discussion.

Until you make them public, your private replies stay out of other people’s reply lists, reply counts and search results.

![A team discussion on the left and a private checklist on the right. Only the author can see the checklist and the note below it.](docs/assets/readme/personal-replies-en.png)

#### Sharing a channel post in a DM

[Share a channel post in a DM](https://work-system.dalpha.so/docs/threads/messages/) to discuss it privately. Replies stay in the DM. The original post opens only for people who already have access. Its **Shares** tab links back to the conversations you can read.

![A link in a DM opens the original channel thread and its issue in split view.](docs/assets/readme/shared-thread-en.png)

#### Comment channels for files and data

**Every project file has its own [comment channel](https://work-system.dalpha.so/docs/files/comments/).** Read all the comments on a document in one place. Select a quote to jump to the passage, or select the highlighted text in the document to open its discussion. Comments are stored separately, so they leave the file untouched.

![Three highlighted passages in a document on the left and the corresponding quotes and discussions in its comment channel on the right.](docs/assets/readme/document-comments-en.png)

Databases, schemas and tables have comment channels too. You can open the [discussion for a single row](https://work-system.dalpha.so/docs/data/tables/). If the team agrees on a change, you can turn a public discussion into an issue in a project channel.

#### Channel summaries for teammates and agents

The AI model your team connects to the workspace summarizes channel discussions. Channel members can [read and edit the summary](https://work-system.dalpha.so/docs/agents/context/) to distinguish what the team has decided from what’s still open.

When you ask an agent to work in a channel, Work System passes along the summary, recent updates and the current thread. The agent can use decisions from other threads without you having to explain them again.

### Projects and Git

**Each project has one GitHub repository for the whole team.** Teammates discuss changes in project channels and edit files on their own Macs. Each person can [link an existing working folder](https://work-system.dalpha.so/docs/projects/setup/) or clone the repository in Work System.

[Turn a post or reply in a project channel into an issue](https://work-system.dalpha.so/docs/projects/issues/) and the issue number appears on the original post. Assign it to a teammate, set a due date and track its status. You can split the work into smaller issues by posting them as replies.

When you select an issue to work on, Work System switches your local folder to that issue’s Git branch. Everyone working on the issue pushes their changes to the same branch. When switching issues, you can bring uncommitted edits along or leave them on the previous branch.

#### Pull requests as replies to issues

[Choose the files for your pull request](https://work-system.dalpha.so/docs/projects/changes/) in the issue’s reply box. When you send the PR, Work System commits the changes, pushes them to GitHub and opens the PR there. **The PR appears as a reply to the original issue.**

You can include database rows you changed on the same issue. Reviewers can read the original discussion alongside the changes and comment on a line in a file or a cell in a table.

![The issue and its PR reply on the left. The Diff tab on the right shows two edits in brief.md and three database rows.](docs/assets/readme/issue-and-diff-en.png)

#### PR Summary

The [workspace model](https://work-system.dalpha.so/docs/agents/models/) groups file edits by purpose and summarizes changes to each database you can access. [Expand a file in the summary](https://work-system.dalpha.so/docs/projects/reviews/) to check the actual lines behind the explanation.

![The expanded file shows a $1,000 transfer. The next section explains the related $200 daily change in the database.](docs/assets/readme/pr-summary-lines-en.png)

### AI Models and Agents

#### Local agents

Connect Work System to [Codex or Claude Code](https://work-system.dalpha.so/docs/agents/local/) on your Mac. **The agent works in your project folder on the current issue’s Git branch.** You can open the files it edited in your usual editor and pick up where it left off.

Choose **Write with AI** on a post or reply in a project channel to start a private AI thread. Work System gives the agent the discussion so far. You don’t have to explain the team’s decisions all over again.

Expand the [work log](https://work-system.dalpha.so/docs/agents/context/) in the agent’s reply to see which messages it received and which files it read or edited. Select a command or a tool call to inspect the result.

![A teammate proposes a budget change on the left. On the right, the agent reads the brief and compares the two budgets in a private reply.](docs/assets/readme/private-agent-en.png)

#### Side chats

[Open a side chat](https://work-system.dalpha.so/docs/agents/run/) to **start another task while the agent keeps working on the first one**. The new private thread picks up the conversation so far. If you edit and resend an earlier question, it starts just before that question.

The two tasks run independently in the same project folder. A file edited in one thread is visible in the other.

![After checking the existing waitlist code, the user asks the agent to implement seat offers. While tests run on the left, a side chat drafts an email based on the same policy.](docs/assets/readme/agent-alternatives-en.png)

#### Sharing an AI thread

**You can submit the file changes in a PR and keep your conversation with the agent private.** To share the conversation too, use [**Make public**](https://work-system.dalpha.so/docs/threads/private/) to choose what teammates can see in the original channel.

- **Share just your question.** The agent’s answer stays private. You can make individual replies public later.
- **Share the whole thread.** Teammates can read every reply, including side chats.

Even if you share the whole thread, you can turn off **Include work logs** to keep the agent’s commands, their output and filenames private.

<p align="center">
  <img src="docs/assets/readme/agent-sharing-en.png" width="556" alt="The sharing dialog includes the conversation and all four replies, with Include work logs turned off.">
</p>

#### Cloud agents

Mention [@Dot](https://work-system.dalpha.so/docs/agents/cloud/) in a public thread to get an answer based on the conversation so far. Once your team connects Dot, anyone in the channel can ask follow-up questions without setting up an agent of their own.

![Two teammates share booking counts on the left. On the right, Dot finds two classes with enough seats and a teammate chooses a time.](docs/assets/readme/team-agent-en.png)

### Meeting transcripts

**Reply to a specific remark after the meeting ends.** Start a recording with **Transcribe** in the channel’s message box to see live captions. You can record in person, capture an online meeting on your Mac or import an existing recording.

![The team’s workshop agenda and the Transcribe controls in the same channel.](docs/assets/readme/meeting-input-en.png)

When you stop recording, a thread appears in the channel. If you selected **Private**, only you can read it. You can choose a model and select **Organize** whenever you’re ready. Each topic becomes a reply. Open it to see what everyone said about that topic, even if it came up several times during the meeting.

![On the left, a speaker suggests reserving eight seats for Saturday. On the right, a teammate replies to that remark and asks for a ninth seat for the teacher.](docs/assets/readme/meeting-thread-en.png)

On the meeting post, a topic or an individual remark, select the waveform beside the timestamp or **Private** label. **Original transcript** shows what everyone said in the order they spoke.

Search for a phrase and choose **Go to post** to jump to the matching remark. Open the remark to read the replies that followed.

<p align="center">
  <img src="docs/assets/readme/transcript-search-en.png" width="734" alt="Searching for 12:30 finds the reservation request at 00:31 with the speaker’s name and a link to the post.">
</p>

Speech recognition runs on the recording device. The model receives the text only when you select **Organize**. By default, the audio stays on that device. You can delete it in Settings and keep the transcript and its threads. [How transcription works](docs/transcription-engine.md)

### Project Files

**Open and edit files directly in the repository you cloned from GitHub to your Mac.** [Project Files](https://work-system.dalpha.so/docs/files/browse/) shows the contents of your linked folder. When you save, Work System writes to the file in that folder, so you can pick up the same work in your usual editor.

You can link to a file in a thread. Any changes you haven’t pushed to GitHub stay on your Mac. You can compare your edits and the agent’s changes against the last commit, then choose which files to include in a PR for your team to review.

![The sidebar shows the current issue and modified file. A Markdown document is open in the block editor beside a comparison with the last commit.](docs/assets/readme/working-copy-en.png)

### Custom Apps and plugins

**The editors and viewers in Project Files are plugins.** The [Markdown editor](https://work-system.dalpha.so/docs/files/markdown/) above comes with Work System. You can edit a document in Notion-style blocks and save it as a plain `.md` file.

Work System also includes [Text Editor](plugins/text-editor) for code and text, a [PDF viewer](https://work-system.dalpha.so/docs/files/media/) and [Media](https://work-system.dalpha.so/docs/files/media/) for images, audio and video.

<details>
<summary>See the built-in editors and viewers</summary>

**Markdown** · Block menu, checklist and table

![The block handle and slash menu below a formatted workshop schedule and checklist in Workshop plan.md.](docs/assets/readme/markdown-blocks-en.png)

**Text Editor** · A line of code and its discussion

![The booking function and the discussion about which button to show when a class fills up.](docs/assets/readme/code-review-en.png)

**PDF and Media** · A document and an image side by side

![An event program in PDF and the matching guest pass in Media, open side by side.](docs/assets/readme/studio-viewing.png)

</details>

#### Add editors to your workspace

[Find a plugin by file extension](https://work-system.dalpha.so/docs/plugins/manage/) and install it once for the workspace. Everyone on the team can access it in **Custom Apps**. You can edit Word documents, Excel workbooks, PowerPoint slides and vector graphics in the same project tabs.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word documents | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel workbooks |
| --- | --- |
| [![Editing a passage in a Word handbook with formatting and review tools in Docs.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Sheet shows selected remaining balances and the formula that subtracts spending from the budget.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint presentations** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · Vector artwork** |
| [![Slides shows a selected shape on the first slide and its size, position and fill controls.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![Vector shows an editable badge number and its text controls in an Illustrator file.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[Browse all plugins →](https://github.com/dalphakr/work-system-plugin) · [Install or update a plugin →](https://work-system.dalpha.so/docs/plugins/manage/)

#### Custom file formats and editors

[Build an editor with an agent](https://work-system.dalpha.so/docs/plugins/build/) for a format your team uses. A plugin can open a [folder as a single file](https://work-system.dalpha.so/docs/plugins/custom-files/). Teammates can edit its contents in one view while agents work directly on the files inside. Git tracks each file separately.

![The Campaigns example displays the contents of a campaign folder as an editable budget with spending and revenue by channel.](docs/assets/readme/spring-sale-campaign-en.webp)

[Explore Campaigns](https://work-system.dalpha.so/#/s/campaign) · [Contribute a plugin](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)

### Structured Data

Use the built-in PostgreSQL database or [connect your own](https://work-system.dalpha.so/docs/data/databases/). Start a conversation on a single row. [Entities](https://work-system.dalpha.so/docs/data/entities/) bring related rows from multiple tables and the discussions about them into one view.

#### Database pull requests

**Work on data by issue, just as you do with files.** [Edit cells or run SQL](https://work-system.dalpha.so/docs/data/tables/) on an issue branch. Query the proposed values while the original data stays intact.

![The active issue in the sidebar and its proposed changes. Green marks new rows and amber marks a changed status.](docs/assets/readme/branch-table-en.png)

You can [submit a data-only PR](https://work-system.dalpha.so/docs/data/changes/) without a GitHub repository. Reviewers can compare rows and individual values, comment on a cell and check schema changes before approving the proposal.

In **Comments & Activities**, a comment on a row appears alongside the old and new values. Select the table name to jump to the row in **Diff**, or choose **Open thread** to follow the discussion.

![The reviewer’s comment and the change from active to paused appear on the left. The diff on the right shows the same comment under the edited row, followed by two new ads.](docs/assets/readme/row-comments-en.png)

#### SQL charts in documents and threads

[Embed a query](https://work-system.dalpha.so/docs/data/queries/) in a document, thread or PR to display a table or chart. **The same SQL reads the original data in a regular thread and includes the proposed changes in a PR description.** Reviewers can see the impact before they approve the change.

![The daily budgets in the original table on the left and the proposed budgets in the PR on the right.](docs/assets/readme/compare-budgets-en.png)

*The same query shows the current values on the left and the proposed values on the right.*

Each reader runs the query with their own permissions. Save a calculation as a [metric](https://work-system.dalpha.so/docs/data/metrics/) to use the same definition across reports.

### Search and tabs

[Search across channels, DMs, file comments, issues and PRs](https://work-system.dalpha.so/docs/navigation/search/) in one place. **If a phrase appears only in a reply, that reply shows up in the results.** Open it beside the results to see the question that started the discussion.

#### Main tabs and split tabs

Keep a channel, a document and an issue open in separate **main tabs**. To work with two views together, open them side by side in a **split tab**. Each pane has its own history, so you can follow a link or go back in one without losing your place in the other. When you return to the tab, both panes are still there.

![The horizontal tab list groups a search and a thread in one tab. Results for “retargeting” appear on the left and the budget discussion on the right.](docs/assets/readme/search-and-tabs-en.png)

Choose where your main tabs appear in **Settings → Appearance → Tab list**. **Horizontal** puts them across the top of the window. **Vertical** lists them in the left sidebar, making titles easier to scan when you have many tabs open.

#### Drawer tabs

By default, pressing and holding a thread or link opens a **Drawer tab** over the right side of your current view. Check a reply or a linked document without losing your place. If you want to keep comparing the two, choose **Open in split view** in the Drawer.

![The vertical tab list is on the left. A Drawer opens over the channel chart to show the team’s proposals and the issue they created.](docs/assets/readme/drawer-tab-en.png)

#### Floating tabs

**You can open a floating tab over any main tab.** Choose **Move to floating tab** from an issue’s tab menu to keep it in a separate list at the bottom of the window. Bring it up while editing a document, minimize it and reopen it over a different file.

![A floating tab shows the budget request over the rollout plan. The main tabs are at the top of the window and the issue is in the list at the bottom.](docs/assets/readme/floating-tab-en.png)

### Try it with sample data

[Follow a budget change from discussion to pull request →](docs/spring-sale.md)

Check a proposal with an agent, review the file and data changes in one PR and verify the total with SQL. The guide includes a sample brief and PostgreSQL data.

## Data storage and management

[Your workspace server](https://work-system.dalpha.so/docs/concepts/ownership/) stores conversations, issues, and reviews. Project files live in Git and in working folders on your Mac or iPad. Tables live in PostgreSQL. Local agent conversations sync privately to your account. When you use an external model, it receives the context for that request.

## Get started

**Trying it on one Mac?** [Download Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg). It includes the app, server and PostgreSQL. Both Mac apps require Apple silicon and macOS 15 or later.

| Your setup | What to use | Next step |
| --- | --- | --- |
| Try it solo or host your team on a Mac | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [Create a workspace](https://work-system.dalpha.so/docs/start/create/) and connect a workspace model. |
| Join an existing team | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [Open your invite link](https://work-system.dalpha.so/docs/start/join/). |
| Host your team on Linux | [Docker build archive](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [Start the server](https://work-system.dalpha.so/docs/hosting/docker/), then connect from the Mac app. |

[Build the iPad app](apps/ipad/README.md) to edit files and Structured Data side by side with a thread, commit locally and open a pull request. You can work directly on the iPad without pairing a computer.

[Build the iPhone or Android app](apps/mobile/README.md) to write private notes, reply to threads, update issues and read project files and database records. All three apps use your existing workspace address and account.

### What to try first

[Start a thread](https://work-system.dalpha.so/docs/start/first-thread/) with a teammate or in a DM to yourself. Connect a [local agent](https://work-system.dalpha.so/docs/agents/local/), choose **Write with AI** on a reply, and ask *“What did we agree on, and what’s still open?”* You can try this without a GitHub account.

<details>
<summary>Updating an older Mac client</summary>

If you use the **Work System client 0.1.1685 or earlier**, look for `desktop-update.json` in the [latest release](https://github.com/dalphakr/work-system/releases/latest). Once a release includes that file, install its client manually once. The app will then get signed updates directly from GitHub.

</details>

## Development and contributions

The [architecture guide](docs/architecture.md) covers the [desktop app](apps/desktop), [web client](apps/web), [local runtime](apps/local), and [server](apps/server). Use Node.js 22.24.0 and the pnpm version pinned in [package.json](package.json). Install dependencies with `pnpm install --frozen-lockfile` and run the checks for the packages you change.

[Contributing](CONTRIBUTING.md) · [Issues](https://github.com/dalphakr/work-system/issues) · [Private security reports](SECURITY.md) · [macOS builds and releases](ops/release-mac.md) · [Releases](https://github.com/dalphakr/work-system/releases)

## License

Copyright © 2026 주식회사 달파 (DALPHA Inc.) and Jinsu Choi.

Work System is source-available under the [Elastic License 2.0 (ELv2)](LICENSE). You can run it yourself for personal use or for your organization's own work, including commercial use, regardless of company size.

You may not offer Work System to third parties as a hosted or managed service that gives users access to any substantial set of its features or functionality. This applies to both free and paid services.

The [license grant](NOTICE) covers all past, current and future commits and releases to the extent the rights holders can license them. Previously granted rights remain in effect. Third-party and separately licensed components keep their own terms.

[Trademark guidance](TRADEMARK.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
