# How a team reviews a budget change across Git and PostgreSQL

[Work System features](../README.md#features) · [한국어](spring-sale.ko.md)

Five days before the Spring Sale ends, James suggests moving **$1,000 from YouTube to Meta**. Anna needs to update the campaign brief. Mina needs to check that the ads the team plans to run still fit the budget.

The brief lists **totals for the campaign**, while the database lists **daily budgets for each ad set**. Here’s how the team checks both in one pull request (PR).

<details>
<summary>Try this with sample files and data</summary>

Use a [practice project with a local folder](https://work-system.dalpha.so/docs/projects/setup/). Start with the following `brief.md` on the default branch.

```markdown
# Spring Sale ad budget

Campaign total: $30,000

| Channel | Budget (USD) |
| --- | ---: |
| Meta | 12,000 |
| Google | 8,000 |
| TikTok | 6,500 |
| YouTube | 3,500 |
| Total | 30,000 |
```

Create the [eight sample rows in `public.ad_sets`](https://work-system.dalpha.so/docs/data/tables/) in a practice database. Apply those rows in a separate setup issue first. That way the review will show only the three rows you change below. Your issue number may differ from `MKT-001`.

If you’d like to try just the file review, follow [Your first pull request](https://work-system.dalpha.so/docs/start/first-change/).

</details>

## 1. Start with the proposal

Anna asks where the team should spend the remaining budget. Open James’s reply about moving $1,000. Mina has a condition for that proposal. She wants to keep the ads for previous visitors running. Her separate question about timing stays in the original thread on the left.

![The left pane shows the team’s questions about budget and timing. The right pane follows just the budget proposal and the reply to it.](assets/readme/thread-replies-en.png)

## 2. Check the numbers privately

Anna opens James’s reply and selects **Write with AI**. The [local agent](https://work-system.dalpha.so/docs/agents/local/) can read the conversation and the brief in her project folder. Here’s a request you can try.

> Read `brief.md`. Show the current and proposed amounts for each channel if we move $1,000 from YouTube to Meta. Check both totals. Leave the file unchanged for now.

![A teammate proposes a budget change on the left. On the right, a private agent session reads the brief and compares the two budgets.](assets/readme/private-agent-en.png)

Expand the work log to check which file the agent read. **Context** shows the posts it received. The two amounts to check are **$13,000 for Meta** and **$2,500 for YouTube**. Google and TikTok stay at $8,000 and $6,500.

Anna can post just her conclusion as a regular reply. To share the calculation as well, she can choose **Make public** and **Thread and all replies**. That includes any side chats under the post. **Thread only** leaves out the agent’s answer.

![The sharing dialog over the original discussion and private agent session. Anna can include replies and choose whether to share the work log.](assets/readme/sharing-options-en.png)

Review any commands, output and filenames before sharing the log. Clear **Include work logs** to keep those details private. [Publishing is permanent](https://work-system.dalpha.so/docs/threads/private/).

## 3. Put the brief and the ad sets on the same issue

The team agrees to make the change for the last five days. Anna selects **Create new issue** on the reply that records the decision. She now has two places to select `MKT-001`.

1. **Project Files.** Choose **Set as current issue** on the issue. Check the issue number under the project name. Open `brief.md`, change Meta to `13,000` and YouTube to `2,500`, then save.
2. **Structured Data.** Open **Original** at the top of the sidebar and select the same issue. This choice is independent of the Git branch in the project folder.

The team needs to move **$200 a day** for five days. In `public.ad_sets`, change `youtube-prospecting` from `active` to `paused`. Leave its daily budget at $200. Keep `youtube-retargeting` active at $80.

Add these two rows. Each gets half of the $200.

| id | channel | name | status | daily_budget |
| --- | --- | --- | --- | ---: |
| `meta-reels-a` | Meta | Reels · Spring A | active | 100 |
| `meta-reels-b` | Meta | Reels · Spring B | active | 100 |

Open **Review changes**. You should see **one modified row and two new rows**. They’re still on your device. Check for unrelated edits. The PR will include every change to the selected table.

![The issue has three local changes. Two green rows are new and one amber cell marks the changed status.](assets/readme/local-changes.png)

## 4. Ask for one review

In the issue’s reply box, choose **PR**. Select `brief.md` under **Changes** and `ad_sets` under **Data changes**. Ask the reviewer to check the daily totals and confirm that the team will keep running the retargeting ads. You can include the [chart below](#6-check-the-daily-total) in the description.

Turn off **Private**, choose **Ready for review** and send. Open Anna’s PR reply under `MKT-001` in split view. The issue stays on the left. On the right, check that **Files changed** lists `brief.md` and **Data changes** lists `ad_sets`.

![Anna’s issue and PR reply on the left. The PR on the right lists the brief and ad sets together.](assets/readme/review-request-en.png)

## 5. Check the proposal against the edits

With a [workspace model](https://work-system.dalpha.so/docs/agents/models/) connected, Mina opens **Summary**. The first group explains the two edits to the campaign budget. Under **Workspace**, she can see how the daily spending plan changes.

![Summary points to lines 7 through 10 of the brief and explains the $200 daily transfer in the database.](assets/readme/change-groups-en.png)

Expand `brief.md` in the summary. The red and green lines show the old and new amounts. Only two lines changed. The total is still $30,000.

![The expanded file shows the old and new amounts. The next section explains how the database edits account for the difference.](assets/readme/pr-summary-lines-en.png)

In **Diff**, open `ad_sets`. The change from `active` to `paused` belongs to `youtube-prospecting`. Use **Comment on row** to ask about the whole ad set, or comment on a single cell. Select **Add to review** and send the review so Anna can see the comment.

![A reviewer’s comment appears directly below the changed status, followed by the two new records.](assets/readme/row-comments-en.png)

To check the ads that stayed active, open `ad_sets` in **Structured Data**. The menu at the top left lets you switch between **Original** and `MKT-001` under **Open pull requests**. In the proposed version, look for the two new rows at $100 each and the unchanged $80 for `youtube-retargeting`.

![The branch selector lists MKT-001 under Open pull requests, beside the eight original rows.](assets/readme/select-issue-en.png)

## 6. Check the daily total

Adding every row would count the $200 from the paused ad a second time. Filter on `status = 'active'`. Paste this block into the PR description to show the proposed totals as a chart.

````markdown
```sql channel_budget
SELECT channel, sum(daily_budget) AS daily_total
FROM public.ad_sets
WHERE status = 'active'
GROUP BY channel
ORDER BY channel
```

{% bar_chart data="channel_budget" x="channel" y="daily_total" title="Daily budget by channel (USD)" /%}
````

![An expanded query shows the SQL, the four channel totals and the resulting bar chart.](assets/readme/query-block-en.png)

Select `channel_budget` above the chart to inspect the SQL and the four totals. Check the issue number. The PR includes the submitted changes. To compare them with the original amounts, put the same block in a regular thread and open the two side by side. Each reader needs access to the database. [Which data does each query use?](https://work-system.dalpha.so/docs/data/queries/)

![The same SQL in a thread and a PR. Meta rises from $952 to $1,152 a day while YouTube falls from $280 to $80.](assets/readme/compare-budgets-en.png)

| Channel | Original per day | Proposed per day |
| --- | ---: | ---: |
| Google | $564 | $564 |
| Meta | $952 | $1,152 |
| TikTok | $520 | $520 |
| YouTube | $280 | $80 |
| **Total** | **$2,316** | **$2,316** |

The team has already spent $18,420. Five days at $2,316 add $11,580. **The campaign still comes to $30,000.**

To keep the calculation with the number it checks, select the total in `brief.md` and add a comment. Open that comment beside the file and ask the agent to check the arithmetic. The question and the private answer stay linked to the highlighted passage.

![A highlighted total in brief.md beside a teammate’s question and an agent’s calculation using the daily budgets.](assets/readme/file-discussion-en.png)

## 7. Verify both changes after merging

Mina approves the version she checked. When a database requires review, another member of that database must approve the data in Work System. A GitHub approval alone covers only the files.

After the required approvals, Anna chooses **Squash and merge** in Work System. Check **Merged** on the PR and **Applied to Workspace** for the database. Open the table’s **History** to see who applied the changes and when. If the files merged on GitHub first, [check for pending data changes](https://work-system.dalpha.so/docs/data/changes/).

Anyone who asks later why the team paused the ad can follow the PR back to the decision in `MKT-001` and the proposal above it.

## Another way to work with the same budget

For a team that adjusts budgets every week, a [custom editor](https://work-system.dalpha.so/docs/plugins/build/) can show spending and return on ad spend next to each amount. In this separate example, the team’s Campaigns plugin opens `spring-sale.campaign` as one file. Git tracks the `campaign.json` and `brief.md` files inside the folder.

![The Campaigns editor highlights the revised amounts alongside spending and revenue.](assets/readme/spring-sale-campaign-en.webp)

[Explore the Campaigns example](https://work-system.dalpha.so/#/s/campaign) · [How custom files work](https://work-system.dalpha.so/docs/plugins/custom-files/)

[Back to Features](../README.md#features) · [Get started](../README.md#get-started)
