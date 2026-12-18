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
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workspace-en-dark.png">
  <img width="100%" src="docs/assets/workspace-en.png" alt="Work System in split view. A project channel on the left and an agent reviewing open issues and release notes on the right.">
</picture>

## Why Work System

A team discusses a change in chat. One person spends an hour working through the trade-offs with an AI agent and opens a pull request. The reviewer sees the diff, but the reasoning is still in a private session.

In Work System, **the conversation is also the agent session**. Run Codex or Claude Code right where the discussion started. The agent receives the relevant conversation and can work in your local Git checkout. You decide which replies and work logs to share. Turn a reply into an issue and open a pull request in that thread. Reviewers can follow the change all the way back to the decision.

## Features

- **[Bring an agent into a discussion.](#agents-threads-and-git)** Start a private session from a team message or a file comment, then share the parts your teammates need.
- **[Review database changes like code.](#database-pull-requests)** Compare rows, cells, and schema changes in a PR, with or without file edits.
- **[Build dashboards in Markdown.](#sql-in-markdown)** Write a query once and use it in a chart, a report, or a PR to preview the proposed data.
- **[Build your own tools.](#plugins-and-custom-file-types)** Use the ChatGPT plugin format to add interactive widgets and give a Git folder its own file extension and editor.

## Get started

To try it on one Mac, install **Work System Server**. It includes the app, the server, and PostgreSQL. Desktop apps require **Apple Silicon and macOS 15 or later**.

| Your setup | Latest release | First step |
| --- | --- | --- |
| Try it solo or host a team on one Mac | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [Create a workspace](https://work-system.dalpha.so/docs/start/create/) |
| Join a team | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [Open your invite link](https://work-system.dalpha.so/docs/start/join/) |
| Host on Linux | [Docker build archive](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [Run the server](https://work-system.dalpha.so/docs/hosting/docker/), then enter its setup code in the Mac client |

When creating a workspace, connect a [workspace model](https://work-system.dalpha.so/docs/agents/models/) for channel summaries and PR descriptions. You can use a subscription, an API key, or a local model.

### What to try first

- **In a new workspace**, [start a thread](https://work-system.dalpha.so/docs/start/first-thread/) in a channel or a DM to yourself. Reply to a specific message to branch the discussion. No GitHub account is required.
- **With [Codex or Claude Code](https://work-system.dalpha.so/docs/agents/local/) connected**, choose **Write with AI** on a reply and ask, “What did we agree on, and what’s still open?”
- **With a [project folder](https://work-system.dalpha.so/docs/projects/setup/) linked**, open a file next to the thread. Ask the agent to compare it with the decision and [propose an edit](https://work-system.dalpha.so/docs/start/first-change/).

## Agents, threads, and Git

- **Control what you share.** Local agent replies [start private](https://work-system.dalpha.so/docs/threads/private/), even in a public thread. Share one post or a whole branch of replies. In a public thread, mention a [cloud agent](https://work-system.dalpha.so/docs/agents/cloud/) your team has connected.
- **Inspect the context.** Open [Context](https://work-system.dalpha.so/docs/agents/context/) on a reply to see the channel summary and posts sent to the agent. Check its work log to see which files it read and commands it ran.
- **Work in a real checkout.** [Link a GitHub repository](https://work-system.dalpha.so/docs/projects/setup/) and [turn a project post or reply into an issue](https://work-system.dalpha.so/docs/projects/issues/). Review the local changes, choose what to include, and [request a review](https://work-system.dalpha.so/docs/projects/reviews/). Unsubmitted edits stay on your Mac.
- **Discuss a specific passage.** Select text in code or Markdown and press `⌘⇧M` to [start a comment thread](https://work-system.dalpha.so/docs/files/comments/). Click the quote to jump back to the source, or keep the discussion open in a [split view or floating tab](https://work-system.dalpha.so/docs/navigation/tabs/).

## Database pull requests

Work System has a table editor similar to [Supabase’s](https://supabase.com/docs/guides/database/tables) and a SQL editor for [built-in and external PostgreSQL databases](https://work-system.dalpha.so/docs/data/databases/).

**You can open and merge a [data-only PR](https://work-system.dalpha.so/docs/data/changes/) without a GitHub account or a Git repository.** If a change spans a file and a table, include both in the same review.

1. Edit cells, run SQL, or [change a table’s structure](https://work-system.dalpha.so/docs/data/tables/) on an issue. The changes stay on your device until you submit them.
2. Choose the tables to include. Reviewers can compare individual values, comment on a cell, and request changes.
3. Resolve conflicts and merge. To undo a supported change later, use **History → Revert** to prepare a new local edit for review.

[Entities](https://work-system.dalpha.so/docs/data/entities/) bring related rows and discussions together by a shared key, such as a customer ID. [Metrics](https://work-system.dalpha.so/docs/data/metrics/) let the team define a calculation once and reuse it across reports.

## SQL in Markdown

Build reports with Markdown and SQL, as in [Evidence](https://github.com/evidence-dev/evidence). Paste this block into a Markdown file or thread to chart issues by status in your workspace. It queries a built-in, read-only view and respects each reader’s permissions.

````markdown
```sql issues_by_status
SELECT status, count(*) AS total
FROM work_system.issues
GROUP BY status
ORDER BY total DESC, status
```

{% bar_chart data="issues_by_status" x="status" y="total" /%}
````

[Query blocks](https://work-system.dalpha.so/docs/data/queries/) can feed tables, charts, and dropdowns. A second query can reference `{{ issues_by_status }}`. When you query a table being changed in a PR, the PR description previews the proposed values while a regular thread still shows the original data.

## Plugins and custom file types

Work System uses the [ChatGPT plugin package format](https://developers.openai.com/plugins/build/plugins). Put `plugin.json` at the package root. Add `mcp.json` for bundled MCP servers and `skills/` for agent instructions. Widgets can use MCP Apps or [`window.openai.callTool`](apps/web/src/features/plugins/openai-compat.js) to run tools in a thread.

The [built-in plugins](plugins) handle [Markdown](https://work-system.dalpha.so/docs/files/markdown/), PDFs, images, audio, and video. Your team can [distribute its own plugins](https://work-system.dalpha.so/docs/plugins/manage/) from a project folder or ZIP archive.

A [custom file type](https://work-system.dalpha.so/docs/plugins/custom-files/) can give a folder in Git a dedicated editor. Two working examples are included in this repository.

| Example | On disk | In Work System |
| --- | --- | --- |
| [CRM](apps/local/skills/work-system-plugin/examples/crm) | `.company` folder with JSON files | Edit a customer profile, browse the pipeline, or show a customer card in a thread. |
| [Board](apps/local/skills/work-system-plugin/examples/board) | `.board` folder with a SQLite database | Move cards between Todo, Doing, and Done. |

<details>
<summary>Example dashboard built around a custom .campaign file</summary>

The [plugin guide](https://work-system.dalpha.so/docs/plugins/build/) shows how a team can build a dashboard around `campaign.json` and `brief.md`. People edit the budget visually, agents work with the same files, and Git tracks the changes.

![Example Campaigns plugin with per-channel budgets and two edited amounts.](docs/assets/campaign-en.png)

</details>

## Where your work lives

[Your workspace server](https://work-system.dalpha.so/docs/concepts/ownership/) stores conversations, issues, and reviews. Files live in Git and on your Mac. Tables live in PostgreSQL. Local agent conversations sync privately to your account. When you use an external model, it receives the context for that request.

## Development and contributions

The [architecture guide](docs/architecture.md) covers the [desktop app](apps/desktop), [web client](apps/web), [local runtime](apps/local), and [server](apps/server). Use the Node.js and pnpm versions in [package.json](package.json), install dependencies with `pnpm install --frozen-lockfile`, and run the checks for the packages you change.

[Contributing](CONTRIBUTING.md) · [Issues](https://github.com/dalphakr/work-system/issues) · [Private security reports](SECURITY.md) · [macOS builds and releases](ops/release-mac.md) · [Releases](https://github.com/dalphakr/work-system/releases)
