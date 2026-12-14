import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

const run = promisify(execFile);
type Shot = [name: string, focus: () => Promise<void>];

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
        await focus();
        await page.waitForTimeout(500);
        await focus();
        await page.waitForTimeout(150);
        await page.screenshot({
          path: outputPath(`${name}-${tab}-${dark ? "dark" : "light"}.png`),
          animations: "disabled",
        });
      }
    }
  }
  await previewDarkTokens(page, false);
  await page.setViewportSize({ width: 1424, height: 900 });
}

async function showPost(locator: Locator) {
  await locator
    .locator("xpath=ancestor::article[1]")
    .evaluate((element) => element.scrollIntoView({ block: "end" }));
}

async function assertCardReadable(card: Locator) {
  const metrics = await card.evaluate((section) => {
    const cardRect = section.getBoundingClientRect();
    const alert = section.querySelector<HTMLElement>('[role="alert"]');
    const title = section.querySelector<HTMLElement>(
      '[data-slot="item-title"]',
    );
    const summary = section.querySelector<HTMLElement>("summary");
    const rectOf = (el: HTMLElement | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        width: r.width,
        height: r.height,
        right: r.right,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      };
    };
    return {
      cardWidth: cardRect.width,
      cardRight: cardRect.right,
      cardScrollWidth: section.scrollWidth,
      cardClientWidth: section.clientWidth,
      viewportWidth: window.innerWidth,
      alert: rectOf(alert),
      title: rectOf(title),
      summary: rectOf(summary),
    };
  });
  expect(metrics.cardWidth).toBeGreaterThan(0);
  expect(metrics.cardRight).toBeLessThanOrEqual(metrics.viewportWidth + 1);
  expect(metrics.cardScrollWidth).toBeLessThanOrEqual(
    metrics.cardClientWidth + 1,
  );
  expect(metrics.alert).not.toBeNull();
  expect(metrics.alert?.height ?? 0).toBeGreaterThan(0);
  expect(metrics.alert?.right ?? 0).toBeLessThanOrEqual(metrics.cardRight + 1);
  expect(metrics.alert?.scrollWidth ?? 0).toBeLessThanOrEqual(
    (metrics.alert?.clientWidth ?? 0) + 1,
  );
  expect(metrics.summary?.right ?? 0).toBeLessThanOrEqual(
    metrics.cardRight + 1,
  );
  return metrics;
}

async function connectLiveDot<
  Account,
  Invoke extends (
    actor: Account,
    name: string,
    input: Record<string, unknown>,
  ) => Promise<unknown>,
>({
  origin,
  cliDir,
  channelId,
  owner,
  requester,
  invoke,
}: {
  origin: string;
  cliDir: string;
  channelId: string;
  owner: Account;
  requester: Account;
  invoke: Invoke;
}) {
  const cliText = await (await fetch(`${origin}/api/cloud-agents/cli`)).text();
  const cli = join(cliDir, "work-system");
  await writeFile(cli, cliText, { mode: 0o755 });
  const agentHome = join(cliDir, "agent-home");
  async function agent(
    args: string[],
    stdin = "",
  ): Promise<Record<string, unknown>> {
    const child = run("python3", [cli, ...args], {
      env: { PATH: process.env.PATH, HOME: agentHome },
    });
    child.child.stdin?.end(stdin);
    const { stdout } = await child;
    return JSON.parse(stdout) as Record<string, unknown>;
  }
  const issued = (await invoke(owner, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  })) as {
    agent: { id: string };
    connection: { code: string };
  };
  const dot = issued.agent.id;
  await agent(["connect", origin, issued.connection.code]);

  async function askIn(
    rootId: string,
    command: string,
    extraArgs: string[],
    body: string,
    reason: string,
  ) {
    await invoke(requester, "thread.create", {
      channelId,
      parentThreadId: rootId,
      body: `[@Dot](agent://${dot}) ${body}`,
    });
    const listed = (await agent(["mentions"])) as {
      mentions: Array<{ requestId: string }>;
    };
    expect(listed.mentions).toHaveLength(1);
    const id = randomUUID();
    const args = [
      command,
      listed.mentions[0].requestId,
      ...extraArgs,
      "--parent",
      rootId,
      "--reason",
      reason,
      "--id",
      id,
    ];
    const res = await agent(args, body);
    expect(res.status).toBe("pending");
    return { id, args };
  }

  return { dot, agent, askIn };
}

// P-277 / 04 9-17 / 완료 조건 56: browser verification for Cloud Agent
// workspace invitation creation and archived project permanent deletion cards.
test("cloud agent workspace invitation and archived project permanent deletion approval cards (P-277)", async ({
  browser,
}, info) => {
  test.setTimeout(600_000);
  const cliDir = await mkdtemp(join(tmpdir(), "ws-p277-browser-cli-"));
  try {
    await withMixedFixture(
      async ({
        origin,
        a,
        b,
        author,
        reader,
        projectId,
        db,
        invoke,
        selectedPath,
        originalFile,
      }) => {
        // Make b a workspace admin and project admin; a remains workspace owner
        // and project owner.
        await db.$client`update work_system_internal.ws_member set role = 'admin' where id = ${b.id}`;
        await db.$client`update work_system_internal.project_members set role = 'admin' where project_id = ${projectId} and user_id = ${b.id}`;

        const general = await invoke(a, "channel.create", {
          name: "p277-approvals",
        });
        await invoke(b, "channel.join", { channelId: general.id });

        // Download the live CLI from the server and connect Dot.
        const { agent, askIn } = await connectLiveDot({
          origin,
          cliDir,
          channelId: general.id,
          owner: a,
          requester: b,
          invoke,
        });

        // Root discussion for invitation cards.
        const inviteRoot = await invoke(a, "thread.create", {
          channelId: general.id,
          body: "Workspace invitations requested through Dot",
        });

        const memberInvite = await askIn(
          inviteRoot.id,
          "request-invite",
          ["new.member@example.test", "member"],
          "Card member-invite: inviting a new member needs approval.",
          "Onboarding the new engineer for Q1 launch.",
        );
        const adminInvite = await askIn(
          inviteRoot.id,
          "request-invite",
          [
            "alexandria.montgomery-fitzgerald@onboarding-review.example.test",
            "admin",
          ],
          "Card admin-invite: inviting a workspace admin needs owner approval.",
          "Needs workspace admin access for release operations and member onboarding.",
        );
        const deniedInvite = await askIn(
          inviteRoot.id,
          "request-invite",
          ["denied.invite@example.test", "member"],
          "Card denied-invite: inviting an external guest.",
          "Checking deny flow leaves no invitation.",
        );

        // Archive Flow and request permanent deletion.
        await invoke(a, "projects.archive", { projectId, archived: true });
        const deleteRoot = await invoke(a, "thread.create", {
          channelId: general.id,
          body: "Permanent deletion of archived Flow project",
        });
        const deleteCard = await askIn(
          deleteRoot.id,
          "request-delete-project",
          [projectId],
          "Card project-delete: permanent deletion needs project owner confirmation.",
          "Flow is archived and migrated; remove it from Work System while keeping GitHub.",
        );

        const outputPath = (name: string) => info.outputPath(name);
        const adminContext = await browser.newContext();
        const ownerContext = await browser.newContext();
        try {
          const B = await openSession(
            adminContext,
            origin,
            b.state.headers,
            reader.discovery,
          );
          const A = await openSession(
            ownerContext,
            origin,
            a.state.headers,
            author.discovery,
          );

          // 1. Admin (B) views invitation cards: can decide Member invite,
          // must wait for Owner on Admin invite.
          await B.goto(`${origin}/#/thread/${inviteRoot.id}`);
          await expect(
            B.getByText("Invite new.member@example.test?", { exact: true }),
          ).toBeVisible({ timeout: 30_000 });
          await expect(
            B.getByText("Waiting for the workspace owner.", { exact: true }),
          ).toBeVisible();
          await shoot(B, outputPath, [
            [
              "invite-admin-view-member-card",
              () =>
                showPost(
                  B.getByText(
                    "Card member-invite: inviting a new member needs approval.",
                    { exact: true },
                  ),
                ),
            ],
            [
              "invite-admin-view-admin-waiting",
              () =>
                showPost(
                  B.getByText(
                    "Card admin-invite: inviting a workspace admin needs owner approval.",
                    { exact: true },
                  ),
                ),
            ],
          ]);

          // Admin allows the Member invite and denies the third invite.
          const memberCardBox = B.locator(
            `[data-request-id="${memberInvite.id}"]`,
          );
          await memberCardBox
            .getByRole("button", { name: "Allow", exact: true })
            .click();
          await expect(memberCardBox).toContainText("Allowed by");

          const deniedCardBox = B.locator(
            `[data-request-id="${deniedInvite.id}"]`,
          );
          await deniedCardBox
            .getByRole("button", { name: "Deny", exact: true })
            .click();
          await expect(deniedCardBox).toContainText("Denied by");

          // Verify DB rows for Member allowed vs Denied.
          const memberInvites =
            await db.$client`select email, role, status from work_system_internal.ws_invitation where email = 'new.member@example.test'`;
          expect(memberInvites).toHaveLength(1);
          expect(memberInvites[0].role).toBe("member");
          const deniedInvites =
            await db.$client`select id from work_system_internal.ws_invitation where email = 'denied.invite@example.test'`;
          expect(deniedInvites).toHaveLength(0);

          // Owner (A) allows the Admin invite.
          await A.goto(`${origin}/#/thread/${inviteRoot.id}`);
          const adminCardBox = A.locator(
            `[data-request-id="${adminInvite.id}"]`,
          );
          await expect(
            adminCardBox.getByRole("button", { name: "Allow", exact: true }),
          ).toBeVisible({ timeout: 30_000 });
          await adminCardBox
            .getByRole("button", { name: "Allow", exact: true })
            .click();
          await expect(adminCardBox).toContainText("Allowed by");
          const adminInvites =
            await db.$client`select email, role, status from work_system_internal.ws_invitation where email = 'alexandria.montgomery-fitzgerald@onboarding-review.example.test'`;
          expect(adminInvites).toHaveLength(1);
          expect(adminInvites[0].role).toBe("admin");
          // CLI retry after Allow leaves one invitation.
          expect((await agent(adminInvite.args, "retry")).status).toBe(
            "allowed",
          );
          expect(
            await db.$client`select id from work_system_internal.ws_invitation where email = 'alexandria.montgomery-fitzgerald@onboarding-review.example.test'`,
          ).toHaveLength(1);

          // 2. Project Admin (B) sees waiting text and no buttons on permanent
          // project deletion card.
          await B.goto(`${origin}/#/thread/${deleteRoot.id}`);
          const deleteCardB = B.locator(`[data-request-id="${deleteCard.id}"]`);
          await expect(
            deleteCardB.getByText("Delete Flow?", { exact: true }),
          ).toBeVisible({ timeout: 30_000 });
          await expect(
            deleteCardB.getByText("Waiting for the owner of Flow.", {
              exact: true,
            }),
          ).toBeVisible();
          await expect(
            deleteCardB.getByRole("button", { name: "Allow" }),
          ).toHaveCount(0);
          await shoot(B, outputPath, [
            ["project-delete-admin-waiting", () => showPost(deleteCardB)],
          ]);

          // 3. Project Owner (A) must type exact project name before Allow
          // enables; wrong name keeps Allow disabled; exact name deletes
          // project in Work System while keeping the GitHub repo intact.
          await A.goto(`${origin}/#/thread/${deleteRoot.id}`);
          const deleteCardA = A.locator(`[data-request-id="${deleteCard.id}"]`);
          const allowBtn = deleteCardA.getByRole("button", {
            name: "Allow",
            exact: true,
          });
          const denyBtn = deleteCardA.getByRole("button", {
            name: "Deny",
            exact: true,
          });
          const confirmInput = deleteCardA.getByLabel("Type Flow to confirm.");
          await expect(confirmInput).toBeVisible({ timeout: 30_000 });
          await expect(allowBtn).toBeDisabled();
          await expect(denyBtn).toBeEnabled();

          // Capture owner confirmation card across 1424/710/480 light & dark.
          await shoot(A, outputPath, [
            ["project-delete-owner-confirm", () => showPost(deleteCardA)],
          ]);

          await confirmInput.fill("flow");
          await expect(allowBtn).toBeDisabled();
          await confirmInput.fill("Flow");
          await expect(allowBtn).toBeEnabled();
          await allowBtn.click();
          await expect(deleteCardA).toContainText("Allowed by", {
            timeout: 30_000,
          });

          // Work System project is deleted, GitHub bare repository stays intact.
          expect(
            await db.$client`select id from work_system_internal.projects where id = ${projectId}`,
          ).toHaveLength(0);
          expect(await originalFile(selectedPath)).toBeTruthy();

          // CLI retry after deletion reports allowed cleanly.
          expect((await agent(deleteCard.args, "retry")).status).toBe(
            "allowed",
          );

          await A.screenshot({
            path: outputPath("project-delete-owner-after-allow-1124-light.png"),
            animations: "disabled",
          });
        } finally {
          await adminContext.close();
          await ownerContext.close();
        }
      },
      { seedDeviceRows: false },
    );
  } finally {
    await rm(cliDir, { recursive: true, force: true });
  }
});

// P-277 / 04 9-17 / 03 PJ-11·PJ-16·PJ-17: real Allow responses on pending
// project archive and permanent deletion cards after the target project turns
// private record the allow decision and server execution failure on both the
// live card and reopened card while preserving project state and data.
test("cloud agent project archive and permanent deletion cards show allow decision and failure when project becomes private (P-277)", async ({
  browser,
}, info) => {
  test.setTimeout(600_000);
  const cliDir = await mkdtemp(join(tmpdir(), "ws-p277-outcomes-cli-"));
  try {
    await withMixedFixture(
      async ({
        origin,
        a,
        b,
        author,
        reader,
        projectId,
        channelId,
        branch,
        db,
        invoke,
        selectedPath,
        originalFile,
      }) => {
        // Make b a workspace admin and project admin; a remains workspace owner
        // and project owner.
        await db.$client`update work_system_internal.ws_member set role = 'admin' where id = ${b.id}`;
        await db.$client`update work_system_internal.project_members set role = 'admin' where project_id = ${projectId} and user_id = ${b.id}`;

        // Use the maximum allowed 50-character project name to verify wrapping
        // and readability on narrow screens (480 tab width).
        const longProjectName =
          "Quarterly Onboarding Localization Launch Review 01";
        expect(longProjectName.length).toBe(50);
        await invoke(a, "projects.update", {
          projectId,
          name: longProjectName,
        });
        const initialFileContent = await originalFile(selectedPath);

        const general = await invoke(a, "channel.create", {
          name: "p277-project-outcomes",
        });
        await invoke(b, "channel.join", { channelId: general.id });

        const { agent, askIn } = await connectLiveDot({
          origin,
          cliDir,
          channelId: general.id,
          owner: a,
          requester: b,
          invoke,
        });

        async function expectProjectDataIntact({
          archived,
          visibility,
        }: {
          archived: boolean;
          visibility: "public" | "private";
        }) {
          const projectRows =
            await db.$client`select id, name, archived, visibility from work_system_internal.projects where id = ${projectId}`;
          expect(projectRows).toHaveLength(1);
          expect(projectRows[0]).toMatchObject({
            id: projectId,
            name: longProjectName,
            archived,
            visibility,
          });
          expect(
            await db.$client`select id from work_system_internal.channels where id = ${channelId} and project_id = ${projectId}`,
          ).toHaveLength(1);
          expect(
            await db.$client`select id from work_system_internal.threads where id = ${branch}`,
          ).toHaveLength(1);
          expect(
            await db.$client`select thread_id from work_system_internal.project_issues where thread_id = ${branch} and project_id = ${projectId}`,
          ).toHaveLength(1);
          const members =
            await db.$client`select user_id, role from work_system_internal.project_members where project_id = ${projectId} order by role`;
          expect(members).toHaveLength(2);
          const grants =
            await db.$client`select member_id, state from work_system_internal.project_repository_grants where project_id = ${projectId}`;
          expect(grants).toHaveLength(2);
          for (const grant of grants) expect(grant.state).toBe("granted");
          expect(await originalFile(selectedPath)).toBe(initialFileContent);
        }

        // 1. Public project archive request -> switches to private while pending.
        const archiveRoot = await invoke(a, "thread.create", {
          channelId: general.id,
          body: "Project archive approval outcomes through Dot",
        });
        const archiveFailCard = await askIn(
          archiveRoot.id,
          "request-archive-project",
          [projectId],
          "Card project-archive-private: archiving a public project before visibility changes.",
          "Release cycle is complete and the project can be archived.",
        );
        await invoke(a, "projects.update", {
          projectId,
          visibility: "private",
        });
        const expectedArchiveFailure = `Couldn't archive ${longProjectName}. This project is no longer public.`;

        const outputPath = (name: string) => info.outputPath(name);
        const adminContext = await browser.newContext();
        const ownerContext = await browser.newContext();
        try {
          const B = await openSession(
            adminContext,
            origin,
            b.state.headers,
            reader.discovery,
          );
          const A = await openSession(
            ownerContext,
            origin,
            a.state.headers,
            author.discovery,
          );

          // Project Admin (B) responds with the real Allow button on the
          // pending archive card.
          await B.goto(`${origin}/#/thread/${archiveRoot.id}`);
          const archiveCardB = B.locator(
            `[data-request-id="${archiveFailCard.id}"]`,
          );
          await expect(
            archiveCardB.getByText(`Archive ${longProjectName}?`, {
              exact: true,
            }),
          ).toBeVisible({ timeout: 30_000 });
          const archiveAllowBtn = archiveCardB.getByRole("button", {
            name: "Allow",
            exact: true,
          });
          await expect(archiveAllowBtn).toBeVisible();
          await archiveAllowBtn.click();

          // Live card immediately records allow decision and server failure.
          await expect(archiveCardB).toContainText("Allowed by", {
            timeout: 30_000,
          });
          await expect(archiveCardB.getByRole("alert")).toHaveText(
            expectedArchiveFailure,
          );
          await expect(
            archiveCardB.getByRole("button", { name: "Allow", exact: true }),
          ).toHaveCount(0);
          await expect(
            archiveCardB.getByRole("button", { name: "Deny", exact: true }),
          ).toHaveCount(0);

          // Target state (unarchived & private) and all existing project data stay intact.
          await expectProjectDataIntact({
            archived: false,
            visibility: "private",
          });
          const archiveCliRetry = await agent(archiveFailCard.args, "retry");
          expect(archiveCliRetry).toMatchObject({
            status: "allowed",
            failure: expectedArchiveFailure,
          });

          // Reopened card (hard reload + other member's browser) keeps decision & failure.
          await B.reload();
          await expect(archiveCardB).toContainText("Allowed by", {
            timeout: 30_000,
          });
          await expect(archiveCardB.getByRole("alert")).toHaveText(
            expectedArchiveFailure,
          );
          await A.goto(`${origin}/#/thread/${archiveRoot.id}`);
          const archiveCardA = A.locator(
            `[data-request-id="${archiveFailCard.id}"]`,
          );
          await expect(archiveCardA).toContainText("Allowed by", {
            timeout: 30_000,
          });
          await expect(archiveCardA.getByRole("alert")).toHaveText(
            expectedArchiveFailure,
          );

          // Capture archive failure card across 1124/710/480 light & dark and
          // verify narrow-width readability.
          await shoot(B, outputPath, [
            ["project-archive-private-failure", () => showPost(archiveCardB)],
          ]);
          await B.setViewportSize({ width: 784, height: 900 });
          await showPost(archiveCardB);
          await assertCardReadable(archiveCardB);
          await B.setViewportSize({ width: 1424, height: 900 });

          // 2. Archive success regression: restore public visibility, request
          // archiving normally, allow via real button -> succeeds with no alert.
          await invoke(a, "projects.update", {
            projectId,
            visibility: "public",
          });
          const archiveSuccessCard = await askIn(
            archiveRoot.id,
            "request-archive-project",
            [projectId],
            "Card project-archive-success: archiving while still public succeeds.",
            "Public project is ready to archive before deletion check.",
          );
          await B.reload();
          const archiveOkCardB = B.locator(
            `[data-request-id="${archiveSuccessCard.id}"]`,
          );
          await expect(
            archiveOkCardB.getByRole("button", { name: "Allow", exact: true }),
          ).toBeVisible({ timeout: 30_000 });
          await archiveOkCardB
            .getByRole("button", { name: "Allow", exact: true })
            .click();
          await expect(archiveOkCardB).toContainText("Allowed by", {
            timeout: 30_000,
          });
          await expect(archiveOkCardB.getByRole("alert")).toHaveCount(0);
          await expectProjectDataIntact({
            archived: true,
            visibility: "public",
          });
          await showPost(archiveOkCardB);
          await B.screenshot({
            path: outputPath("project-archive-success-1124-light.png"),
            animations: "disabled",
          });

          // 3. Archived public project permanent deletion request -> switches
          // to private while pending (unarchive -> private -> re-archive).
          const deleteRoot = await invoke(a, "thread.create", {
            channelId: general.id,
            body: "Project permanent deletion approval outcome through Dot",
          });
          const deleteFailCard = await askIn(
            deleteRoot.id,
            "request-delete-project",
            [projectId],
            "Card project-delete-private: permanently deleting archived project before visibility changes.",
            "Archived project is scheduled for Work System removal.",
          );
          await invoke(a, "projects.archive", { projectId, archived: false });
          await invoke(a, "projects.update", {
            projectId,
            visibility: "private",
          });
          await invoke(a, "projects.archive", { projectId, archived: true });
          const expectedDeleteFailure = `Couldn't delete ${longProjectName}. This project is no longer public.`;

          // Project Owner (A) types exact long project name and clicks real Allow.
          await A.goto(`${origin}/#/thread/${deleteRoot.id}`);
          const deleteCardA = A.locator(
            `[data-request-id="${deleteFailCard.id}"]`,
          );
          const deleteAllowBtn = deleteCardA.getByRole("button", {
            name: "Allow",
            exact: true,
          });
          const deleteDenyBtn = deleteCardA.getByRole("button", {
            name: "Deny",
            exact: true,
          });
          const confirmInput = deleteCardA.getByLabel(
            `Type ${longProjectName} to confirm.`,
          );
          await expect(confirmInput).toBeVisible({ timeout: 30_000 });
          await expect(deleteAllowBtn).toBeDisabled();
          await expect(deleteDenyBtn).toBeEnabled();

          // Verify long 50-char confirmation prompt wraps cleanly at narrow width.
          await A.setViewportSize({ width: 784, height: 900 });
          await showPost(deleteCardA);
          await A.screenshot({
            path: outputPath("project-delete-private-pending-480-light.png"),
            animations: "disabled",
          });
          await A.setViewportSize({ width: 1424, height: 900 });

          await confirmInput.fill(longProjectName.toLowerCase());
          await expect(deleteAllowBtn).toBeDisabled();
          await confirmInput.fill(longProjectName);
          await expect(deleteAllowBtn).toBeEnabled();
          await deleteAllowBtn.click();

          // Live card immediately records allow decision and server failure.
          await expect(deleteCardA).toContainText("Allowed by", {
            timeout: 30_000,
          });
          await expect(deleteCardA.getByRole("alert")).toHaveText(
            expectedDeleteFailure,
          );
          await expect(confirmInput).toHaveCount(0);
          await expect(deleteAllowBtn).toHaveCount(0);
          await expect(deleteDenyBtn).toHaveCount(0);

          // Archived private project and all channels/issues/members/grants/repo stay intact.
          await expectProjectDataIntact({
            archived: true,
            visibility: "private",
          });
          const deleteCliRetry = await agent(deleteFailCard.args, "retry");
          expect(deleteCliRetry).toMatchObject({
            status: "allowed",
            failure: expectedDeleteFailure,
          });

          // Reopened card (hard reload + Admin's browser) keeps decision & failure.
          await A.reload();
          await expect(deleteCardA).toContainText("Allowed by", {
            timeout: 30_000,
          });
          await expect(deleteCardA.getByRole("alert")).toHaveText(
            expectedDeleteFailure,
          );
          await B.goto(`${origin}/#/thread/${deleteRoot.id}`);
          const deleteCardB = B.locator(
            `[data-request-id="${deleteFailCard.id}"]`,
          );
          await expect(deleteCardB).toContainText("Allowed by", {
            timeout: 30_000,
          });
          await expect(deleteCardB.getByRole("alert")).toHaveText(
            expectedDeleteFailure,
          );

          // Capture delete failure card across 1124/710/480 light & dark and
          // verify narrow-width readability (including expanded details).
          await shoot(A, outputPath, [
            ["project-delete-private-failure", () => showPost(deleteCardA)],
          ]);
          await A.setViewportSize({ width: 784, height: 900 });
          await showPost(deleteCardA);
          await assertCardReadable(deleteCardA);
          await deleteCardA.locator("summary").click();
          await expect(
            deleteCardA.getByText(
              "Archived project is scheduled for Work System removal.",
              { exact: true },
            ),
          ).toBeVisible();
          await showPost(deleteCardA);
          await assertCardReadable(deleteCardA);
          await A.screenshot({
            path: outputPath(
              "project-delete-private-failure-expanded-480-light.png",
            ),
            animations: "disabled",
          });
          await A.setViewportSize({ width: 1424, height: 900 });
        } finally {
          await adminContext.close();
          await ownerContext.close();
        }
      },
      { seedDeviceRows: false },
    );
  } finally {
    await rm(cliDir, { recursive: true, force: true });
  }
});
