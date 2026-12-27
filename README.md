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
  <img width="100%" src="docs/assets/workspace-en.png" alt="Work System in split view. A project channel on the left and an agent reviewing open issues and release notes on the right.">
</picture>

## Why Work System

Your team has already discussed the problem in chat. You explain it again to your AI agent. Then you spend time explaining the agent’s work back to your team.

Work System brings both conversations together. **The thread is the agent session.**

- **Your agent picks up where your team left off.** Start Codex or Claude Code from a reply. The agent can see the discussion so far, including decisions your team has already made.
- **Your team picks up where you left off with AI.** Explore ideas privately, then choose which replies to share and whether to include the work log.
- **The conversation becomes the work.** Turn a reply into an issue, work on files and database records, and review the changes in the same thread.

Your files stay in Git. Your data stays in PostgreSQL. Your workspace runs on infrastructure you control.

[Explore an example thread →](https://work-system.dalpha.so/#/t/one-thread) · [Get started →](#get-started)

## Features

### Threads and channels

**Any reply can start a thread of its own.** With five days left in the Spring Sale, James suggests moving $1,000 from YouTube to Meta. Anna checks his numbers in one thread while the team settles the start date under Mina’s reply.

Follow only the discussion you need in [Home → Threads](https://work-system.dalpha.so/docs/navigation/inbox/). Use [Send to channel](https://work-system.dalpha.so/docs/threads/writing/) to share the decision with the [project channel](https://work-system.dalpha.so/docs/threads/channels/) while keeping it under the original question.

### AI Models and Agents

Anna chooses **Write with AI** on James’s proposal. [Codex or Claude Code](https://work-system.dalpha.so/docs/agents/local/) starts with the conversation so far and can read the brief on her Mac. She asks for a before-and-after budget table and checks that the total stays at **$30,000**.

<p align="center">
  <a href="docs/assets/readme/spring-sale-thread-en.webp"><img width="396" src="docs/assets/readme/spring-sale-thread-en.webp" alt="Anna’s question, James’s proposal and the team’s decision in the Marketing channel."></a>
  <a href="docs/assets/readme/spring-sale-agent-en.webp"><img width="396" src="docs/assets/readme/spring-sale-agent-en.webp" alt="The private agent session shows the work log and compares the current and proposed budgets."></a>
</p>

- **Check the answer.** Open [Context](https://work-system.dalpha.so/docs/agents/context/) to see which posts the agent received. Expand the work log to see which files it read and which commands it ran.
- **Try another approach privately.** A [side chat](https://work-system.dalpha.so/docs/agents/run/) can explore a smaller transfer while the first run continues. Both use the same working folder.
- **Share the part that matters.** [Publish selected replies](https://work-system.dalpha.so/docs/threads/private/) in the original discussion. You decide whether to include the work logs.

For work the whole team should see, mention a [cloud agent](https://work-system.dalpha.so/docs/agents/cloud/) in a public thread and review approval requests there. A [workspace model](https://work-system.dalpha.so/docs/agents/models/) can also summarize channels and draft pull request descriptions.

### Projects and Git

Anna **turns the reply that records the decision into [issue MKT-001](https://work-system.dalpha.so/docs/projects/issues/)**, assigns the work, and sets a deadline. A teammate who joins later can read the discussion right above the issue.

[Connect a GitHub repository](https://work-system.dalpha.so/docs/projects/setup/) and link the folder you already use. Choose **Set as current issue** to start work on its branch. When you switch tasks, take unfinished edits with you or leave them on the branch to pick up when you return.

#### From a comment to a pull request

Anna submits [one pull request (PR)](https://work-system.dalpha.so/docs/projects/changes/) **as a reply to MKT-001**. It includes both `brief.md` in Git and the `ad_sets` table in PostgreSQL.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-decision-en-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-decision-en.png" alt="Anna’s question and the decision to move $1,000 lead to MKT-001. Her reply proposes changes to both brief.md and the ad_sets table.">
</picture>

#### PR Summary

How does a $1,000 change in the brief translate into three edits in a table? The workspace model groups edits by purpose and explains each one. Expand a file to [check the cited lines](https://work-system.dalpha.so/docs/projects/reviews/). Each database you can read gets its own summary.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-summary-en-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-summary-en.png" alt="PR Summary links the budget adjustment to lines 7–10 in brief.md and explains how two new Meta ad sets split the $200 daily budget.">
</picture>

[Try the Spring Sale walkthrough →](https://work-system.dalpha.so/docs/start/first-change/)

### Structured Data

Every workspace includes PostgreSQL. You can also [connect an existing database](https://work-system.dalpha.so/docs/data/databases/). Edit cells in a [table](https://work-system.dalpha.so/docs/data/tables/) or run SQL on an issue branch to prepare changes for review.

#### Database pull requests

Mina checks that only YouTube Prospecting pauses. Retargeting keeps its $80 daily budget. Her [review comment sits on the changed row](https://work-system.dalpha.so/docs/data/changes/), right above the two new Meta ad sets that split the freed budget.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-rows-en-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-rows-en.png" alt="Mina comments on the paused YouTube ad set. Two new Meta rows each have a daily budget of $100.">
</picture>

Review a single cell or a schema change and resolve conflicts before merging. **Data-only PRs** work without a GitHub account or repository.

#### SQL in Markdown

The paused ad still has a $200 budget. Summing every row would count that money twice. Anna [queries only active ads](https://work-system.dalpha.so/docs/data/queries/). In a regular thread she sees the original figures. In the PR description the same query shows **what the team would spend if it merged the change**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-query-en-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-query-en.png" alt="The channel_budget query reads active ads on MKT-001. The proposed daily budgets are $564 for Google, $1,152 for Meta, $520 for TikTok, and $80 for YouTube.">
</picture>

Moving $200 a day for five days shifts exactly $1,000 to Meta. The daily total stays at **$2,316**.

<details>
<summary>Try a chart with your own workspace issues</summary>

Paste this into a Markdown file or a thread. It counts the issues you can read in the built-in `work_system.issues` view.

````markdown
```sql issues_by_status
SELECT status, count(*) AS total
FROM work_system.issues
GROUP BY status
ORDER BY total DESC, status
```

{% bar_chart data="issues_by_status" x="status" y="total" title="Issues by status" /%}
````

</details>

[Entities](https://work-system.dalpha.so/docs/data/entities/) bring an ad set’s settings, spend, and discussions together by ID. [Metrics](https://work-system.dalpha.so/docs/data/metrics/) let the team define daily budget once, counting only active ads, and reuse that calculation across reports.

### Project Files

Your editor, Work System, and your local agent all use **the same [working folder](https://work-system.dalpha.so/docs/files/browse/)**. Save `brief.md` here and the change appears in your editor and in `git diff`.

Select a sentence or a line of code to [start a discussion](https://work-system.dalpha.so/docs/files/comments/). Click the quote in a reply to jump back to the passage. Comments stay in Work System and add no markup to your files.

[Four built-in apps](plugins) cover documents, code, PDFs, images, audio, and video.

<details>
<summary>See Markdown, Text Editor, PDF, and Media</summary>

| [Markdown](https://work-system.dalpha.so/docs/files/markdown/) | [Text Editor](plugins/text-editor) |
| --- | --- |
| Edit the brief, add a table, or embed a chart. | Edit code and plain text with syntax highlighting, find and replace, and optional line numbers and minimap. |
| [![Spring Sale brief with the old and new budgets.](docs/assets/readme/spring-sale-brief-en.webp)](docs/assets/readme/spring-sale-brief-en.webp) | [![TypeScript in Text Editor with line numbers and a minimap.](docs/assets/readme/text-editor.png)](docs/assets/readme/text-editor.png) |
| **[PDF](https://work-system.dalpha.so/docs/files/media/)** | **[Media](https://work-system.dalpha.so/docs/files/media/)** |
| Search, jump to a page, zoom, rotate, or switch between continuous, single-page and two-page views. | Zoom in on the campaign artwork or play audio and video alongside the discussion. |
| [![PDF viewer with thumbnails and page controls.](docs/assets/readme/pdf-viewer.png)](docs/assets/readme/pdf-viewer.png) | [![The Spring Sale banner open in Media.](docs/assets/readme/spring-sale-banner.webp)](docs/assets/readme/spring-sale-banner.webp) |

</details>

### Custom Apps and plugins

[Plugins](https://work-system.dalpha.so/docs/plugins/overview/) can open familiar file types, add tools an agent can call, or put interactive cards in a thread. Search for `.xlsx` in **Custom Apps → Add plugin → Browse plugins** to install **Sheet**. Edit a workbook in its project or preview a copy attached to a message.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word documents | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel workbooks |
| --- | --- |
| [![The Open Studio handbook in Docs.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Summer budget and remaining spend in Sheet.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint presentations** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · Vector artwork** |
| [![The first slide of an Open Studio presentation in Slides.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![An event badge with editable layers in Vector.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[Browse all plugins →](https://github.com/dalphakr/work-system-plugin) · [Install or update a plugin →](https://work-system.dalpha.so/docs/plugins/manage/)

#### Build a plugin with an agent

The marketing team can [build its own editor](https://work-system.dalpha.so/docs/plugins/build/) for `spring-sale.campaign`. **Campaigns** shows the revised budgets alongside spend and return on ad spend for each channel.

![The team’s Campaigns plugin opens spring-sale.campaign as a dashboard. It highlights the revised Meta and YouTube budgets alongside spending and return on ad spend.](docs/assets/readme/spring-sale-campaign-en.webp)

On disk, this [custom file](https://work-system.dalpha.so/docs/plugins/custom-files/) is a folder containing `campaign.json` and `brief.md`. An agent can edit the same files or call the plugin’s budget calculator from a thread. Git tracks edits to both files. This repository includes working [CRM](apps/local/skills/work-system-plugin/examples/crm) and [task board](apps/local/skills/work-system-plugin/examples/board) plugins.

[Explore the Campaigns example](https://work-system.dalpha.so/#/s/campaign) · [Contribute a plugin](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)

### Direct messages

Share a post in a [one-to-one or group DM](https://work-system.dalpha.so/docs/threads/messages/). The card links back to the original discussion and respects the channel’s permissions.

**Your personal DM is a scratchpad.** Send yourself the proposal, ask a local agent to model another split, then take just your recommendation back to the team.

### Search and tabs

[Search for `MKT-001`](https://work-system.dalpha.so/docs/navigation/search/) to find the issue and the replies that mention it. Filter by author, project, date, or post type to get back to the original proposal.

Open the decision beside `brief.md` in [split view](https://work-system.dalpha.so/docs/navigation/tabs/). Each pane keeps its own history. If you’re checking several files, keep the issue in a floating tab and bring it back with `⌘J`.

## Where your work lives

[Your workspace server](https://work-system.dalpha.so/docs/concepts/ownership/) stores conversations, issues, and reviews. Files live in Git and on your Mac. Tables live in PostgreSQL. Local agent conversations sync privately to your account. When you use an external model, it receives the context for that request.

## Get started

**Trying it on one Mac?** [Download Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg). It includes the app, server and PostgreSQL. Both Mac apps require Apple silicon and macOS 15 or later.

| Your setup | What to use | Next step |
| --- | --- | --- |
| Try it solo or host your team on a Mac | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [Create a workspace](https://work-system.dalpha.so/docs/start/create/) and connect a workspace model. |
| Join an existing team | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [Open your invite link](https://work-system.dalpha.so/docs/start/join/). |
| Host your team on Linux | [Docker build archive](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [Start the server](https://work-system.dalpha.so/docs/hosting/docker/), then connect from the Mac app. |

[Build the iPhone or Android app](apps/mobile/README.md) to reply to threads, update issues and read project files and database records. Sign in with your existing workspace address and account.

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
