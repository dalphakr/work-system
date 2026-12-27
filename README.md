<h1 align="center">
  <img src="docs/assets/work-system.png" width="40" height="40" align="top" alt="">
  Work System
</h1>

<p align="center">
  <strong>A self-hosted collaboration platform for teams working with AI agents.</strong><br>
  Team chat, GitHub projects, and a PostgreSQL editor in one Mac app.
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#get-started">Get started</a> ·
  <a href="https://work-system.dalpha.so/">Demo</a> ·
  <a href="https://work-system.dalpha.so/docs/">Docs</a> ·
  <a href="https://github.com/dalphakr/work-system-plugin">Plugins</a> ·
  <a href="#license">License</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workspace-en-dark.png">
  <img width="100%" src="docs/assets/workspace-en.png" alt="Work System in split view. A project channel on the left and an agent reviewing open issues and release notes on the right.">
</picture>

## Why Work System

A pull request shows what changed. The reason is often buried in last week’s team chat or in a private AI session.

In Work System, **the thread is also the agent session**. Start Codex or Claude Code from a reply and the discussion comes with it. Explore alternatives privately, then share the answer and as much of the work log as your team needs.

**A project pairs one GitHub repository with a working folder on your Mac.** Turn a reply into an issue, work on its branch, and open a pull request (PR) right under the issue. A reviewer can trace a changed line or database row back to the original question.

## Features

| Feature | What you can do |
| --- | --- |
| [Threads](#threads-and-channels) | Follow one part of a channel discussion and catch up in **Home → Threads**. |
| [Direct messages](#direct-messages) | Discuss a channel post with a teammate or group, or send it to yourself. |
| [Projects and Git](#projects-and-git) | Turn a reply into an issue, work on its branch, and open a PR in the thread. |
| [Project Files](#project-files) | Edit Markdown, search PDFs, and comment on a sentence or line of code. |
| [Structured Data](#structured-data) | Edit PostgreSQL tables, review [data changes](#database-pull-requests), and [chart SQL results in Markdown](#sql-in-markdown). |
| [AI Models & Agents](#ai-models-and-agents) | Run local agents, mention cloud agents, and approve actions in the thread. |
| [Custom Apps](#custom-apps-and-plugins) | Build plugins with interactive widgets, custom file types, and editors. |
| [Search and tabs](#search-and-tabs) | Find a decision in a reply and keep it in view as you switch files. |

### Threads and channels

A [channel](https://work-system.dalpha.so/docs/threads/channels/) can belong to the whole workspace, a project, or a folder in its repository. Every post starts a thread. **Any reply can start a conversation of its own.** Follow the reply about a migration to get the answers you need without following the entire release discussion.

<p align="center">
  <a href="docs/assets/readme/threads-inbox.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/threads-inbox-dark.png"><img width="100%" src="docs/assets/readme/threads-inbox.png" alt="Unread conversations from two project channels and the team design channel in Home."></picture></a>
</p>

- **Catch up.** [Home → Threads](https://work-system.dalpha.so/docs/navigation/inbox/) collects conversations you started, replied to, or followed. **Sent** lists your own posts. Save a reply for **Later** and mark it complete without closing the team's issue.
- **Bring the answer back.** Choose [Send to channel](https://work-system.dalpha.so/docs/threads/writing/) when replying. The same message appears in the channel and under the question that prompted it.

### Direct messages

Press `⌘N` for a [one-to-one or group DM](https://work-system.dalpha.so/docs/threads/messages/). Here Anna shares Mina's question with James. They can discuss the implementation privately and jump back to the original post to answer Mina. The link respects the original channel's permissions.

<p align="center">
  <a href="docs/assets/readme/direct-messages.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/direct-messages-dark.png"><img width="100%" src="docs/assets/readme/direct-messages.png" alt="Anna shares a question from the Atlas dashboard channel with James and discusses it in a DM."></picture></a>
</p>

**Your own DM is a scratchpad.** Forward a post to yourself, ask a local agent to try a few approaches, and take just your conclusion back to the team.

### Projects and Git

A workspace can hold many projects. [Create one](https://work-system.dalpha.so/docs/projects/setup/) from a new or existing GitHub repository. Your team can read its files in Work System before cloning anything.

In the **Studio** workspace, the **Atlas** project points to `example/atlas` on GitHub. Each teammate can clone the repo or choose **Link local folder → Choose existing folder** to use a checkout they already have, such as `~/Projects/atlas`.

<p align="center">
  <a href="docs/assets/readme/new-project.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/new-project-dark.png"><img width="334" src="docs/assets/readme/new-project.png" alt="New project connects Atlas to the existing example/atlas GitHub repository with the issue prefix ATL."></picture></a>
  <a href="docs/assets/readme/local-folder.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/local-folder-dark.png"><img width="464" src="docs/assets/readme/local-folder.png" alt="Link a project to an existing local Git checkout on this Mac."></picture></a>
</p>


#### From a comment to a pull request

The team agrees that each view should remember its own filters. That decision becomes **ATL-128**.

1. **Turn a post into a task.** Choose [Create new issue](https://work-system.dalpha.so/docs/projects/issues/) on a project post, reply, or file comment. Assign it, set a due date, and track it in **My issues**. Reply with another issue to split the work.
2. **Work in the same checkout as your agent.** Choose **Set as current issue** to create or switch to the issue branch. If you started on the wrong branch, bring your edits along. If you leave them behind, Work System restores them when you switch back.
3. **Reply with a PR.** Choose which changes to include. Teammates open **Reviews** to compare the diff, comment on a line or cell, request changes, or approve. The discussion stays attached to the issue.

<p align="center">
  <a href="docs/assets/readme/issue.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/issue-dark.png"><img width="396" src="docs/assets/readme/issue.png" alt="A channel post with issue ATL-128, its assignee and due date."></picture></a>
  <a href="docs/assets/readme/file-comment.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/file-comment-dark.png"><img width="396" src="docs/assets/readme/file-comment.png" alt="A comment quotes the sentence about restoring saved views in release-notes.md."></picture></a>
</p>

### Project Files

Open the folder you use in your editor. Save an edit to a tracked file and it shows up in `git diff`. The tree below marks two modified files and one new file. The release checklist pulls issue counts into a Markdown chart.

<p align="center">
  <a href="docs/assets/readme/project-files.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/project-files-dark.png"><img width="100%" src="docs/assets/readme/project-files.png" alt="The Atlas checkout on issue ATL-128. The file tree marks three local changes beside a Markdown release checklist."></picture></a>
</p>

- **Write in the repo.** Use `/` for tables, callouts, and checklists in [Markdown](https://work-system.dalpha.so/docs/files/markdown/). Type `[[` to link a file. If another editor changes the file while you're working, choose which version to keep.
- **Discuss a passage.** Select text in code or Markdown and press `⌘⇧M` to [quote it in a comment](https://work-system.dalpha.so/docs/files/comments/). Click the quote to jump back. Comments add no markup to the file.
- **Review [PDFs and media](https://work-system.dalpha.so/docs/files/media/).** Search a PDF with `⌘F`, zoom into an image, or play an audio or video attachment in the same workspace.

#### Choose what goes into the PR

Compare changes in the [local checkout](https://work-system.dalpha.so/docs/files/browse/). In this example, each saved view gets its own filter settings.

<p align="center">
  <a href="docs/assets/readme/file-diff.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/file-diff-dark.png"><img width="100%" src="docs/assets/readme/file-diff.png" alt="Split diff for filters.ts shows the storage key changing to include the view ID."></picture></a>
</p>

In the [PR composer](https://work-system.dalpha.so/docs/projects/changes/), James selects the implementation and release notes for [review](https://work-system.dalpha.so/docs/projects/reviews/). The unfinished keyboard shortcuts guide stays on his Mac.

<p align="center">
  <a href="docs/assets/readme/select-changes.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/select-changes-dark.png"><img width="100%" src="docs/assets/readme/select-changes.png" alt="A draft PR includes two files and leaves the third unchecked."></picture></a>
</p>

### Structured Data

Every workspace comes with a PostgreSQL database. You can also [connect an existing one](https://work-system.dalpha.so/docs/data/databases/). Browse schemas, filter rows, edit cells in a [Supabase-style table editor](https://supabase.com/docs/guides/database/tables), or run SQL. Open the discussion on a customer row to see why its status changed.

<p align="center">
  <a href="docs/assets/readme/structured-data.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/structured-data-dark.png"><img width="100%" src="docs/assets/readme/structured-data.png" alt="The customers table on issue ATL-124, with filters, a Structure tab, account owners, and comments on individual rows."></picture></a>
</p>

[Entities](https://work-system.dalpha.so/docs/data/entities/) bring together records and conversations that share a key, such as a customer ID. [Metrics](https://work-system.dalpha.so/docs/data/metrics/) let you define revenue once and break it down by month or customer segment wherever you use it.

<p align="center">
  <a href="docs/assets/readme/entity.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/entity-dark.png"><img width="396" src="docs/assets/readme/entity.png" alt="The Stark Logistics customer record joins related deals and discussion."></picture></a>
  <a href="docs/assets/readme/metric.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/metric-dark.png"><img width="396" src="docs/assets/readme/metric.png" alt="A revenue metric defined in SQL with a monthly preview."></picture></a>
</p>

#### Database pull requests

**You can open and merge a [data-only PR](https://work-system.dalpha.so/docs/data/changes/) without a GitHub account or a Git repository.** If the change also touches files, put both in one review. Here a Markdown report and the tables it uses are ready to merge together.

<p align="center">
  <a href="docs/assets/readme/mixed-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/mixed-review-dark.png"><img width="100%" src="docs/assets/readme/mixed-review.png" alt="A pull request ready to merge includes a Markdown report and two database tables."></picture></a>
</p>

1. Choose an issue in Structured Data. Edit cells, run SQL, or [change a table's structure](https://work-system.dalpha.so/docs/data/tables/). Your edits stay on this device until you submit them.

   <p align="center">
     <a href="docs/assets/readme/table-editor.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/table-editor-dark.png"><img width="100%" src="docs/assets/readme/table-editor.png" alt="Local edits to customers. Color highlights changed values, a removed row, and an added row."></picture></a>
   </p>

2. Select the tables for review. A teammate can comment on the exact cell that changed or compare column definitions side by side.

   <p align="center">
     <a href="docs/assets/readme/row-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/row-review-dark.png"><img width="396" src="docs/assets/readme/row-review.png" alt="A reviewer comments on a change to a customer’s status."></picture></a>
     <a href="docs/assets/readme/schema-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/schema-review-dark.png"><img width="396" src="docs/assets/readme/schema-review.png" alt="Before and after definitions of orders show a type change, a new column, and a removed column."></picture></a>
   </p>

3. Resolve conflicts and merge. To reverse a supported change later, **History → Revert** prepares a new local change for review.

#### SQL in Markdown

**Preview the impact before you merge.** If a PR changes prices, put a revenue query in its description. The chart uses the proposed prices. Run the same query in a regular thread to see revenue at the current prices.

<p align="center">
  <a href="docs/assets/readme/data-changes.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/data-changes-dark.png"><img width="396" src="docs/assets/readme/data-changes.png" alt="A pull request includes changes to customers and the orders schema."></picture></a>
  <a href="docs/assets/readme/report.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/report-dark.png"><img width="396" src="docs/assets/readme/report.png" alt="A monthly revenue chart rendered in a report."></picture></a>
</p>

Build reports with Markdown and SQL, as in [Evidence](https://github.com/evidence-dev/evidence). Paste this block into a Markdown file or thread to chart issues by status in your workspace. It queries a built-in, read-only view and respects each reader’s permissions.

````markdown
```sql issues_by_status
SELECT status, count(*) AS total
FROM work_system.issues
GROUP BY status
ORDER BY total DESC, status
```

{% bar_chart data="issues_by_status" x="status" y="total" title="Issues by status" /%}
````

The SQL editor returns four rows in this example. The Markdown chart plots the same counts.

<p align="center">
  <a href="docs/assets/readme/sql-editor.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sql-editor-dark.png"><img width="396" src="docs/assets/readme/sql-editor.png" alt="The SQL editor counts issues grouped by status."></picture></a>
  <a href="docs/assets/readme/markdown-chart.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/markdown-chart-dark.png"><img width="396" src="docs/assets/readme/markdown-chart.png" alt="The issues_by_status query draws a bar chart in release-status.md."></picture></a>
</p>

[Query blocks](https://work-system.dalpha.so/docs/data/queries/) can feed tables, charts, and dropdowns. A second query can reference `{{ issues_by_status }}`.

Combine several queries in a document to show key figures and trends together.

<p align="center">
  <a href="docs/assets/readme/monthly-report.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/monthly-report-dark.png"><img width="100%" src="docs/assets/readme/monthly-report.png" alt="Markdown report with revenue, order volume and a six-month trend."></picture></a>
</p>

### AI Models and Agents

**Workspace models** summarize channels and draft PR descriptions. **Local agents** run on your Mac through Codex or Claude Code. Use a subscription or API key. With Codex, you can also connect a local model that supports tool calls via Ollama or LM Studio. You can also [connect a cloud agent](https://work-system.dalpha.so/docs/agents/cloud/) that teammates can mention in public threads.

Open **AI Models & Agents → Activity** to see what's running, what needs a decision, and what finished. Select any run to return to its conversation.

<p align="center">
  <a href="docs/assets/readme/agent-activity.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/agent-activity-dark.png"><img width="100%" src="docs/assets/readme/agent-activity.png" alt="Activity shows Codex waiting for approval, Claude Code checking a migration, and two completed tasks."></picture></a>
</p>

- **Check what the agent saw.** [Context](https://work-system.dalpha.so/docs/agents/context/) shows the channel summary, recent activity, and posts included in a request. Expand the work log to inspect files, commands, and tool results.
- **Explore two answers.** Start a [side chat](https://work-system.dalpha.so/docs/agents/run/) from an earlier question while the first run continues. The conversations branch, but both agents still work in the same local folder.
- **Control what goes out.** Set [approval rules](https://work-system.dalpha.so/docs/agents/mcp/) for actions such as publishing a post or pushing a commit. Local agent conversations [start private](https://work-system.dalpha.so/docs/threads/private/). Publish one post or a whole branch of replies, with or without work logs.

<p align="center">
  <a href="docs/assets/readme/sharing.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sharing-dark.png"><img width="396" src="docs/assets/readme/sharing.png" alt="Share only this post or include the replies and work logs."></picture></a>
  <a href="docs/assets/readme/work-log.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/work-log-dark.png"><img width="396" src="docs/assets/readme/work-log.png" alt="The expanded work log shows context, commands, a data query, and an edited file."></picture></a>
</p>

You can [continue a conversation on another Mac](https://work-system.dalpha.so/docs/agents/sessions/). Running tasks and unsubmitted file edits stay on the original machine.

### Custom Apps and plugins

Open **Custom Apps** to find the [built-in](plugins) Markdown, PDF, and Media apps alongside your team's plugins. Can't remember which repository holds the release notes? Search once in Markdown to see [matching files across projects](https://work-system.dalpha.so/docs/plugins/overview/).

<p align="center">
  <a href="docs/assets/readme/custom-apps.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/custom-apps-dark.png"><img width="100%" src="docs/assets/readme/custom-apps.png" alt="The Markdown app finds release documents across Atlas and Handbook. Board and CRM appear alongside the built-in apps."></picture></a>
</p>

Pin a frequently used app to the sidebar or type `$` to add one to a post. A local agent can read the release notes from your checkout or use a plugin to look up a customer and return an interactive card right in the thread.

<p align="center">
  <a href="docs/assets/readme/private-thread.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/private-thread-dark.png"><img width="396" src="docs/assets/readme/private-thread.png" alt="An agent checks release blockers in a private reply."></picture></a>
  <a href="docs/assets/readme/widget.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/widget-dark.png"><img width="396" src="docs/assets/readme/widget.png" alt="A CRM widget displays customer cards with their owners and status."></picture></a>
</p>

#### Plugins and custom file types

Open **Custom Apps → Browse plugins** to [browse community plugins](https://github.com/dalphakr/work-system-plugin) by name, category or extension. You can add standalone tools, thread widgets and file editors. Search for `.xlsx`, choose **Install** next to GridCraft, review the file types and Agent skill, then choose **Add**. Edit a workbook in your project and review its changes in Git. An attachment opens as a read-only preview.

In supported editors, **Save a copy** creates a separate file. Choose a new project path or **Download** it to your device. Reopen a project on the same device to reconnect selected media, subject to current access. Choose **Print…** to print the document, or use the file’s **Open in** menu to open a new tab or compare views side by side.

Queue a video render or create a smaller editing proxy in a compatible plugin. Once the job appears in **Background jobs**, you can close the file tab. Keep Work System open and save the result when it’s ready.

[Build and contribute a plugin](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md). The example shows how to publish a standalone screen with HTML and JavaScript.

![GridCraft editing a project spreadsheet in Work System](https://raw.githubusercontent.com/dalphakr/work-system-plugin/v0.1.0/docs/gridcraft.png)

Work System uses the [ChatGPT plugin package format](https://developers.openai.com/plugins/build/plugins). Put `plugin.json` at the package root. Add `mcp.json` for bundled MCP servers and `skills/` for agent instructions. Widgets can use MCP Apps or [`window.openai.callTool`](apps/web/src/features/plugins/openai-compat.js) to run tools in a thread.

[Distribute a plugin](https://work-system.dalpha.so/docs/plugins/manage/) from a project folder or ZIP archive, or connect a remote MCP server. A [custom file type](https://work-system.dalpha.so/docs/plugins/custom-files/) lets your team work with a folder as a single file. This repository includes two working examples.

| Example | On disk | In Work System |
| --- | --- | --- |
| [CRM](apps/local/skills/work-system-plugin/examples/crm) | `.company` folder with JSON files | Edit a customer profile, browse the pipeline, or show a customer card in a thread. |
| [Board](apps/local/skills/work-system-plugin/examples/board) | `.board` folder with a SQLite database | Move cards between Todo, Doing, and Done. |

**CRM** groups company files by stage. Open a card to work on the corresponding customer record.

<p align="center">
  <a href="docs/assets/readme/crm-pipeline.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/crm-pipeline-dark.png"><img width="100%" src="docs/assets/readme/crm-pipeline.png" alt="The CRM example groups company files by stage in a sales pipeline."></picture></a>
</p>

**Board** opens a SQLite-backed file as a task board with three columns.

<p align="center">
  <a href="docs/assets/readme/board.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/board-dark.png"><img width="100%" src="docs/assets/readme/board.png" alt="The release.board file opens as three columns of task cards backed by SQLite."></picture></a>
</p>

#### Build a plugin with an agent

The [plugin guide](https://work-system.dalpha.so/docs/plugins/build/) shows how a team can build a dashboard around `campaign.json` and `brief.md`. People edit the budget visually, agents work with the same files, and Git tracks the changes.

![Example Campaigns plugin with per-channel budgets and two edited amounts.](docs/assets/campaign-en.png)

### Search and tabs

Press `⌘K` to [search](https://work-system.dalpha.so/docs/navigation/search/) for a phrase in posts and replies. Filter by author, project, date, or type. Open a decision next to the file it affects, then choose how long to keep it in view.

- **A quick look.** Press and hold a link to preview it in the Drawer. Press `Esc` to return.
- **A comparison.** Use [split view](https://work-system.dalpha.so/docs/navigation/tabs/) to put an issue beside a file. Each pane keeps its own back and forward history.
- **Across many files.** Move the issue to a floating tab with `⌘⇧J`. Press `⌘J` to bring it back above the file you're reading.

Use `⌃1` through `⌃6` to switch between Home, DM, Project Files, Structured Data, AI Models & Agents, and Custom Apps. Reopen a closed tab with `⌘⇧T`.

## Where your work lives

[Your workspace server](https://work-system.dalpha.so/docs/concepts/ownership/) stores conversations, issues, and reviews. Files live in Git and on your Mac. Tables live in PostgreSQL. Local agent conversations sync privately to your account. When you use an external model, it receives the context for that request.

## Get started

To try it on one Mac, install **Work System Server**. It includes the app, the server, and PostgreSQL. Desktop apps require **Apple Silicon and macOS 15 or later**.

| Your setup | Latest release | First step |
| --- | --- | --- |
| Try it solo or host a team on one Mac | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [Create a workspace](https://work-system.dalpha.so/docs/start/create/) |
| Join a team | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [Open your invite link](https://work-system.dalpha.so/docs/start/join/) |
| Host on Linux | [Docker build archive](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [Run the server](https://work-system.dalpha.so/docs/hosting/docker/), then enter its setup code in the Mac client |

Both Mac apps support signed updates from GitHub Releases. If you use **Work System 0.1.1685 or earlier**, wait for a [release](https://github.com/dalphakr/work-system/releases/latest) that includes `desktop-update.json`, then install its Work System client manually once. Subsequent updates come directly from GitHub.

**Starting a workspace?** Create the owner account. **Joining a team?** Open your invite to set up your own account.

**On your phone?** [Build the iPhone or Android app](apps/mobile/README.md) to join discussions, update issues, and read files and database records on the go. Use the workspace address and account you already have.

<p align="center">
  <a href="docs/assets/readme/setup.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/setup-dark.png"><img width="396" src="docs/assets/readme/setup.png" alt="Set up your workspace asks for a workspace name and owner account."></picture></a>
  <a href="docs/assets/readme/invitation.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/invitation-dark.png"><img width="396" src="docs/assets/readme/invitation.png" alt="An invited member joins Studio with a name and password."></picture></a>
</p>

When creating a workspace, connect a [workspace model](https://work-system.dalpha.so/docs/agents/models/) for channel summaries and PR descriptions. You can use a subscription, an API key, or a local model.

To run an agent on your Mac, open **AI Models & Agents → Agents → Add agent** and pick a harness and model.

<p align="center">
  <a href="docs/assets/readme/workspace-model.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/workspace-model-dark.png"><img width="396" src="docs/assets/readme/workspace-model.png" alt="Add a workspace model with a subscription, API key, or local model."></picture></a>
  <a href="docs/assets/readme/local-agent.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/local-agent-dark.png"><img width="396" src="docs/assets/readme/local-agent.png" alt="Select the Codex harness and the models for a local agent."></picture></a>
</p>

### What to try first

- **In a new workspace**, [start a thread](https://work-system.dalpha.so/docs/start/first-thread/) in a channel or a DM to yourself. Reply to a specific message to branch the discussion. No GitHub account is required.
- **With [Codex or Claude Code](https://work-system.dalpha.so/docs/agents/local/) connected**, choose **Write with AI** on a reply and ask, “What did we agree on, and what’s still open?”
- **With a [project folder](https://work-system.dalpha.so/docs/projects/setup/) linked**, open a file next to the thread. Ask the agent to compare it with the decision and [propose an edit](https://work-system.dalpha.so/docs/start/first-change/).

<p align="center">
  <a href="docs/assets/readme/write-with-ai.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/write-with-ai-dark.png"><img width="100%" src="docs/assets/readme/write-with-ai.png" alt="Write with AI in Codex asking which decisions are still open."></picture></a>
</p>

## Development and contributions

The [architecture guide](docs/architecture.md) covers the [desktop app](apps/desktop), [web client](apps/web), [local runtime](apps/local), and [server](apps/server). Use Node.js 22.24.0 and the pnpm version pinned in [package.json](package.json). Install dependencies with `pnpm install --frozen-lockfile` and run the checks for the packages you change.

[Contributing](CONTRIBUTING.md) · [Issues](https://github.com/dalphakr/work-system/issues) · [Private security reports](SECURITY.md) · [macOS builds and releases](ops/release-mac.md) · [Releases](https://github.com/dalphakr/work-system/releases)

## License

Copyright © 2026 주식회사 달파 (DALPHA Inc.) and Jinsu Choi.

Work System is source-available under the [Elastic License 2.0 (ELv2)](LICENSE). You can run it yourself for personal use or for your organization's own work, including commercial use, regardless of company size.

You may not offer Work System to third parties as a hosted or managed service that gives users access to any substantial set of its features or functionality. This applies to both free and paid services.

The [license grant](NOTICE) covers all past, current and future commits and releases to the extent the rights holders can license them. Previously granted rights remain in effect. Third-party and separately licensed components keep their own terms.

[Trademark guidance](TRADEMARK.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
