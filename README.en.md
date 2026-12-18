<h1 align="center">
  <img src="docs/assets/work-system.png" width="40" height="40" align="center" alt="">
  Work System
</h1>

<p align="center">
  <strong>A private Codex or Claude Code session becomes a thread your team can pick up.</strong><br>
  Work System is a self-hosted workspace where people and AI agents discuss decisions<br>
  and review changes to files and database rows in the same thread.
</p>

<p align="center">
  <a href="https://work-system.dalpha.so/">Product demo</a> ·
  <a href="#get-started">Download and install</a> ·
  <a href="https://work-system.dalpha.so/docs/">User guide</a> ·
  <a href="README.md">한국어</a>
</p>

[![A conversation with Codex branches into an issue, a pull request, and a review. Open the product demo to follow the thread.](docs/assets/thread-en.png)](https://work-system.dalpha.so/)

## The decision behind a change

> Why did we cut the YouTube budget during the spring sale?

The campaign earned 3.1 times its ad spend on YouTube and 4.6 times on Meta. A teammate planning the next sale can open one thread and see how those numbers shaped the campaign.

1. **Start in private.** In the project channel, a marketer picks **Write with AI** and asks Codex how to spend the remaining budget over the last five days. Codex reads the campaign files, checks performance by channel, and suggests moving $1,000 from YouTube to Meta.
2. **Bring the team in.** With **Make public**, the marketer chooses how much of the conversation to share and whether to include work logs. A teammate replies, “Keep the YouTube ads for returning visitors.” The team [turns the agreed plan into an issue](https://work-system.dalpha.so/docs/projects/issues/).
3. **Review files and data together.** The marketer and the agent update the campaign files, the brief, and the ad sets on the issue branch. In [one pull request](https://work-system.dalpha.so/docs/projects/reviews/), a reviewer compares the edits to the brief with the changed rows in `ad_sets`. The total still comes to $30,000 and the retargeting ads are still running.

When the next campaign starts, ask the agent in that thread to “Run the numbers again with this month’s results.” The agent receives the channel summary and the earlier discussion. You can [check which messages and files it used](https://work-system.dalpha.so/docs/agents/context/).

## Get started

The desktop apps run on **Apple Silicon Macs with macOS 15 or later**. All downloads below track the latest stable release.

| Your setup | Download | First step |
| --- | --- | --- |
| Host on this Mac | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [Create a workspace](https://work-system.dalpha.so/docs/start/create/) in the all-in-one app |
| Connect to a team server | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [Join with an invite link](https://work-system.dalpha.so/docs/start/join/) |
| Host on Linux | [Docker build archive](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [Install the server](https://work-system.dalpha.so/docs/hosting/docker/), then enter the setup code in the Mac client |

If one Mac hosts the team, install the all-in-one app on that Mac and the client on the others. For a new workspace, connect one [workspace model](https://work-system.dalpha.so/docs/agents/models/) for channel summaries and pull request descriptions. You can use a subscription, an API key, or a local model.

You can [start a thread](https://work-system.dalpha.so/docs/start/first-thread/) before connecting GitHub. Once you’ve [connected Codex or Claude Code](https://work-system.dalpha.so/docs/agents/local/), choose **Write with AI** in that thread and ask, “What have we agreed on, and what’s still open?”

## A workspace your team runs

- **Conversations and agents**<br>
  Branch off any reply to explore a new topic in a channel, DM, or file comment. You decide which parts of a [local session to share](https://work-system.dalpha.so/docs/threads/private/). In a public thread, mention a [cloud agent](https://work-system.dalpha.so/docs/agents/cloud/) your team has connected.
- **Project files**<br>
  [Link a GitHub repository to a folder on your Mac](https://work-system.dalpha.so/docs/projects/setup/). Edit Markdown, read PDFs, view images, play audio and video, and [comment on files](https://work-system.dalpha.so/docs/files/comments/).
- **Data and SQL**<br>
  Discuss individual rows in the built-in PostgreSQL database or [a database your team connects](https://work-system.dalpha.so/docs/data/databases/). Embed [SQL queries](https://work-system.dalpha.so/docs/data/queries/) in documents and threads to share the results as tables or charts.

### Build a plugin for your team

A marketing team can open a Git folder containing `campaign.json` and `brief.md` as a single file called `spring-sale.campaign`. Marketers adjust budgets in a dashboard while agents read and edit the same files on disk.

[![An example Campaigns plugin showing the budget and spend for each ad channel, with the two changed amounts highlighted.](docs/assets/campaign-en.png)](https://work-system.dalpha.so/docs/plugins/custom-files/)

Campaigns is an example of a [plugin you can build with an agent](https://work-system.dalpha.so/docs/plugins/build/). Work System ships with [Markdown, PDF, and Media](plugins).

## Development and contributions

See the [architecture guide](docs/architecture.md) for how the [desktop app](apps/desktop), [web client](apps/web), [local runtime](apps/local), and [server](apps/server) work together.

[Contributing](CONTRIBUTING.md) · [Issues](https://github.com/dalphakr/work-system/issues) · [Private security reports](SECURITY.md) · [macOS builds and releases](ops/release-mac.md) · [Releases](https://github.com/dalphakr/work-system/releases)
