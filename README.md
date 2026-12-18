<h1 align="center">
  <img src="docs/assets/work-system.png" width="40" height="40" align="top" alt="">
  Work System
</h1>

<p align="center">
  <strong>A self-hosted collaboration platform for teams working with AI agents.</strong><br>
  Team chat, issue tracking, Git reviews, and a PostgreSQL editor in one Mac app.
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="https://work-system.dalpha.so/">Demo</a> ·
  <a href="https://work-system.dalpha.so/docs/">Docs</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workspace-en-dark.png">
  <img width="100%" src="docs/assets/workspace-en.png" alt="Work System in split view. A project channel on the left and an agent reviewing open issues and release notes on the right.">
</picture>

## Why Work System

A Git diff shows what changed. The constraints that shaped it often live in team chat, and the alternatives someone tried with an AI agent stay in a private session. Reviewers need both.

In Work System, **the thread is also the agent session**. Run Codex or Claude Code right where the discussion started. The agent receives the relevant conversation and can work in your local Git checkout. You decide which replies and work logs to share. Turn a reply into an issue and open a pull request in that thread. Reviewers can follow the change all the way back to the decision.

## Features

<table>
<tr>
<td width="50%" valign="top">
  <strong><a href="#agents-threads-and-git">Bring an agent into a discussion</a></strong><br>
  Start a private session from a team message or a file comment, then share the parts your teammates need.<br><br>
  <a href="docs/assets/readme/private-thread.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/private-thread-dark.png"><img width="100%" src="docs/assets/readme/private-thread.png" alt="An agent checks release blockers in a private reply."></picture></a>
</td>
<td width="50%" valign="top">
  <strong><a href="#database-pull-requests">Review database changes like code</a></strong><br>
  Compare rows, cells, and schema changes in a PR, with or without file edits.<br><br>
  <a href="docs/assets/readme/data-changes.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/data-changes-dark.png"><img width="100%" src="docs/assets/readme/data-changes.png" alt="A pull request includes changes to customers and the orders schema."></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
  <strong><a href="#sql-in-markdown">Build dashboards in Markdown</a></strong><br>
  Write a query once and use it in a chart, a report, or a PR to preview the proposed data.<br><br>
  <a href="docs/assets/readme/report.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/report-dark.png"><img width="100%" src="docs/assets/readme/report.png" alt="A monthly revenue chart rendered in a report."></picture></a>
</td>
<td width="50%" valign="top">
  <strong><a href="#plugins-and-custom-file-types">Build your own tools</a></strong><br>
  Use the ChatGPT plugin format to add interactive widgets and give a Git folder its own file extension and editor.<br><br>
  <a href="docs/assets/readme/widget.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/widget-dark.png"><img width="100%" src="docs/assets/readme/widget.png" alt="A CRM widget displays customer cards with their owners and status."></picture></a>
</td>
</tr>
</table>

## Get started

To try it on one Mac, install **Work System Server**. It includes the app, the server, and PostgreSQL. Desktop apps require **Apple Silicon and macOS 15 or later**.

| Your setup | Latest release | First step |
| --- | --- | --- |
| Try it solo or host a team on one Mac | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [Create a workspace](https://work-system.dalpha.so/docs/start/create/) |
| Join a team | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [Open your invite link](https://work-system.dalpha.so/docs/start/join/) |
| Host on Linux | [Docker build archive](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [Run the server](https://work-system.dalpha.so/docs/hosting/docker/), then enter its setup code in the Mac client |

**Starting a workspace?** Create the owner account. **Joining a team?** Open your invite to set up your own account.

<p align="center">
  <a href="docs/assets/readme/setup.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/setup-dark.png"><img width="396" src="docs/assets/readme/setup.png" alt="Set up your workspace asks for a workspace name and owner account."></picture></a>
  <a href="docs/assets/readme/invitation.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/invitation-dark.png"><img width="396" src="docs/assets/readme/invitation.png" alt="An invited member joins Atlas with a name and password."></picture></a>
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

## Agents, threads, and Git

- **Control what you share.** Local agent replies [start private](https://work-system.dalpha.so/docs/threads/private/), even in a public thread. Share one post or a whole branch of replies. In a public thread, mention a [cloud agent](https://work-system.dalpha.so/docs/agents/cloud/) your team has connected.
- **Inspect the context.** Open [Context](https://work-system.dalpha.so/docs/agents/context/) on a reply to see the channel summary and posts sent to the agent. Check its work log to see which files it read and commands it ran.

<p align="center">
  <a href="docs/assets/readme/sharing.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sharing-dark.png"><img width="396" src="docs/assets/readme/sharing.png" alt="Share only this post or include the replies and work logs."></picture></a>
  <a href="docs/assets/readme/work-log.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/work-log-dark.png"><img width="396" src="docs/assets/readme/work-log.png" alt="The expanded work log shows context, commands, a data query, and an edited file."></picture></a>
</p>

- **Work in a real checkout.** [Link a GitHub repository](https://work-system.dalpha.so/docs/projects/setup/) and [turn a project post or reply into an issue](https://work-system.dalpha.so/docs/projects/issues/). Review the local changes, choose what to include, and [request a review](https://work-system.dalpha.so/docs/projects/reviews/). Unsubmitted edits stay on your Mac.
- **Discuss a specific passage.** Select text in code or Markdown and press `⌘⇧M` to [start a comment thread](https://work-system.dalpha.so/docs/files/comments/). Click the quote to jump back to the source, or keep the discussion open in a [split view or floating tab](https://work-system.dalpha.so/docs/navigation/tabs/).

<p align="center">
  <a href="docs/assets/readme/issue.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/issue-dark.png"><img width="396" src="docs/assets/readme/issue.png" alt="A channel post with issue ATL-128, its assignee and due date."></picture></a>
  <a href="docs/assets/readme/file-comment.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/file-comment-dark.png"><img width="396" src="docs/assets/readme/file-comment.png" alt="A comment quotes the sentence about restoring saved views in release-notes.md."></picture></a>
</p>

### Choose what goes into the PR

In **Local changes**, compare the files side by side. In the PR composer, leave out any edits you want to keep working on. Here the implementation and release notes go together, while the keyboard shortcuts stay local.

<p align="center">
  <a href="docs/assets/readme/file-diff.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/file-diff-dark.png"><img width="100%" src="docs/assets/readme/file-diff.png" alt="Split diff for filters.ts shows the storage key changing to include the view ID."></picture></a>
</p>

<p align="center">
  <a href="docs/assets/readme/select-changes.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/select-changes-dark.png"><img width="100%" src="docs/assets/readme/select-changes.png" alt="A draft PR includes two files and leaves the third unchecked."></picture></a>
</p>

## Database pull requests

Work System has a table editor similar to [Supabase’s](https://supabase.com/docs/guides/database/tables) and a SQL editor for [built-in and external PostgreSQL databases](https://work-system.dalpha.so/docs/data/databases/).

**You can open and merge a [data-only PR](https://work-system.dalpha.so/docs/data/changes/) without a GitHub account or a Git repository.** If a change spans a file and a table, include both in the same review.

<p align="center">
  <a href="docs/assets/readme/mixed-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/mixed-review-dark.png"><img width="100%" src="docs/assets/readme/mixed-review.png" alt="A pull request ready to merge includes a Markdown report and two database tables."></picture></a>
</p>

1. Edit cells, run SQL, or [change a table’s structure](https://work-system.dalpha.so/docs/data/tables/) on an issue. The changes stay on your device until you submit them.

   <p align="center">
     <a href="docs/assets/readme/table-editor.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/table-editor-dark.png"><img width="100%" src="docs/assets/readme/table-editor.png" alt="Local edits to customers. Color highlights changed values, a removed row, and an added row."></picture></a>
   </p>

2. Choose the tables to include. Reviewers can compare individual values, comment on a cell, and request changes.

   <p align="center">
     <a href="docs/assets/readme/row-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/row-review-dark.png"><img width="396" src="docs/assets/readme/row-review.png" alt="A reviewer comments on a change to a customer’s status."></picture></a>
     <a href="docs/assets/readme/schema-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/schema-review-dark.png"><img width="396" src="docs/assets/readme/schema-review.png" alt="Before and after definitions of orders show a type change, a new column, and a removed column."></picture></a>
   </p>

3. Resolve conflicts and merge. To undo a supported change later, use **History → Revert** to prepare a new local edit for review.

[Entities](https://work-system.dalpha.so/docs/data/entities/) bring related rows and discussions together by a shared key, such as a customer ID. [Metrics](https://work-system.dalpha.so/docs/data/metrics/) let the team define a calculation once and reuse it across reports.

<p align="center">
  <a href="docs/assets/readme/entity.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/entity-dark.png"><img width="396" src="docs/assets/readme/entity.png" alt="The Stark Logistics customer record joins related deals and discussion."></picture></a>
  <a href="docs/assets/readme/metric.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/metric-dark.png"><img width="396" src="docs/assets/readme/metric.png" alt="A revenue metric defined in SQL with a monthly preview."></picture></a>
</p>

## SQL in Markdown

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

[Query blocks](https://work-system.dalpha.so/docs/data/queries/) can feed tables, charts, and dropdowns. A second query can reference `{{ issues_by_status }}`. When you query a table being changed in a PR, the PR description previews the proposed values while a regular thread still shows the original data.

Combine several queries in a document to show key figures and trends together.

<p align="center">
  <a href="docs/assets/readme/monthly-report.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/monthly-report-dark.png"><img width="100%" src="docs/assets/readme/monthly-report.png" alt="Markdown report with revenue, order volume and a six-month trend."></picture></a>
</p>

## Plugins and custom file types

Work System uses the [ChatGPT plugin package format](https://developers.openai.com/plugins/build/plugins). Put `plugin.json` at the package root. Add `mcp.json` for bundled MCP servers and `skills/` for agent instructions. Widgets can use MCP Apps or [`window.openai.callTool`](apps/web/src/features/plugins/openai-compat.js) to run tools in a thread.

The [built-in plugins](plugins) handle [Markdown](https://work-system.dalpha.so/docs/files/markdown/), PDFs, images, audio, and video. Your team can [distribute its own plugins](https://work-system.dalpha.so/docs/plugins/manage/) from a project folder or ZIP archive.

A [custom file type](https://work-system.dalpha.so/docs/plugins/custom-files/) can give a folder in Git a dedicated editor. Two working examples are included in this repository.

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

### Build a plugin with an agent

The [plugin guide](https://work-system.dalpha.so/docs/plugins/build/) shows how a team can build a dashboard around `campaign.json` and `brief.md`. People edit the budget visually, agents work with the same files, and Git tracks the changes.

![Example Campaigns plugin with per-channel budgets and two edited amounts.](docs/assets/campaign-en.png)

## Where your work lives

[Your workspace server](https://work-system.dalpha.so/docs/concepts/ownership/) stores conversations, issues, and reviews. Files live in Git and on your Mac. Tables live in PostgreSQL. Local agent conversations sync privately to your account. When you use an external model, it receives the context for that request.

To keep working in an existing clone, choose **Link local folder → Choose existing folder** and select the repository on your Mac.

<p align="center">
  <a href="docs/assets/readme/local-folder.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/local-folder-dark.png"><img width="100%" src="docs/assets/readme/local-folder.png" alt="Link a project to an existing local Git checkout on this Mac."></picture></a>
</p>

## Development and contributions

The [architecture guide](docs/architecture.md) covers the [desktop app](apps/desktop), [web client](apps/web), [local runtime](apps/local), and [server](apps/server). Use the Node.js and pnpm versions in [package.json](package.json), install dependencies with `pnpm install --frozen-lockfile`, and run the checks for the packages you change.

[Contributing](CONTRIBUTING.md) · [Issues](https://github.com/dalphakr/work-system/issues) · [Private security reports](SECURITY.md) · [macOS builds and releases](ops/release-mac.md) · [Releases](https://github.com/dalphakr/work-system/releases)
