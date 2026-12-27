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

Anna asks the marketing team where to spend the remaining budget. James suggests a transfer. Mina asks when it should take effect. Open either reply to follow that part of the discussion. The final reply records the decision and links to the work.

<img src="assets/readme/spring-sale-thread-en.webp" width="650" alt="The marketing thread shows replies about the amount and timing, with issue MKT-001 on the decision.">

## 2. Check the numbers privately

Anna opens James’s reply and selects **Write with AI**. The [local agent](https://work-system.dalpha.so/docs/agents/local/) can read the conversation and the brief in her project folder. Here’s a request you can try.

> Read `brief.md`. Show the current and proposed amounts for each channel if we move $1,000 from YouTube to Meta. Check both totals. Leave the file unchanged for now.

<img src="assets/readme/spring-sale-agent-en.webp" width="650" alt="The private reply shows the agent reading the thread and brief.md, then comparing four budgets.">

Expand the work log to check which file the agent read. **Context** shows the posts it received. The two amounts to check are **$13,000 for Meta** and **$2,500 for YouTube**. Google and TikTok stay at $8,000 and $6,500.

Anna can post just her conclusion as a regular reply. To share the calculation as well, she can choose **Make public** and **Thread and all replies**. That includes any side chats under the post. **Thread only** leaves out the agent’s answer.

<img src="assets/readme/share-work-log.webp" width="384" alt="Make public offers a separate choice to include commands, output and filenames.">

Review any commands, output and filenames before sharing the log. Clear **Include work logs** to keep those details private. [Publishing is permanent](https://work-system.dalpha.so/docs/threads/private/).

## 3. Put the brief and the ad sets on the same issue

The team agrees to make the change for the last five days. Anna selects **Create new issue** on the reply that records the decision. She now has two places to select `MKT-001`.

1. **Project Files.** Choose **Set as current issue** on the issue. Check the issue number beside the project, open `brief.md` and change just the Meta and YouTube amounts. Save the file.
2. **Structured Data.** Open **Original** at the top of the sidebar and select the same issue. This choice is independent of the Git branch in the project folder.

![The database branch selector lists MKT-001 below Original.](assets/readme/spring-sale-branch-en.webp)

The team needs to move **$200 a day** for five days. In `public.ad_sets`, change `youtube-prospecting` from `active` to `paused`. Leave its daily budget at $200. Keep `youtube-retargeting` active at $80.

Add these two rows. Each gets half of the $200.

| id | channel | name | status | daily_budget |
| --- | --- | --- | --- | ---: |
| `meta-reels-a` | Meta | Reels · Spring A | active | 100 |
| `meta-reels-b` | Meta | Reels · Spring B | active | 100 |

Open **Review changes**. You should see **one modified row and two new rows**. They’re still on your device. Check for unrelated edits. The PR will include every change to the selected table.

## 4. Ask for one review

In the issue’s reply box, choose **PR**. Select `brief.md` under **Changes** and `ad_sets` under **Data changes**. Ask the reviewer to check the daily totals and confirm that the team will keep running the retargeting ads. You can include the [chart below](#6-check-the-daily-total) in the description.

Turn off **Private**, choose **Ready for review** and send. Mina can now read the question and the decision directly above the two items she’s reviewing.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/spring-sale-decision-en-dark.png">
  <img width="100%" src="assets/readme/spring-sale-decision-en.png" alt="The PR under MKT-001 lists two changed lines in brief.md and three changes in ad_sets.">
</picture>

## 5. Check the proposal against the edits

Mina starts with **Summary**. The first section explains the change to the brief. The second explains how the daily budgets change.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/spring-sale-summary-en-dark.png">
  <img width="100%" src="assets/readme/spring-sale-summary-en.png" alt="The file summary cites lines 7–10. The database summary explains the $200 daily transfer.">
</picture>

Expand `brief.md` in the summary. The red and green lines show the old and new amounts. Only two lines changed. The total is still $30,000.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/spring-sale-lines-en-dark.png">
  <img width="100%" src="assets/readme/spring-sale-lines-en.png" alt="Meta rises from $12,000 to $13,000 and YouTube falls from $3,500 to $2,500.">
</picture>

In **Diff**, open `ad_sets` and choose **Show all columns**. The old budget is still there, but the status changed. This is where Mina can leave a comment on the row or ask about a single cell. Choose **Add to review** to save a comment, then send the review so Anna can see it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/spring-sale-rows-en-dark.png">
  <img width="100%" src="assets/readme/spring-sale-rows-en.png" alt="Mina confirms the team paused only Prospecting. Both new Meta rows are active at $100 a day.">
</picture>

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

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/spring-sale-query-en-dark.png">
  <img width="100%" src="assets/readme/spring-sale-query-en.png" alt="The MKT-001 query, its four results and the bar chart appear together in Markdown.">
</picture>

The issue number above the query tells you which data you’re reading. In the PR description, the query includes the submitted changes. In an ordinary thread, it reads the original data. Each reader needs access to the database. [How query blocks choose the data](https://work-system.dalpha.so/docs/data/queries/)

| Channel | Original per day | Proposed per day |
| --- | ---: | ---: |
| Google | $564 | $564 |
| Meta | $952 | $1,152 |
| TikTok | $520 | $520 |
| YouTube | $280 | $80 |
| **Total** | **$2,316** | **$2,316** |

The team has already spent $18,420. Five days at $2,316 add $11,580. **The campaign still comes to $30,000.**

## 7. Verify both changes after merging

Mina approves the version she checked. When a database requires review, another member of that database must approve the data in Work System. A GitHub approval alone covers only the files.

After the required approvals, Anna chooses **Squash and merge** in Work System. Check **Merged** on the PR and **Applied to Workspace** for the database. Open the table’s **History** to see who applied the changes and when. If the files merged on GitHub first, [check for pending data changes](https://work-system.dalpha.so/docs/data/changes/).

Anyone who asks later why the team paused the ad can follow the PR back to the decision in `MKT-001` and the proposal above it.

## Another way to work with the same budget

For a team that adjusts budgets every week, a [custom editor](https://work-system.dalpha.so/docs/plugins/build/) can show spending and return on ad spend next to each amount. In this separate example, the team’s Campaigns plugin opens `spring-sale.campaign` as one file. Git tracks the `campaign.json` and `brief.md` files inside the folder.

![The Campaigns editor highlights the revised amounts alongside spending and revenue.](assets/readme/spring-sale-campaign-en.webp)

[Explore the Campaigns example](https://work-system.dalpha.so/#/s/campaign) · [How custom files work](https://work-system.dalpha.so/docs/plugins/custom-files/)

[Back to Features](../README.md#features) · [Get started](../README.md#get-started)
