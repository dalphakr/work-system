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

Five days before the Spring Sale ends, Anna asks the marketing team where to spend the remaining budget. James suggests moving **$1,000 from YouTube to Meta**. Mina wants to know when the change takes effect.

In a [project channel](https://work-system.dalpha.so/docs/threads/channels/), **any reply can start its own thread**. The team can settle the timing under Mina’s question while Anna checks the numbers under James’s proposal.

### AI Models and Agents

Anna starts a [private session](https://work-system.dalpha.so/docs/agents/run/) from the proposal and asks her agent to check the math before editing any files. The agent reads the brief and shows how each channel’s budget would change. The total stays at **$30,000**.

<p align="center">
  <a href="docs/assets/readme/spring-sale-thread-en.webp"><img width="396" src="docs/assets/readme/spring-sale-thread-en.webp" alt="Anna’s question, James’s proposal and the team’s decision in the Marketing channel."></a>
  <a href="docs/assets/readme/spring-sale-agent-en.webp"><img width="396" src="docs/assets/readme/spring-sale-agent-en.webp" alt="The private agent session shows the work log and compares the current and proposed budgets."></a>
</p>

- **Work privately.** Run [Codex or Claude Code on your Mac](https://work-system.dalpha.so/docs/agents/local/). Inspect [what the agent received](https://work-system.dalpha.so/docs/agents/context/), try another approach in a side chat, then [share the result](https://work-system.dalpha.so/docs/threads/private/).
- **Work as a team.** Mention a [cloud agent](https://work-system.dalpha.so/docs/agents/cloud/) in a public thread. Review its requests for approval there. A [workspace model](https://work-system.dalpha.so/docs/agents/models/) summarizes channels and drafts pull request descriptions.

### Projects and Git

The team agrees to move the money. Anna turns the reply into [issue MKT-001](https://work-system.dalpha.so/docs/projects/issues/). The original question, the budget calculation she shared, and the decision stay together.

Each project connects to a GitHub repository. [Link your working folder](https://work-system.dalpha.so/docs/projects/setup/) or clone the repository in Work System. Choose **Set as current issue** and Work System creates or switches to the branch you and your agent will use.

### Project Files

Anna updates `brief.md` on her Mac. Her teammates can [comment on the exact sentence](https://work-system.dalpha.so/docs/files/comments/) that sets the start date. The comment stays in Work System and the file stays plain Markdown.

Four apps come [built in](plugins). Open a screenshot to see it at full size.

| [Markdown](https://work-system.dalpha.so/docs/files/markdown/) | [Text Editor](plugins/text-editor) |
| --- | --- |
| Edit the brief, add a table, or embed a chart. | Edit code and plain text with syntax highlighting, find and replace, and optional line numbers and minimap. |
| [![Spring Sale brief with the old and new budgets.](docs/assets/readme/spring-sale-brief-en.webp)](docs/assets/readme/spring-sale-brief-en.webp) | [![TypeScript in Text Editor with line numbers and a minimap.](docs/assets/readme/text-editor.png)](docs/assets/readme/text-editor.png) |
| **[PDF](https://work-system.dalpha.so/docs/files/media/)** | **[Media](https://work-system.dalpha.so/docs/files/media/)** |
| Search, jump to a page, zoom, rotate, or switch between continuous, single-page and two-page views. | Zoom in on the campaign artwork or play audio and video alongside the discussion. |
| [![PDF viewer with thumbnails and page controls.](docs/assets/readme/pdf-viewer.png)](docs/assets/readme/pdf-viewer.png) | [![The Spring Sale banner open in Media.](docs/assets/readme/spring-sale-banner.webp)](docs/assets/readme/spring-sale-banner.webp) |

#### From a comment to a pull request

Anna [opens a pull request (PR)](https://work-system.dalpha.so/docs/projects/changes/) as a reply to **MKT-001**. She includes only the brief. Reviewers can [check the diff](https://work-system.dalpha.so/docs/projects/reviews/) right below the decision and verify that both columns still add up to $30,000.

<p align="center">
  <a href="docs/assets/readme/spring-sale-review-en.webp"><img width="480" src="docs/assets/readme/spring-sale-review-en.webp" alt="The pull request under MKT-001 shows the exact lines in brief.md that move $1,000 from YouTube to Meta while keeping the total at $30,000."></a>
</p>

[Follow the Spring Sale walkthrough →](https://work-system.dalpha.so/docs/start/first-change/)

### Structured Data

The team tracks daily budgets in a PostgreSQL table called `ad_sets`. Pausing one YouTube ad set frees up **$200 a day**. Splitting that amount evenly between two new Meta ad sets for five days matches the change in the brief.

#### Database pull requests

[Review the changed rows](https://work-system.dalpha.so/docs/data/changes/) alongside the brief in one PR. [Comment on a row](docs/assets/readme/row-review.png) or a single cell, compare schema changes, and resolve conflicts before merging. For a data-only PR, you don’t need a GitHub account or repository.

#### SQL in Markdown

[Put the budget query in the brief](https://work-system.dalpha.so/docs/data/queries/) to show the daily totals by channel. In a PR description, the same query can chart the proposed values before the team approves them.

<p align="center">
  <a href="docs/assets/readme/mixed-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/mixed-review-dark.png"><img width="396" src="docs/assets/readme/mixed-review.png" alt="A pull request ready to merge includes a Markdown report and two database tables."></picture></a>
  <a href="docs/assets/readme/monthly-report.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/monthly-report-dark.png"><img width="396" src="docs/assets/readme/monthly-report.png" alt="Markdown report with revenue, order volume and a six-month trend."></picture></a>
</p>

Use the built-in database or [connect your own PostgreSQL instance](https://work-system.dalpha.so/docs/data/databases/). [Entities](https://work-system.dalpha.so/docs/data/entities/) connect related records and conversations. [Metrics](https://work-system.dalpha.so/docs/data/metrics/) let the team reuse a definition such as return on ad spend.

### Custom Apps and plugins

Open **Custom Apps → Add plugin → Browse plugins**. Search by name or extension, choose **Install**, review the permissions, and select **Add**. For example, search for `.xlsx` to open a project workbook in **Sheet**. A workbook attached to a message opens as a read-only preview.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word documents | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel workbooks |
| --- | --- |
| [![The Open Studio handbook in Docs.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Summer budget and remaining spend in Sheet.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint presentations** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · Vector artwork** |
| [![The first slide of an Open Studio presentation in Slides.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![An event badge with editable layers in Vector.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[Browse all plugins →](https://github.com/dalphakr/work-system-plugin) · [Install or update a plugin →](https://work-system.dalpha.so/docs/plugins/manage/)

#### Build a plugin with an agent

The marketing team could build a **Campaigns** editor for `spring-sale.campaign`. A [custom file type](https://work-system.dalpha.so/docs/plugins/custom-files/) lets Work System display a folder as one file. People can adjust budgets visually, an agent can edit the underlying `campaign.json` and `brief.md`, and Git tracks both.

![The team’s Campaigns plugin opens spring-sale.campaign as a dashboard. It highlights the revised Meta and YouTube budgets alongside spending and return on ad spend.](docs/assets/readme/spring-sale-campaign-en.webp)

[Explore the Campaigns example](https://work-system.dalpha.so/#/s/campaign) · [Build it with an agent](https://work-system.dalpha.so/docs/plugins/build/) · [Contribute a plugin](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)

### Direct messages

Share a post in a [direct message](https://work-system.dalpha.so/docs/threads/messages/) to check a detail with a teammate, or send it to yourself to explore alternatives with a local agent. The link preserves the original channel’s permissions.

### Search and tabs

[Search for `MKT-001`](https://work-system.dalpha.so/docs/navigation/search/) to find the issue and replies that mention it. Open the decision beside `brief.md` in split view, or keep it in a [floating tab](https://work-system.dalpha.so/docs/navigation/tabs/) as you switch files.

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
