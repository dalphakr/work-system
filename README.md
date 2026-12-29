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

[Threads](#threads-and-channels) · [AI agents](#ai-models-and-agents) · [Projects](#projects-and-git) · [Files](#project-files) · [Data](#structured-data) · [Plugins](#custom-apps-and-plugins) · [DMs](#direct-messages) · [Search](#search-and-tabs)

### Threads and channels

**Every reply can have a thread of its own.** Open one question beside the original discussion and [follow its replies](https://work-system.dalpha.so/docs/navigation/inbox/). If the answer matters to everyone, [send it to the channel](https://work-system.dalpha.so/docs/threads/writing/). The same reply appears in both places, so teammates can see how you reached the decision.

![The left pane shows the team’s questions about budget and timing. The right pane follows just the budget proposal and the reply to it.](docs/assets/readme/thread-replies-en.png)

### AI Models and Agents

**Start [Codex or Claude Code](https://work-system.dalpha.so/docs/agents/local/) from a teammate’s reply.** Your agent gets the conversation so far and can edit the project files on your Mac. Open the [work log](https://work-system.dalpha.so/docs/agents/context/) to see which messages it received, what it ran and which files it changed.

![A teammate proposes a budget change on the left. On the right, a private agent session reads the brief and compares the two budgets.](docs/assets/readme/private-agent-en.png)

- **Explore alternatives privately.** [Open a side chat](https://work-system.dalpha.so/docs/agents/run/) from an earlier question while the original task keeps running.
- **Choose what to publish.** [Share a reply or the whole exchange](https://work-system.dalpha.so/docs/threads/private/). You decide whether to include the work log.
- **Invite a cloud agent.** [Mention @Dot](https://work-system.dalpha.so/docs/agents/cloud/) in a public thread so anyone in the channel can follow up.

### Projects and Git

**Turn the reply that records a decision into an [issue](https://work-system.dalpha.so/docs/projects/issues/).** Assign it, set a due date or split it into smaller issues. The discussion stays attached.

Each project pairs a [GitHub repository with a folder on your Mac](https://work-system.dalpha.so/docs/projects/setup/). You and your agent work on the current issue’s branch. When you switch issues, you can bring uncommitted edits along or leave them on the current branch.

#### Pull requests in the discussion

**[Open a pull request (PR)](https://work-system.dalpha.so/docs/projects/changes/) as a reply to the issue.** Open the PR beside the discussion to compare what the team agreed on with the exact changes to files and database rows. Leave feedback on the exact line or cell that needs attention.

![The issue and the PR below it on the left. The Diff tab on the right shows two edits in brief.md and three database rows.](docs/assets/readme/issue-and-diff-en.png)

#### PR Summary

The [workspace model](https://work-system.dalpha.so/docs/agents/models/) groups file changes by purpose and summarizes edits to each database you can access. [Expand a file in the summary](https://work-system.dalpha.so/docs/projects/reviews/) to see the exact lines behind the explanation.

![The expanded file shows the old and new amounts. The next section explains how the database edits account for the difference.](docs/assets/readme/pr-summary-lines-en.png)

### Project Files

Your editor, Work System and your agent all use the [same files on your Mac](https://work-system.dalpha.so/docs/files/browse/). Save a file here and the change appears in your editor and in `git diff`.

[**Comment on a sentence or a line of code**](https://work-system.dalpha.so/docs/files/comments/). Jump from the comment to the passage, or select the highlight to reopen the conversation and ask an agent to check it. Comments stay out of the file.

![A highlighted total in brief.md beside a teammate’s question and an agent’s calculation using the daily budgets.](docs/assets/readme/file-discussion-en.png)

#### Built-in editors and viewers

**[Markdown](https://work-system.dalpha.so/docs/files/markdown/)** renders checklists, tables and charts as you edit. **[Text Editor](plugins/text-editor)** highlights code by file type and includes find and replace, optional line numbers and a minimap.

![The Markdown workshop plan and TypeScript booking code in split view, with the file tree, line numbers and minimap visible.](docs/assets/readme/studio-editing.png)

**[PDF](https://work-system.dalpha.so/docs/files/media/)** lets you search, jump by thumbnail, zoom, rotate and switch between continuous, single-page and two-page views. **[Media](https://work-system.dalpha.so/docs/files/media/)** opens images, audio and video alongside your other files.

![The event program in PDF and a guest pass in Media are open side by side in the same project.](docs/assets/readme/studio-viewing.png)

### Structured Data

Use the built-in PostgreSQL database or [connect your own](https://work-system.dalpha.so/docs/data/databases/). **Even a single row can have its own thread.** [Entities](https://work-system.dalpha.so/docs/data/entities/) link records across tables, so you can see a customer’s orders and the discussions about them together.

#### Database pull requests

[Edit cells or run SQL](https://work-system.dalpha.so/docs/data/tables/) on an issue branch. **Query the proposed values while the original data stays intact.** You can [submit a data-only PR](https://work-system.dalpha.so/docs/data/changes/) without a GitHub repository, or send file and data changes for review together.

![The issue branch highlights two new rows in green and one changed status in amber. The sidebar shows which issue is active.](docs/assets/readme/branch-table-en.png)

Reviewers can compare old and new values, discuss individual cells and check schema changes before the team applies the edits.

![A reviewer’s comment appears directly below the changed status, followed by the two new records.](docs/assets/readme/row-comments-en.png)

#### SQL charts in Markdown

**[Embed a query in a document, thread or PR](https://work-system.dalpha.so/docs/data/queries/).** A chart in a regular thread shows the original data. In a PR description, the same SQL includes the proposed changes, so reviewers can see their impact before approval.

![The same SQL in a thread and a PR. Meta rises from $952 to $1,152 a day while YouTube falls from $280 to $80.](docs/assets/readme/compare-budgets-en.png)

Readers can inspect the SQL and refresh results with their own permissions. Save a calculation as a [metric](https://work-system.dalpha.so/docs/data/metrics/) to reuse it across reports.

### Custom Apps and plugins

**[Find an editor by file extension](https://work-system.dalpha.so/docs/plugins/manage/)** and open the file in a project tab. For example, preview a workbook attached to a message, then edit the project copy in Sheet.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word documents | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel workbooks |
| --- | --- |
| [![The Open Studio handbook in Docs.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Summer budget and remaining spend in Sheet.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint presentations** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · Vector artwork** |
| [![The first slide of an Open Studio presentation in Slides.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![An event badge with editable layers in Vector.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[Browse all plugins →](https://github.com/dalphakr/work-system-plugin) · [Install or update a plugin →](https://work-system.dalpha.so/docs/plugins/manage/)

#### Build a plugin with an agent

**A plugin can turn a folder into a [custom file type](https://work-system.dalpha.so/docs/plugins/custom-files/).** Ask an agent to build the editor your team needs. In the Campaigns example, people edit a budget visually while the agent works directly with `campaign.json` and `brief.md`. Git tracks both files.

![The Campaigns example opens a campaign folder as one file with editable budgets and spending by channel.](docs/assets/readme/spring-sale-campaign-en.webp)

[Explore Campaigns](https://work-system.dalpha.so/#/s/campaign) · [Build a plugin with an agent](https://work-system.dalpha.so/docs/plugins/build/) · [Contribute a plugin](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)

### Direct messages

**Share a post in a [direct message](https://work-system.dalpha.so/docs/threads/messages/) to discuss it privately.** Open the original thread beside your chat to check what the team decided. Sharing preserves the original channel’s access rules.

![A shared post in a direct message opens the full channel discussion and its linked issue on the right.](docs/assets/readme/shared-thread-en.png)

### Search and tabs

[Search across conversations](https://work-system.dalpha.so/docs/navigation/search/) by author, channel, date or type. Open a match beside the results and follow its replies. Keep an issue in a [floating tab](https://work-system.dalpha.so/docs/navigation/tabs/) as you switch between files and reviews.

![Search results on the left and a discussion with its linked issue on the right. A floating tab keeps the issue handy.](docs/assets/readme/search-and-tabs-en.png)

### Try it with sample data

[Follow a budget change from discussion to pull request →](docs/spring-sale.md)

Use the sample brief and PostgreSQL table to check a proposal with an agent, review the edits together and verify the total with SQL.

## Where your work lives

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
