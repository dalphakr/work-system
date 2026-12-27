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

**Every reply can start its own thread.** [Follow one question](https://work-system.dalpha.so/docs/navigation/inbox/) in a long discussion, or mute just that part and keep following the rest.

[Send a decision to the channel](https://work-system.dalpha.so/docs/threads/writing/) and the same reply appears in both places. Teammates can open it to read the discussion that led to it. [Sharing a thread](https://work-system.dalpha.so/docs/threads/private/) in another channel or DM preserves the original access rules.

### AI Models and Agents

**Start [Codex or Claude Code](https://work-system.dalpha.so/docs/agents/local/) from a reply or a file comment.** Your agent can read the discussion and edit files in your project folder. Its reply shows the tools it used and the files it changed.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/file-comment-dark.png">
    <img width="54%" align="middle" src="docs/assets/readme/file-comment.png" alt="A teammate quotes the release notes and asks for rollback steps.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/work-log-dark.png">
    <img width="43%" align="middle" src="docs/assets/readme/work-log.png" alt="The agent reads the file, checks the issues and edits the same release notes.">
  </picture>
</p>

- **Inspect the [context](https://work-system.dalpha.so/docs/agents/context/) the agent received**, including the channel summary and individual posts. Channel members can correct the summary for future requests.
- **Try another approach in a [private side chat](https://work-system.dalpha.so/docs/agents/run/)** while the first task continues. Both chats use the same working folder.
- **[Share selected replies or the whole exchange](https://work-system.dalpha.so/docs/threads/private/).** You choose whether to share commands, output and filenames from the work log.
- **Mention a cloud agent like [@Dot](https://work-system.dalpha.so/docs/agents/cloud/)** in a public thread. Teammates can ask follow-up questions and review approval requests there.

### Projects and Git

**Turn a reply into an [issue](https://work-system.dalpha.so/docs/projects/issues/) with an owner and a due date.** The discussion stays right above it.

Each project pairs a [GitHub repository with a folder on your Mac](https://work-system.dalpha.so/docs/projects/setup/). Starting work on an issue creates a shared Git branch. When you switch issues, take uncommitted edits with you or leave them on the branch until you return.

#### Pull requests in the discussion

[Open a pull request (PR)](https://work-system.dalpha.so/docs/projects/changes/) as a reply to the issue. **Review Git files and PostgreSQL tables in the same PR.** Comment on a line of code, a row or a single cell, then follow the thread back to the original request.

#### PR Summary

The [workspace model](https://work-system.dalpha.so/docs/agents/models/) groups file changes by purpose and summarizes edits to each database you can access. [Expand a file in the summary](https://work-system.dalpha.so/docs/projects/reviews/) to check the exact lines behind an explanation.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-summary-en-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-summary-en.png" alt="PR Summary cites the lines that changed in a document and explains the related edits to a PostgreSQL table.">
</picture>

### Structured Data

Use the built-in PostgreSQL database or [connect your own](https://work-system.dalpha.so/docs/data/databases/). **Even a single row can have its own thread.** Open a record to read the discussion or turn a question about it into a project issue.

#### Database pull requests

Edit [table cells](https://work-system.dalpha.so/docs/data/tables/) or write SQL on an issue branch. [Review old and new values](https://work-system.dalpha.so/docs/data/changes/), check schema changes and resolve conflicts before applying the edits. Data-only PRs work without GitHub.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-rows-en-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-rows-en.png" alt="A reviewer comments on a changed status directly above two new rows in the same table.">
</picture>

#### SQL charts in Markdown

[Embed a query](https://work-system.dalpha.so/docs/data/queries/) in a document or discussion. **The same chart can show current figures in a thread and proposed figures in a PR.** Readers can inspect the SQL and refresh the results with their own database permissions.

[Entities](https://work-system.dalpha.so/docs/data/entities/) bring related records and discussions together by ID. [Metrics](https://work-system.dalpha.so/docs/data/metrics/) let the team define a calculation like revenue once and reuse it across reports.

### Project Files

**Your editor, Work System and your local agent use the [same files](https://work-system.dalpha.so/docs/files/browse/).** Save here and the change appears in your editor and in `git diff`.

[Comment on a sentence or a line of code](https://work-system.dalpha.so/docs/files/comments/). Click the quote to jump to the passage, or the highlighted text to reopen the discussion. Comments stay out of the file.

| [Built-in app](plugins) | What you can do |
| --- | --- |
| [Markdown](https://work-system.dalpha.so/docs/files/markdown/) | Edit formatted documents with checklists, tables and charts backed by SQL. |
| [Text Editor](plugins/text-editor) | Edit code and plain text with syntax highlighting, find and replace, optional line numbers and a minimap. |
| [PDF](https://work-system.dalpha.so/docs/files/media/) | Search text, navigate by thumbnail, zoom, rotate and switch between continuous, single-page and two-page views. |
| [Media](https://work-system.dalpha.so/docs/files/media/) | Inspect an image up close or play audio and video alongside the discussion. |

<details>
<summary>See the built-in editors and viewers</summary>

| Markdown | Text Editor |
| --- | --- |
| [![A Markdown checklist, schedule and visitor notes in the same document.](docs/assets/readme/markdown-checklist.png)](docs/assets/readme/markdown-checklist.png) | [![TypeScript with syntax highlighting, line numbers and the minimap.](docs/assets/readme/text-editor-typescript.png)](docs/assets/readme/text-editor-typescript.png) |
| **PDF** | **Media** |
| [![Page thumbnails, page number, zoom and search alongside the PDF.](docs/assets/readme/pdf-program.png)](docs/assets/readme/pdf-program.png) | [![An exported studio pass open for review in Media.](docs/assets/readme/media-pass.png)](docs/assets/readme/media-pass.png) |

</details>

### Custom Apps and plugins

[Add editors](https://work-system.dalpha.so/docs/plugins/manage/) for the file formats your team already uses. Open a document straight from your repository, discuss it with teammates and submit edits for review just like code.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word documents | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel workbooks |
| --- | --- |
| [![A Word document open for editing in Docs.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![A workbook with a formula bar and sheet tabs in Sheet.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint presentations** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · Vector artwork** |
| [![A PowerPoint presentation open in Slides.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![Vector artwork and its layers in Vector.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[Browse all plugins →](https://github.com/dalphakr/work-system-plugin)

#### Apps your team can build

[Build a plugin with your agent](https://work-system.dalpha.so/docs/plugins/build/), review it in a PR and share it across your workspace. A plugin can turn a [folder of files into one editable document](https://work-system.dalpha.so/docs/plugins/custom-files/). Teammates use a visual editor, agents can edit the underlying files, and Git tracks each change.

Plugins can also [give agents new tools](https://work-system.dalpha.so/docs/plugins/overview/) and display interactive results in replies. Explore the [CRM](apps/local/skills/work-system-plugin/examples/crm) and [task board](apps/local/skills/work-system-plugin/examples/board) examples.

### Search and tabs

[Search by issue number](https://work-system.dalpha.so/docs/navigation/search/) to find the issue and every reply that mentions it. Narrow results by author, project or date.

[Open the discussion beside a file](https://work-system.dalpha.so/docs/navigation/tabs/) and navigate each pane independently. Keep a conversation in a floating tab as you move between documents.

### Work System in practice

See how a marketing team checks a budget proposal with an agent, then reviews a document and three database rows in one pull request.

[Follow the Spring Sale walkthrough →](docs/spring-sale.md)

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
