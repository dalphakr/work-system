import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

type Shot = [name: string, focus: () => Promise<void>];

// Captures each focused place at the review widths, light and dark. The
// widths are tab widths beside the open sidebar, and a 480 tab is checked in
// a 784 window, as QA opens it (PM). The page loads once per width and theme,
// as a window opened at it would.
async function shoot(
  page: Page,
  outputPath: (name: string) => string,
  shots: Shot[],
) {
  for (const dark of [false, true]) {
    for (const [windowWidth, tab] of [
      [1424, 1124],
      [1014, 710],
      [784, 480],
    ]) {
      await page.setViewportSize({ width: windowWidth, height: 900 });
      await page.reload();
      await previewDarkTokens(page, dark);
      for (const [name, focus] of shots) {
        // A reloaded thread scrolls to its end once its cards load, so the
        // first post is focused again after that settles.
        await focus();
        await page.waitForTimeout(600);
        await focus();
        await page.waitForTimeout(200);
        await page.screenshot({
          path: outputPath(
            name + "-" + tab + "-" + (dark ? "dark" : "light") + ".png",
          ),
          animations: "disabled",
        });
      }
    }
  }
  await previewDarkTokens(page, false);
  await page.setViewportSize({ width: 1424, height: 900 });
}

// Shows a whole post with its card. The end of a thread can't scroll to the
// top, so the post's bottom edge is aligned instead.
async function showPost(locator: Locator) {
  await locator
    .locator("xpath=ancestor::article[1]")
    .evaluate((element) => element.scrollIntoView({ block: "end" }));
}

// P-134 / 04 9-17: the approval card a cloud Agent's reply carries, in each
// state, and an Issue an Agent created keeps its Issue card (#2063).
test("cloud agent approval card states and an Agent's Issue card", async ({
  browser,
}, info) => {
  test.setTimeout(900_000);
  await withMixedFixture(
    async ({
      origin,
      a,
      b,
      reader,
      branch,
      channelId,
      projectId,
      db,
      invoke,
      author,
    }) => {
      const issued = await invoke(a, "cloudAgent.create", {
        service: "chatgpt_dot",
        alias: "Dot",
      });
      const exchanged = await fetch(
        origin + "/api/commands/cloudAgent.connect",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: issued.connection.code }),
        },
      );
      expect(exchanged.status).toBe(200);
      const { credential, agent, workspace } = await exchanged.json();
      const asAgent = async (name: string, input: unknown) => {
        const response = await fetch(origin + "/api/commands/" + name, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + credential,
          },
          body: JSON.stringify(input),
        });
        const body = await response.json();
        expect(response.status, name + " " + JSON.stringify(body)).toBe(200);
        return body;
      };

      await asAgent("projects.issue.create", {
        channelId,
        title: "Track the launch checklist from Dot",
        body: "Dot opened this to track the launch checklist.",
      });

      const states = [
        { label: "pending", status: "pending" },
        { label: "waiting", status: "pending", otherProject: true },
        { label: "allowed", status: "allowed", responded: true },
        {
          label: "failed",
          status: "allowed",
          responded: true,
          failure:
            'GitHub refused the merge: required status check "ci" is failing.',
        },
        { label: "denied", status: "denied", responded: true },
        { label: "canceled", status: "canceled" },
        // A data-only pull request has no branches (#2087).
        { label: "data-pending", status: "pending", data: true },
        {
          label: "data-allowed",
          status: "allowed",
          responded: true,
          data: true,
        },
      ];
      for (const [index] of states.entries())
        await invoke(a, "thread.create", {
          channelId,
          parentThreadId: branch,
          body: "[@Dot](agent://" + agent.id + ") merge request " + (index + 1),
        });
      const { mentions } = await asAgent("cloudAgent.listMentions", {});
      expect(mentions).toHaveLength(states.length);
      const ordered = [...mentions].sort((x, y) =>
        x.createdAt.localeCompare(y.createdAt),
      );
      const titles: Record<string, string> = {};
      for (const [index, state] of states.entries()) {
        const mention = ordered[index];
        const reply = await asAgent("thread.replyToAgentMention", {
          requestId: mention.requestId,
          parentThreadId: branch,
          body: "Card " + state.label + ": the checks pass, so this can merge.",
        });
        const identifier = "FLOW-" + (101 + index);
        const title =
          index === 0
            ? "Ship the onboarding checklist with the reworded empty states and the long localized labels"
            : "Ship the onboarding checklist";
        titles[state.label] = "Merge " + identifier + "?";
        const branches = state.data
          ? { data: true }
          : {
              head:
                index === 0
                  ? "feature/onboarding-checklist-reworded-empty-states-and-labels"
                  : "flow-001",
              base: "main",
            };
        const input = {
          pullId: randomUUID(),
          issueId: branch,
          channelId,
          projectId: state.otherProject ? randomUUID() : projectId,
          projectName: "Flow",
          identifier,
          title,
          ...branches,
          headSha: "0".repeat(40),
          dataVersion: state.data ? 1 : 0,
          requesters: [],
        };
        await db.$client`insert into work_system_internal.cloud_agent_requests
          (id, workspace_id, cloud_agent_id, mention_request_id, thread_id, requested_by, kind, input, reason, status, responded_by, responded_at, failure)
          values (${randomUUID()}, ${workspace.id}, ${agent.id}, ${mention.requestId}, ${reply.id}, ${a.id}, 'pull.merge',
            ${JSON.stringify(input)}::jsonb, ${index === 0 ? "The review is approved and the checks pass, so it is ready to merge before the release cut tonight." : "Approved and checks pass."},
            ${state.status}, ${state.responded ? b.id : null}, ${state.responded ? new Date().toISOString() : null}, ${state.failure ?? null})`;
      }

      // Deleting, archiving and a role change (P-134), asked through the
      // Agent's own command so each card holds what the server planned.
      // The long variant stretches the names the card shows.
      const longName =
        "Quarterly onboarding and localization review for the launch website";
      const longPost = await invoke(a, "thread.create", {
        channelId,
        body:
          "Before the release cut we agreed to keep the old onboarding checklist for one more week, " +
          "move the reworded empty states behind the localized labels, and ask the support team to read " +
          "the help center drafts again. This post still has the old dates and the wrong owner for the " +
          "migration, so it should go before anyone copies it into the launch plan.",
      });
      const shortPost = await invoke(a, "thread.create", {
        channelId,
        body: "Draft notes for the launch checklist.",
      });
      const manage = [
        {
          name: "delete",
          action: (long: boolean) => ({
            kind: "thread.delete",
            threadId: long ? longPost.id : shortPost.id,
          }),
          long: {},
        },
        {
          name: "archive-channel",
          action: () => ({ kind: "channel.archive", channelId }),
          long: {
            channelName:
              "quarterly-onboarding-localization-review-launch-website",
          },
        },
        {
          name: "archive-project",
          action: () => ({ kind: "project.archive", projectId }),
          long: { projectName: longName },
        },
        {
          name: "role",
          action: () => ({
            kind: "member.setRole",
            memberId: b.id,
            role: "member",
          }),
          long: { memberName: "Alexandria Montgomery-Fitzgerald Whitfield" },
        },
      ];
      const manageStates = [
        { label: "pending-long", status: "pending", long: true },
        { label: "pending", status: "pending" },
        { label: "allowed", status: "allowed", responded: true },
        { label: "denied", status: "denied", responded: true },
        {
          label: "failed",
          status: "allowed",
          responded: true,
          failure: "The target changed after the request.",
        },
        { label: "canceled", status: "canceled" },
      ];
      // Each kind asks in its own discussion so its replies fit on one page.
      const manageBodies: string[] = [];
      const manageRoots: string[] = [];
      for (const kind of manage) {
        const root = await invoke(a, "thread.create", {
          channelId,
          body: "Release review: " + kind.name,
        });
        manageRoots.push(root.id);
        for (const state of manageStates) {
          const label = kind.name + "-" + state.label;
          await invoke(a, "thread.create", {
            channelId,
            parentThreadId: root.id,
            body: "[@Dot](agent://" + agent.id + ") " + label,
          });
          const waiting = (await asAgent("cloudAgent.listMentions", {}))
            .mentions;
          expect(waiting, label).toHaveLength(1);
          const body = "Card " + label + ": this needs a member's answer.";
          const asked = await asAgent("cloudAgent.requestAction", {
            id: randomUUID(),
            requestId: waiting[0].requestId,
            parentThreadId: root.id,
            body,
            reason: state.long
              ? "The post repeats the old dates and the wrong migration owner, and the team agreed in the release review to remove anything that could be copied into the launch plan."
              : "Asked in the release review.",
            action: kind.action(Boolean(state.long)),
          });
          expect(asked.status, label).toBe("pending");
          manageBodies.push(body);
          if (state.long)
            await db.$client`update work_system_internal.cloud_agent_requests
              set input = input || ${JSON.stringify(kind.long)}::jsonb where id = ${asked.id}`;
          if (state.status !== "pending")
            await db.$client`update work_system_internal.cloud_agent_requests
              set status = ${state.status}, responded_by = ${state.responded ? a.id : null},
                responded_at = ${state.responded ? new Date().toISOString() : null},
                failure = ${state.failure ? "Couldn't finish this request. " + state.failure : null}
              where id = ${asked.id}`;
        }
      }

      const outputPath = (name: string) => info.outputPath(name);
      const context = await browser.newContext();
      try {
        const B = await openSession(
          context,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await B.goto(origin + "/#/thread/" + branch);
        for (const state of states) {
          const heading = B.getByText(titles[state.label], { exact: true });
          await expect(heading, state.label).toBeVisible({ timeout: 30_000 });
        }
        const card = (label: string) =>
          B.getByText(titles[label], { exact: true });
        // The nearest box around a card's title that holds its buttons.
        const answers = (label: string) =>
          card(label).locator(
            "xpath=ancestor::*[.//button[normalize-space()='Deny']][1]",
          );
        // B answers the pending merges (P-134).
        for (const label of ["pending", "data-pending"])
          await expect(
            answers(label).getByRole("button", { name: "Allow" }),
          ).toHaveCount(1);
        await expect(
          B.getByText(
            "Waiting for a member who can merge pull requests in Flow.",
          ),
        ).toBeVisible();
        await expect(
          B.getByText(/required status check "ci" is failing/),
        ).toBeVisible();
        await shoot(
          B,
          outputPath,
          states.map((state) => [
            "card-" + state.label,
            async () => {
              await card(state.label).scrollIntoViewIfNeeded();
            },
          ]),
        );

        // Deny answers the pending card in place.
        await answers("pending").getByRole("button", { name: "Deny" }).click();
        await expect
          .poll(
            async () =>
              (
                await db.$client`select status from work_system_internal.cloud_agent_requests where input->>'identifier' = 'FLOW-101'`
              )[0]?.status,
          )
          .toBe("denied");
        await shoot(B, outputPath, [
          [
            "card-pending-after-deny",
            async () => {
              await card("pending").scrollIntoViewIfNeeded();
            },
          ],
        ]);
        const denied =
          await db.$client`select responded_by from work_system_internal.cloud_agent_requests where status = 'denied' and kind = 'pull.merge'`;
        expect(denied.map((row) => row.responded_by)).toEqual([b.id, b.id]);

        // The Agent's Issue post keeps its Issue card next to the author badge.
        await B.goto(origin + "/#/channel/" + channelId);
        const issuePost = B.getByText(
          "Dot opened this to track the launch checklist.",
        );
        await expect(issuePost).toBeVisible({ timeout: 30_000 });
        await shoot(B, outputPath, [
          [
            "agent-issue",
            async () => {
              await issuePost.scrollIntoViewIfNeeded();
            },
          ],
        ]);
      } finally {
        await context.close();
      }

      // A answers the deleting, archiving and role cards (P-134).
      const owner = await browser.newContext();
      try {
        const A = await openSession(
          owner,
          origin,
          a.state.headers,
          author.discovery,
        );
        const longTitles = [
          "Delete this thread?",
          "Archive #quarterly-onboarding-localization-review-launch-website?",
          "Archive " + longName + "?",
          "Change Alexandria Montgomery-Fitzgerald Whitfield's role?",
        ];
        for (const [k, kind] of manage.entries()) {
          const bodies = manageStates.map(
            (_, i) => manageBodies[k * manageStates.length + i] ?? "",
          );
          await A.goto(origin + "/#/thread/" + manageRoots[k]);
          await expect(
            A.getByText(bodies.at(-1) ?? "", { exact: true }),
          ).toBeVisible({ timeout: 30_000 });
          await expect(
            A.getByText(longTitles[k] ?? "", { exact: true }).first(),
          ).toBeVisible({ timeout: 30_000 });
          await expect(
            A.getByText(/Couldn't finish this request\./).first(),
          ).toBeVisible();
          if (kind.name === "role")
            await expect(
              A.getByText("Allow", { exact: true }).first(),
            ).toBeVisible();
          await shoot(
            A,
            outputPath,
            manageStates.map(
              (state, i): Shot => [
                "card-" + kind.name + "-" + state.label,
                () => showPost(A.getByText(bodies[i] ?? "", { exact: true })),
              ],
            ),
          );
        }
      } finally {
        await owner.close();
      }
    },
    { seedDeviceRows: false },
  );
});

// P-134 / 08 DR-12: a cloud Agent asks to merge a pull request with a file
// and a device row; the member who allows it merges both, and Table History
// names the Agent with the member who allowed it (P-269, #2096).
test("a cloud Agent's merge request merges files and data, and History shows who allowed it", async ({
  browser,
}, info) => {
  test.setTimeout(600_000);
  await withMixedFixture(
    async ({
      origin,
      a,
      b,
      rdb,
      branch,
      channelId,
      author,
      reader,
      selectedPath,
      excludedPath,
      invoke,
      mergedFiles,
      originalFile,
    }) => {
      const outputPath = (name: string) => info.outputPath(name);
      const writer = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      const reviewer = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          reviewer,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await A.goto(origin + "/#/thread/" + branch);
        const composer = A.getByRole("textbox", {
          name: "Reply...",
          exact: true,
        });
        await composer.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        for (const name of [excludedPath, "people"])
          await A.getByRole("checkbox", {
            name: "Include " + name,
            exact: true,
          }).uncheck();
        await composer.fill("Release notes and the selected row");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const uploading = A.waitForResponse(
          (res) =>
            res.request().method() === "POST" &&
            res.url().endsWith("/local.data.upload"),
        );
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const { pullId, dataUpload } = await (await uploading).json();
        expect(dataUpload.dataVersion).toBe(1);
        // A member approves; the Agent's review wouldn't count (P-260).
        const { headSha } = await invoke(b, "projects.pull.mergeOptions", {
          pullId,
        });
        await invoke(b, "projects.review.submit", {
          pullId,
          id: randomUUID(),
          headSha,
          expectedDataVersion: 1,
          verdict: "approve",
          body: "Approved the file and the row.",
          comments: [],
        });

        const issued = await invoke(a, "cloudAgent.create", {
          service: "chatgpt_dot",
          alias: "Dot",
        });
        const exchanged = await fetch(
          origin + "/api/commands/cloudAgent.connect",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: issued.connection.code }),
          },
        );
        expect(exchanged.status).toBe(200);
        const { credential, agent } = await exchanged.json();
        const asAgent = async (name: string, input: unknown) => {
          const response = await fetch(origin + "/api/commands/" + name, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + credential,
            },
            body: JSON.stringify(input),
          });
          const body = await response.json();
          expect(response.status, name + " " + JSON.stringify(body)).toBe(200);
          return body;
        };
        await invoke(a, "thread.create", {
          channelId,
          parentThreadId: branch,
          body:
            "[@Dot](agent://" +
            agent.id +
            ") please merge the release notes PR",
        });
        const { mentions } = await asAgent("cloudAgent.listMentions", {});
        expect(mentions).toHaveLength(1);
        const asked = await asAgent("cloudAgent.requestAction", {
          id: randomUUID(),
          requestId: mentions[0].requestId,
          parentThreadId: branch,
          body: "The file and the row are ready, so I asked to merge them.",
          reason: "Review is done and both changes are selected.",
          action: { kind: "pull.merge", pullId },
        });
        expect(asked.status).toBe("pending");

        await B.goto(origin + "/#/thread/" + branch);
        const allow = B.getByRole("button", { name: "Allow", exact: true });
        await expect(allow).toBeVisible({ timeout: 30_000 });
        await allow.click();
        await expect(allow).toHaveCount(0);
        const answered = await invoke(b, "cloudAgent.getRequest", {
          threadId: asked.threadId,
        });
        expect(answered.request).toMatchObject({
          status: "allowed",
          failure: null,
        });

        expect(await invoke(a, "projects.pull.get", { pullId })).toMatchObject({
          state: "merged",
        });
        expect(await mergedFiles()).toEqual([selectedPath]);
        expect(await originalFile(selectedPath)).toBe("Ready for review.\n");
        const rows = await invoke(a, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(
          rows.rows.map(
            (row: { values: { label: string } }) => row.values.label,
          ),
        ).toContain("Selected device row");
        const history = await invoke(a, "dataHistory.list", { rdb });
        expect(history.items[0].actor).toMatchObject({
          cloudAgent: { id: agent.id, service: "chatgpt_dot" },
          allowedBy: { id: b.id },
        });

        await shoot(B, outputPath, [
          [
            "mixed-merge-allowed",
            () =>
              showPost(
                B.getByText(
                  "The file and the row are ready, so I asked to merge them.",
                  { exact: true },
                ),
              ),
          ],
        ]);
        await A.goto(
          origin + "/data/workspace/schemas/public/tables/web_input/history",
        );
        const entry = A.locator('[data-slot="data-history-item"]').first();
        await expect(entry).toContainText("Allowed by");
        await shoot(A, outputPath, [
          ["history-agent-allowed-by", () => entry.scrollIntoViewIfNeeded()],
        ]);
      } finally {
        await writer.close();
        await reviewer.close();
      }
    },
  );
});
