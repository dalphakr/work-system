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

Working with AI on a team often means explaining the same task twice. First you bring the agent up to speed on what the team decided. Then you walk your teammates through the work you did with the agent. It’s easy to leave out an exception someone raised or the reason you ruled out another approach.

**In Work System, the thread is also the agent session.** Start from a teammate’s reply and the agent can use the conversation that led to it. Explore alternatives privately, then publish the parts your team needs in the original thread.

Your team’s decisions show up in documents, code and data. That’s why you can turn the reply that settles a question into an issue and review the file and database changes right beneath it. From a changed line or a new value in a table, you can follow the thread back to the reason for the edit.

[Explore an example thread →](https://work-system.dalpha.so/#/t/one-thread) · [Get started →](#get-started)

## Features

[Threads](#threads-and-channels) · [AI agents](#ai-models-and-agents) · [Transcription](#meeting-transcripts) · [Projects](#projects-and-git) · [Files](#project-files) · [Data](#structured-data) · [Plugins](#custom-apps-and-plugins) · [Search](#search-and-tabs)

### Threads and channels

**Channel posts, document comments, issues and pull requests are all threads.** Each reply is also a thread, so your team can discuss several proposals separately under one question. No matter how deep the replies go, you can still see the original question and the conversation that led to each reply.

![Two proposals in the workshop plan. Replies to the indoor option compare a lab that seats 36 with a print room that seats 48.](docs/assets/readme/file-threads-en.png)

*Move the class indoors or wait a day for the rain to clear? Both proposals are on the left. On the right, replies to the first proposal compare rooms for 46 people.*

Each [project file](https://work-system.dalpha.so/docs/files/comments/) has its own channel for comments. Teammates can discuss different passages at the same time, each in its own thread. Databases, schemas and tables have comment channels too.

### AI Models and Agents

#### Local agents in team threads

Choose **Write with AI** on a reply to start [Codex or Claude Code](https://work-system.dalpha.so/docs/agents/local/) on your Mac. The agent gets the channel summary, recent updates and the conversation around that reply. It can read and edit files in your project folder.

Open the [work log](https://work-system.dalpha.so/docs/agents/context/) to see the context, commands and files behind the answer. Here, the agent picks up the proposed amount from the discussion and checks it against the original brief.

![A teammate proposes a budget change on the left. On the right, the agent reads the brief and compares the two budgets in a private reply.](docs/assets/readme/private-agent-en.png)

#### Side chats

[Open a side chat](https://work-system.dalpha.so/docs/agents/run/) from an earlier question while the first task continues. The chats share a working folder, so a file edited in one is visible in the other.

![Two private conversations compare the cost of offering eight free passes and six free passes.](docs/assets/readme/agent-alternatives-en.png)

*“What if we invite only six?” is enough. The side chat already has the ticket price, printing cost and target from the original discussion.*

#### Sharing results

Local agent conversations start out private. [Publish one post or include all replies](https://work-system.dalpha.so/docs/threads/private/). The work log is a separate choice, so you can share a calculation with your team while keeping commands, output and filenames private.

<p align="center">
  <img src="docs/assets/readme/agent-sharing-en.png" width="556" alt="The sharing dialog includes the conversation and all four replies, with Include work logs turned off.">
</p>

#### Cloud agents

Once someone connects [@Dot](https://work-system.dalpha.so/docs/agents/cloud/), anyone in a public channel can mention it in a thread. Teammates can ask follow-up questions without setting up an agent of their own.

![Two teammates share booking counts on the left. On the right, Dot finds two classes with enough seats and a teammate chooses a time.](docs/assets/readme/team-agent-en.png)

*Two people post booking counts. Dot works out which classes can take the group, and a teammate picks a time in the same thread.*

### Meeting transcripts

**Reply to the exact sentence someone said in a meeting.** Record a conversation in the room, capture an online meeting on your Mac or bring in an existing recording. When recording stops, a thread appears in the channel. Choose a model to organize the conversation. Each topic gets a reply of its own. Open it to see what each speaker said.

![The meeting has three topics. On the right, a teammate replies to a request for eight seats with an update that the teacher is coming too.](docs/assets/readme/meeting-thread-en.png)

*The meeting on the left covered three topics. On the right, a teammate replies to the request for eight seats. The teacher can come too, so they’ll need nine.*

If the conversation returns to an earlier topic, those remarks appear together. **Original transcript** keeps the conversation in recording order. Search for a phrase and choose **Go to post** to open the remark and read the follow-up.

<p align="center">
  <img src="docs/assets/readme/transcript-search-en.png" width="734" alt="Searching for 12:30 finds the reservation request at 00:31 with the speaker’s name and a link to the post.">
</p>

Speech recognition runs on the recording device. The audio stays there. The model you choose receives the text to organize it by topic. [How transcription works](docs/transcription-engine.md)

### Projects and Git

[Turn a post or reply into an issue](https://work-system.dalpha.so/docs/projects/issues/) to give it a number, an assignee and a status. Split the work into smaller issues by posting them as replies.

A project connects a [GitHub repository to a working folder](https://work-system.dalpha.so/docs/projects/setup/). You and your agent work on the current issue’s branch. When switching issues, take uncommitted edits with you or leave them on the branch until you return.

#### Pull requests in the discussion

**[Open a pull request (PR)](https://work-system.dalpha.so/docs/projects/changes/) as a reply to the issue.** Keep the team’s decision on one side and compare it with the edited lines and database rows on the other. Feedback on a line or cell becomes part of the review thread.

![The issue and its PR reply on the left. The Diff tab on the right shows two edits in brief.md and three database rows.](docs/assets/readme/issue-and-diff-en.png)

#### PR Summary

The [workspace model](https://work-system.dalpha.so/docs/agents/models/) groups file edits by purpose and summarizes changes to each database you can access. [Expand a file in the summary](https://work-system.dalpha.so/docs/projects/reviews/) to check the actual lines behind the explanation.

![The expanded file shows a $1,000 transfer. The next section explains the related $200 daily change in the database.](docs/assets/readme/pr-summary-lines-en.png)

### Project Files

**Open and save the [files you already work on](https://work-system.dalpha.so/docs/files/browse/).** Your usual editor and Work System read the same working folder. You can review local edits from either editor or your agent with `git diff`.

#### Markdown block editor

Edit [Markdown files](https://work-system.dalpha.so/docs/files/markdown/) in a **Notion-style block editor**. Type `/` to insert a heading, checklist or table. Drag the six-dot handle to move a block. Save the document as plain `.md` and keep working in any text editor.

![The block handle and slash menu below a formatted workshop schedule and checklist in Workshop plan.md.](docs/assets/readme/markdown-blocks-en.png)

#### Code and text

[Text Editor](plugins/text-editor) highlights syntax by file type and includes find and replace, optional line numbers and a minimap. Discuss a line of code beside the implementation. Comments stay out of the source file.

![The booking function and the discussion about which button to show when a class fills up.](docs/assets/readme/code-review-en.png)

#### PDF and media

[PDF](https://work-system.dalpha.so/docs/files/media/) supports text search, thumbnails, zoom, rotation and continuous, single-page and two-page views. Open an image in [Media](https://work-system.dalpha.so/docs/files/media/) for a closer look, or play audio and video alongside your documents.

![An event program in PDF and the matching guest pass in Media, open side by side.](docs/assets/readme/studio-viewing.png)

### Structured Data

Use the built-in PostgreSQL database or [connect your own](https://work-system.dalpha.so/docs/data/databases/). Start a conversation on a single row. [Entities](https://work-system.dalpha.so/docs/data/entities/) bring records from several tables together, so you can see a customer’s orders and the discussions about them in one place.

#### Database pull requests

**Work on data by issue, just as you do with files.** [Edit cells or run SQL](https://work-system.dalpha.so/docs/data/tables/) on an issue branch. Query the proposed values while the original data stays intact.

![The active issue in the sidebar and its proposed changes. Green marks new rows and amber marks a changed status.](docs/assets/readme/branch-table-en.png)

You can [submit a data-only PR](https://work-system.dalpha.so/docs/data/changes/) without a GitHub repository. Reviewers can compare individual values, comment on a cell and check schema changes before approving the proposal.

![A reviewer’s comment below a change from active to paused, followed by two new rows.](docs/assets/readme/row-comments-en.png)

#### SQL charts in Markdown

[Embed a query](https://work-system.dalpha.so/docs/data/queries/) in a document, thread or PR to display a table or chart. **The same SQL reads the original data in a regular thread and includes the proposed changes in a PR description.** Reviewers can see the impact before they approve the change.

![The daily budgets in the original table on the left and the proposed budgets in the PR on the right.](docs/assets/readme/compare-budgets-en.png)

*Compare the original on the left with the proposal on the right. Meta gains $200 a day and YouTube loses $200. The daily total stays at $2,316.*

Each reader runs the query with their own permissions. Save a calculation as a [metric](https://work-system.dalpha.so/docs/data/metrics/) to use the same definition across reports.

### Custom Apps and plugins

[Find an editor by file extension](https://work-system.dalpha.so/docs/plugins/manage/). Track changes in a Word document, adjust an Excel formula or edit shapes in a slide deck or vector drawing, all in project tabs. Select a screenshot to see the full editor.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word documents | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel workbooks |
| --- | --- |
| [![Editing a passage in a Word handbook with formatting and review tools in Docs.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Sheet shows selected remaining balances and the formula that subtracts spending from the budget.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint presentations** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · Vector artwork** |
| [![Slides shows a selected shape on the first slide and its size, position and fill controls.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![Vector shows an editable badge number and its text controls in an Illustrator file.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[Browse all plugins →](https://github.com/dalphakr/work-system-plugin) · [Install or update a plugin →](https://work-system.dalpha.so/docs/plugins/manage/)

#### Build a custom editor with an agent

[Build a plugin](https://work-system.dalpha.so/docs/plugins/build/) that treats a folder as a [single file](https://work-system.dalpha.so/docs/plugins/custom-files/). In the Campaigns example, teammates adjust budgets visually while an agent edits `campaign.json` and `brief.md` inside the folder. Git tracks both files separately.

![The Campaigns example displays the contents of a campaign folder as an editable budget with spending and revenue by channel.](docs/assets/readme/spring-sale-campaign-en.webp)

[Explore Campaigns](https://work-system.dalpha.so/#/s/campaign) · [Contribute a plugin](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)

### Search and tabs

**[Search file comments, issues and DMs together](https://work-system.dalpha.so/docs/navigation/search/)** using a word you remember. Open the discussion beside the results, then keep the issue in a [floating tab](https://work-system.dalpha.so/docs/navigation/tabs/) as you move between files.

![One search for retargeting finds a document comment, an issue and a direct message. The team discussion is open on the right.](docs/assets/readme/search-and-tabs-en.png)

[Share a channel post in a DM](https://work-system.dalpha.so/docs/threads/messages/) to discuss it privately. Replies stay in the DM. The original post opens only for people who already have access. Its **Shares** tab links back to the conversations you can read.

![A link in a DM opens the original channel thread and its issue in split view.](docs/assets/readme/shared-thread-en.png)

### Try it with sample data

[Follow a budget change from discussion to pull request →](docs/spring-sale.md)

Check a proposal with an agent, review the file and data changes in one PR and verify the total with SQL. The guide includes a sample brief and PostgreSQL data.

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
