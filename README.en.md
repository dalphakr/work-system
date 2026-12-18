<h1 align="center">
  <img src="docs/assets/work-system.png" width="40" height="40" align="top" alt="">
  Work System
</h1>

<p align="center">
  <strong>Your AI session becomes a team thread.</strong><br>
  Work System is a self-hosted workspace for people and AI agents.<br>
  Turn a Codex or Claude Code conversation into an issue and review file and database changes in one PR.
</p>

<p align="center">
  <a href="https://work-system.dalpha.so/">Demo</a> ·
  <a href="#get-started">Get started</a> ·
  <a href="https://work-system.dalpha.so/docs/">Docs</a> ·
  <a href="README.md">한국어</a>
</p>

[![A conversation with Codex branches into an issue, a pull request, and a review. Open the product demo to follow the thread.](docs/assets/thread-en.png)](https://work-system.dalpha.so/)

<p align="center">
  <a href="#pull-requests-for-database-changes">Data PRs</a> ·
  <a href="#dashboards-in-markdown">Markdown and SQL</a> ·
  <a href="#the-chatgpt-plugin-format">Plugins</a> ·
  <a href="#custom-file-extensions">Custom files</a>
</p>

## The decision behind a change

> Why did we cut the YouTube budget during the spring sale?

The campaign earned 3.1 times its ad spend on YouTube and 4.6 times on Meta. A teammate planning the next sale can open one thread and see how those numbers shaped the campaign.

1. **Start in private.** In the project channel, a marketer picks **Write with AI** and asks Codex how to spend the remaining budget over the last five days. Codex reads the campaign files, checks performance by channel, and suggests moving $1,000 from YouTube to Meta.
2. **Bring the team in.** With **Make public**, the marketer chooses how much of the conversation to share and whether to include work logs. A teammate replies, “Keep the YouTube ads for returning visitors.” The team [turns the agreed plan into an issue](https://work-system.dalpha.so/docs/projects/issues/).
3. **Review files and data together.** The marketer and the agent update the campaign files, the brief, and the ad sets on the issue branch. In [one pull request](https://work-system.dalpha.so/docs/projects/reviews/), a reviewer compares the edits to the brief with the changed rows in `ad_sets`. The total still comes to $30,000 and the retargeting ads are still running.

When the next campaign starts, ask the agent in that thread to run the numbers again with this month’s results. The agent receives the channel summary and the earlier discussion. You can [check which messages and files it used](https://work-system.dalpha.so/docs/agents/context/).

## Get started

The desktop apps run on **Apple Silicon Macs with macOS 15 or later**. All downloads below track the latest stable release.

| Your setup | Download | First step |
| --- | --- | --- |
| Host on this Mac | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [Create a workspace](https://work-system.dalpha.so/docs/start/create/) in the all-in-one app |
| Connect to a team server | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [Join with an invite link](https://work-system.dalpha.so/docs/start/join/) |
| Host on Linux | [Docker build archive](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [Install the server](https://work-system.dalpha.so/docs/hosting/docker/), then enter the setup code in the Mac client |

If one Mac hosts the team, install the all-in-one app on that Mac and the client on the others. For a new workspace, connect one [workspace model](https://work-system.dalpha.so/docs/agents/models/) for channel summaries and pull request descriptions. You can use a subscription, an API key, or a local model.

You can [start a thread](https://work-system.dalpha.so/docs/start/first-thread/) before connecting GitHub. Once you’ve [connected Codex or Claude Code](https://work-system.dalpha.so/docs/agents/local/), choose **Write with AI** in that thread and ask, “What have we agreed on, and what’s still open?”

## Pull requests for database changes

**You can open and merge a [data-only pull request](https://work-system.dalpha.so/docs/data/changes/) without a GitHub account or a Git repository.** For the spring sale, that PR could pause one YouTube ad set and add two Meta ad sets. If you edited the brief on the same issue, you can include the file changes too.

Like the [Supabase Table Editor](https://supabase.com/docs/guides/database/tables), **Structured Data** lets you work directly with PostgreSQL tables. Edit cells, change the schema, or run SQL against [the built-in database or your own PostgreSQL server](https://work-system.dalpha.so/docs/data/databases/).

- **Edit and review.** Edits on an issue start on your device. Choose which tables to include in your PR. Teammates can compare old and new values, review schema changes, and comment on a single budget figure.
- **Resolve and revert.** If someone changed the same cell, choose which value to keep. After a merge, **History** can turn a reversible change into a new local edit for another round of review.
- **[Entities](https://work-system.dalpha.so/docs/data/entities/) and [metrics](https://work-system.dalpha.so/docs/data/metrics/).** Follow one ad set ID across tables to see its daily spend and related discussions. Define a metric like “daily budget for active ads” once and reuse it across reports.

## Dashboards in Markdown

As in [Evidence](https://github.com/evidence-dev/evidence), you can name a SQL query in Markdown and use its results in charts and tables. With the [sample ad sets](https://work-system.dalpha.so/docs/data/tables/) in place, put this block in `brief.md` or a thread to chart the daily budget by channel.

````markdown
```sql channel_budget
SELECT channel, sum(daily_budget) AS total
FROM public.ad_sets
WHERE status = 'active'
GROUP BY channel
ORDER BY channel
```

{% bar_chart data="channel_budget" x="channel" y="total" /%}
````

**The same query can preview the impact of a PR.** In a regular thread, it reads the original data. In the PR description, it includes the proposed changes. Each reader’s database permissions still apply.

| Daily budget | Regular thread | PR description |
| --- | ---: | ---: |
| Meta | $952 | $1,152 |
| YouTube | $280 | $80 |
| Google | $564 | $564 |
| TikTok | $520 | $520 |
| **Total** | **$2,316** | **$2,316** |

That shifts $200 a day for five days, or $1,000 in total. After the merge, running the query in the regular thread returns the new budget too.

Add a dropdown to the [query block](https://work-system.dalpha.so/docs/data/queries/) so readers can pick a channel, or reference `{{ channel_budget }}` in a second query to calculate the grand total.

## The ChatGPT plugin format

Work System uses the [ChatGPT plugin package format](https://developers.openai.com/plugins/build/plugins). Put the manifest in `plugin.json` at the package root. Add `mcp.json` for bundled MCP servers and `skills/` for agent instructions as needed. Widgets can use MCP Apps or the [supported `window.openai` APIs](apps/web/src/features/plugins/openai-compat.js) to call tools and display interactive results in a thread.

The [CRM example](apps/local/skills/work-system-plugin/examples/crm) opens a customer list from the sidebar, shows a customer card in a thread, and edits a profile when you open a `.company` file. [Distribute a plugin](https://work-system.dalpha.so/docs/plugins/manage/) to your team from a project folder or ZIP archive. You can restore an earlier version if needed.

### Custom file extensions

With a [custom extension](https://work-system.dalpha.so/docs/plugins/custom-files/), a folder becomes a single file in the app. The marketing team opens `spring-sale.campaign` to adjust budgets in a dashboard. An agent can edit the same `campaign.json` and `brief.md` files inside that folder. Git tracks both.

[![An example Campaigns plugin showing the budget and spend for each ad channel, with the two changed amounts highlighted.](docs/assets/campaign-en.png)](https://work-system.dalpha.so/docs/plugins/build/)

Campaigns is an example of a [plugin you can build with an agent](https://work-system.dalpha.so/docs/plugins/build/). This repository also includes [a `.company` profile](apps/local/skills/work-system-plugin/examples/crm/plugin.json) and [a SQLite-backed `.board` for task cards](apps/local/skills/work-system-plugin/examples/board).

## Conversations alongside your files

- Branch off any reply in a channel or DM. Choose which parts of a [private session to share](https://work-system.dalpha.so/docs/threads/private/), then mention a [cloud agent](https://work-system.dalpha.so/docs/agents/cloud/) in a public thread.
- [Link a GitHub repository to a folder on your Mac](https://work-system.dalpha.so/docs/projects/setup/). [Built-in apps](plugins) open Markdown, PDFs, images, audio, and video. In Markdown, type `[[` to [find and link another project file](https://work-system.dalpha.so/docs/files/markdown/).
- Select text in a document or code file and press `⌘⇧M` to [comment on that passage](https://work-system.dalpha.so/docs/files/comments/). Click the quote to jump back to the source. Keep a discussion open in a [split view or floating tab](https://work-system.dalpha.so/docs/navigation/tabs/) as you move between files.

## Development and contributions

See the [architecture guide](docs/architecture.md) for how the [desktop app](apps/desktop), [web client](apps/web), [local runtime](apps/local), and [server](apps/server) work together.

[Contributing](CONTRIBUTING.md) · [Issues](https://github.com/dalphakr/work-system/issues) · [Private security reports](SECURITY.md) · [macOS builds and releases](ops/release-mac.md) · [Releases](https://github.com/dalphakr/work-system/releases)
