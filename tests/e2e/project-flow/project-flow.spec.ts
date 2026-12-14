import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { EventEmitter, once } from "node:events";
import { rename, writeFile } from "node:fs/promises";
import { createServer, IncomingMessage } from "node:http";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { conversationCommands as conversation } from "@work-system/protocol/conversations";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import {
  fileCommands,
  githubCommands,
  grantCommands,
  issueCommands as issues,
  privateReviewCommands as privateReviews,
  projectCommands,
  managementCommands as projects,
  pullCommands as pulls,
  reviewDetails,
} from "@work-system/protocol/projects";
import { modelCommands } from "@work-system/protocol/workspace-model";
import WebSocket from "ws";
import { git } from "../../../apps/local/src/projects.ts";
import { previewDarkTokens } from "../../../apps/web/browser/dark-preview.ts";
import { requestedPeople } from "../../../apps/web/src/features/projects/requested-reviewers";
import {
  test as base,
  type ScenarioFixtures,
  type Session,
} from "./fixture.ts";
import type { GithubActor, startGithub } from "./github.ts";
import {
  baseBranch,
  baseExcludedContent,
  excludedContent,
  excludedPath,
  repositoryName,
  selectedContent,
  selectedPath,
} from "./repository.ts";

async function command<Result>(
  send: Session,
  definition: { name: string; output: { parse(value: unknown): Result } },
  data: Record<string, unknown>,
) {
  const result = await send(definition.name, data);
  expect(
    result.status,
    `${definition.name}: ${JSON.stringify(result.value)}`,
  ).toBe(200);
  return definition.output.parse(result.value);
}

async function connectGithub(
  send: Session,
  github: Awaited<ReturnType<typeof startGithub>>,
  actor: GithubActor,
) {
  const link = await command(send, githubCommands.authorize, {});
  const authorization = new URL(link.url);
  expect(authorization.origin).toBe("https://github.com");
  expect(authorization.pathname).toBe("/login/oauth/authorize");
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
  const state = authorization.searchParams.get("state");
  const challenge = authorization.searchParams.get("code_challenge");
  if (!state || !challenge)
    throw new Error("Expected a GitHub OAuth state and PKCE challenge");
  const connected = await command(send, githubCommands.connect, {
    state,
    code: github.code(actor, challenge),
  });
  expect(connected.login).toBe(github.login(actor));
}

const createProject = {
  ...projects.create,
  output: projects.create.output.pick({
    id: true,
    channelId: true,
    repository: true,
    defaultBranch: true,
  }),
};

async function setup({
  members: { author, reviewer },
  workspaceURL,
  modelProvider,
  projectFlow,
}: ScenarioFixtures) {
  const { github, repository } = projectFlow;
  const identities = await base.step(
    "sign in two workspace members and connect their GitHub App accounts",
    async () => {
      const authorIdentity = await command(author, account.createOwner, {
        name: "Author",
        workspaceName: "Project Flow",
        email: "author@example.test",
        password: randomUUID(),
      });
      await command(author, modelCommands.set, {
        baseUrl: modelProvider.url,
        modelId: "project-flow",
        alias: "Project flow",
        apiKey: modelProvider.key,
      });
      const invitation = await command(author, account.createInvite, {
        email: "reviewer@example.test",
      });
      const token =
        invitation.link && new URL(invitation.link).pathname.split("/").at(-1);
      if (!token) throw new Error("Expected a workspace invitation token");
      const reviewerIdentity = await command(reviewer, account.acceptInvite, {
        token,
        name: "Reviewer",
        password: randomUUID(),
      });
      expect(reviewerIdentity.workspace.id).toBe(authorIdentity.workspace.id);
      expect(reviewerIdentity.member.id).not.toBe(authorIdentity.member.id);
      await command(author, githubCommands.setup, {
        ...github.config,
        callback: new URL("/github/callback", workspaceURL).href,
      });
      await connectGithub(author, github, "author");
      await connectGithub(reviewer, github, "reviewer");
      return {
        author: authorIdentity.member.id,
        reviewer: reviewerIdentity.member.id,
      };
    },
  );

  const { project, original, issue } = await base.step(
    "designate the existing project channel thread as an issue",
    async () => {
      github.collaboratorResponses.acceptInvitation = 403;
      const project = await command(author, createProject, {
        repository: repositoryName,
        identifier: "FLOW",
        name: "Project flow",
        visibility: "private",
        memberIds: [identities.reviewer],
      });
      expect(project).toMatchObject({
        repository: repositoryName,
        defaultBranch: baseBranch,
      });
      const duplicated = await author(projects.create.name, {
        repository: repositoryName,
        identifier: "DUP",
        name: "Duplicate project",
      });
      expect(duplicated).toMatchObject({
        status: 409,
        value: { error: { code: "project_conflict" } },
      });
      const channelRef = { channelId: project.channelId };
      const creatorChannel = await command(
        author,
        conversation.getChannel,
        channelRef,
      );
      expect(creatorChannel.joined).toBe(true);
      const channel = await command(
        reviewer,
        conversation.getChannel,
        channelRef,
      );
      expect(channel).toMatchObject({
        projectId: project.id,
        folderPath: "",
        type: "project",
        isDefault: true,
        joined: false,
      });
      const projectRef = { projectId: project.id };
      const pending = await command(reviewer, projectCommands.get, projectRef);
      expect(pending.access).toBe("pending");
      const denied = {
        status: 403,
        value: { error: { code: "repository_access_pending" } },
      };
      expect(
        await reviewer(conversation.joinChannel.name, channelRef),
      ).toMatchObject(denied);
      expect(
        await reviewer(conversation.createThread.name, {
          ...channelRef,
          body: "Pending member cannot post",
        }),
      ).toMatchObject(denied);
      github.collaboratorResponses.acceptInvitation = 204;
      await command(reviewer, grantCommands.accept, projectRef);
      expect(
        (await command(reviewer, projectCommands.get, projectRef)).access,
      ).toBe("granted");
      expect(
        (await command(reviewer, conversation.getChannel, channelRef)).joined,
      ).toBe(false);
      expect(
        await reviewer(conversation.createThread.name, {
          ...channelRef,
          body: "Not yet a channel member",
        }),
      ).toMatchObject({ status: 403 });
      await command(reviewer, conversation.joinChannel, channelRef);
      expect(
        (await command(reviewer, conversation.getChannel, channelRef)).joined,
      ).toBe(true);
      const original = await command(author, conversation.createThread, {
        channelId: channel.id,
        body: "Publish selected release notes",
      });
      expect(original).toMatchObject({
        authorId: identities.author,
        parentThreadId: null,
        type: "thread",
      });
      const reply = await command(reviewer, conversation.createThread, {
        ...channelRef,
        parentThreadId: original.id,
        body: "I can now post.",
      });
      expect(reply.authorId).toBe(identities.reviewer);
      const issue = await command(reviewer, issues.attach, {
        threadId: original.id,
      });
      expect(issue).toMatchObject({
        projectId: project.id,
        threadId: original.id,
        identifier: "FLOW-001",
        assigneeId: identities.author,
        branch: null,
        status: "todo",
      });
      return { project, original, issue };
    },
  );

  const runLocal = (name: string, data: Record<string, unknown> = {}) =>
    repository.projects.command(name, { projectId: project.id, ...data });
  async function checkout(issueKey: string, branch: string) {
    const grant = await repository.projects.grant(repository.worktree);
    await runLocal("local.connectFolder", {
      ...grant,
      method: "existing",
      repository: project.repository,
      defaultBranch: project.defaultBranch,
    });
    expect(
      await runLocal("local.setCurrentIssue", { issueKey, branch }),
    ).toMatchObject({ branch });
    expect(
      (await git(repository.worktree, "branch", "--show-current")).trim(),
    ).toBe(branch);
  }
  return {
    author,
    reviewer,
    identities,
    project,
    original,
    issue,
    repository,
    github,
    checkout,
    runLocal,
  };
}

const test = base.extend<{ scenario: Awaited<ReturnType<typeof setup>> }>({
  scenario: async (
    { members, workspaceURL, modelProvider, projectFlow },
    use,
  ) => {
    await use(
      await setup({ members, workspaceURL, modelProvider, projectFlow }),
    );
  },
});

test("keeps local writes for confirmed members when the installation loses its repository", async ({
  scenario,
}) => {
  const { author, reviewer, project, issue, identities, github } = scenario;
  const projectRef = { projectId: project.id };
  const issueRef = { threadId: issue.threadId };
  const channelRef = { channelId: project.channelId };
  const [repository] = github.installationRepositories;
  if (!repository)
    throw new Error("Expected the fixture repository to be installed");
  const sync = (userId: string) =>
    command(author, grantCommands.retry, { ...projectRef, userId });
  const access = async (who: Session) =>
    (await command(who, projectCommands.get, projectRef)).access;
  const checkBlocked = async (state: "failed" | "pending") => {
    expect(await access(reviewer)).toBe(state);
    const denied = {
      status: 403,
      value: { error: { code: "repository_access_pending" } },
    };
    expect(
      await reviewer(conversation.createThread.name, {
        ...channelRef,
        body: "Still waiting",
      }),
    ).toMatchObject(denied);
    expect(
      await reviewer(issues.update.name, { ...issueRef, priority: "high" }),
    ).toMatchObject(denied);
  };

  github.installationRepositories.length = 0;
  github.collaboratorResponses.author = 404;
  github.collaboratorResponses.reviewer = 404;
  for (const [who, other, id, dueDate] of [
    [author, reviewer, identities.author, "2027-01-01"],
    [reviewer, author, identities.reviewer, "2027-01-02"],
  ] as const) {
    await sync(id);
    expect(await command(who, grantCommands.repository, projectRef)).toEqual({
      accessible: false,
    });
    expect(await access(who)).toBe("granted");
    const body = "Posted without repository access " + id;
    const post = await command(who, conversation.createThread, {
      ...channelRef,
      body,
    });
    expect(
      (await command(other, conversation.getThread, { threadId: post.id }))
        .thread.body,
    ).toBe(body);
    await command(who, issues.update, { ...issueRef, dueDate });
    expect((await command(other, issues.get, issueRef)).dueDate).toBe(dueDate);
  }

  github.installationRepositories.push(repository);
  github.installationRepositories.unshift(
    ...Array.from({ length: 100 }, (_, index) => ({
      id: 2000 + index,
      full_name: "project-flow/other-" + index,
    })),
  );
  expect(await command(reviewer, grantCommands.repository, projectRef)).toEqual(
    { accessible: true },
  );
  github.collaboratorResponses.author = 200;
  github.collaboratorResponses.reviewer = 403;
  await sync(identities.reviewer);
  await checkBlocked("failed");
  github.installationRepositories.length = 0;
  await sync(identities.reviewer);
  await checkBlocked("failed");

  github.installationRepositories.push(repository);
  github.collaboratorResponses.acceptInvitation = 403;
  github.revokeReviewerAccess();
  github.collaboratorResponses.reviewer = 200;
  await sync(identities.reviewer);
  await checkBlocked("pending");
  github.installationRepositories.length = 0;
  await sync(identities.reviewer);
  await checkBlocked("pending");

  github.installationRepositories.push(repository);
  github.collaboratorResponses.acceptInvitation = 204;
  await command(reviewer, grantCommands.accept, projectRef);
  expect(await access(reviewer)).toBe("granted");
  expect(
    (await command(reviewer, conversation.getChannel, channelRef)).joined,
  ).toBe(true);
  await command(reviewer, conversation.createThread, {
    ...channelRef,
    body: "Repository access restored",
  });
});

test("03 PJ-10.4 opens the pending member's GitHub invitation from the channel and project settings", async ({
  scenario,
  members,
  workspaceURL,
  page,
}, info) => {
  const { github, project, identities, author, reviewer } = scenario;
  github.revokeReviewerAccess();
  github.collaboratorResponses.acceptInvitation = 403;
  await command(author, grantCommands.retry, {
    projectId: project.id,
    userId: identities.reviewer,
  });
  const own = await command(reviewer, projectCommands.get, {
    projectId: project.id,
  });
  const expected = `https://github.com/${project.repository}/invitations`;
  expect(own.invitationUrl).toBe(expected);
  expect(
    (await command(author, projectCommands.get, { projectId: project.id }))
      .invitationUrl,
  ).toBeUndefined();
  const ctx = page.context();
  const cookie = await members.cookie("reviewer");
  await ctx.addCookies(
    cookie.split("; ").map((part) => {
      const i = part.indexOf("=");
      return {
        name: part.slice(0, i),
        value: part.slice(i + 1),
        url: workspaceURL,
      };
    }),
  );
  await ctx.route("https://github.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "Fixture repository invitation",
    }),
  );
  const button = page.getByRole("button", {
    name: "Accept invitation on GitHub",
  });
  const shot = (name: string) =>
    page.screenshot({
      path: info.outputPath(name + ".png"),
      animations: "disabled",
    });
  async function openInvitation() {
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      button.click(),
    ]);
    await expect(popup).toHaveURL(expected);
    await popup.close();
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1424, height: 900 });
  await page.goto(workspaceURL + "/#/channel/" + project.channelId);
  await expect(button).toBeVisible();
  await openInvitation();
  for (const width of [1424, 1014, 784]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(button).toBeInViewport({ ratio: 1 });
    await shot("channel-" + width);
  }
  await page.setViewportSize({ width: 1424, height: 900 });
  await page
    .locator(".ws-top [data-slot=tab]")
    .last()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to floating tab" }).click();
  const floating = page.locator('[data-slot="floating-tab-dialog"]');
  await expect(
    floating.getByRole("button", { name: "Accept invitation on GitHub" }),
  ).toBeVisible();
  await shot("floating");
  await floating.getByRole("button", { name: "Close", exact: true }).click();
  await page.goto(workspaceURL + "/#/channel/" + project.channelId);
  await page
    .getByRole("link", { name: "Open thread details", exact: true })
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in drawer" }).click();
  const drawer = page.locator('[data-slot="drawer-tab"]');
  await expect(
    drawer.getByRole("button", { name: "Accept invitation on GitHub" }),
  ).toBeVisible();
  await shot("drawer");
  await page.goto(workspaceURL + "/#/project/" + project.id);
  await expect(button).toBeVisible();
  await openInvitation();
});

test("issue removal emits a single scoped event and rejects an invisible PR without disclosing it", async ({
  scenario,
  members,
  workspaceURL,
}) => {
  const { author, reviewer, project } = scenario;
  const create = (body: string, visibility: "public" | "private" = "public") =>
    command(author, issues.create, {
      channelId: project.channelId,
      body,
      title: body,
      priority: "medium",
      status: "todo",
      dueDate: null,
      visibility,
    });
  const publicIssue = await create("Keep the original post");
  const privateIssue = await create("Author-only removal", "private");
  const reply = await command(reviewer, conversation.createThread, {
    parentThreadId: publicIssue.threadId,
    body: "Keep the reply, too",
  });
  const blocked = await create("Retain this designation");
  const { branch } = await command(reviewer, issues.branch, {
    threadId: blocked.threadId,
  });
  if (!branch) throw Error("Expected the designated Issue branch");
  const pullId = randomUUID();
  await command(reviewer, pulls.createPrivate, {
    id: pullId,
    issueId: blocked.threadId,
    branch,
    body: "Private reviewer draft",
    paths: [selectedPath],
    draft: true,
  });
  expect(
    (await author(conversation.getThread.name, { threadId: pullId })).status,
  ).toBe(404);
  expect(
    (await command(author, pulls.list, { issueId: blocked.threadId })).pulls,
  ).toEqual([]);
  const sockets: WebSocket[] = [];
  async function listen(who: "author" | "reviewer") {
    const url = new URL("/api/events?after=0", workspaceURL);
    url.protocol = "ws:";
    const socket = new WebSocket(url, {
      headers: { cookie: await members.cookie(who) },
    });
    sockets.push(socket);
    const received: {
      sequence: number;
      type: string;
      payload: { threadId?: string };
    }[] = [];
    socket.on("message", (data) => {
      const event: unknown = JSON.parse(data.toString());
      if (
        event &&
        typeof event === "object" &&
        "sequence" in event &&
        typeof event.sequence === "number" &&
        "type" in event &&
        typeof event.type === "string" &&
        "payload" in event &&
        event.payload &&
        typeof event.payload === "object" &&
        "threadId" in event.payload &&
        typeof event.payload.threadId === "string"
      )
        received.push({
          sequence: event.sequence,
          type: event.type,
          payload: { ...event.payload, threadId: event.payload.threadId },
        });
    });
    await once(socket, "open");
    return received;
  }
  try {
    const mine = await listen("author"),
      theirs = await listen("reviewer");
    async function barrier(body: string) {
      const { id } = await command(author, conversation.createThread, {
        channelId: project.channelId,
        body,
      });
      for (const window of [mine, theirs])
        await expect
          .poll(() => window.some((event) => event.payload.threadId === id))
          .toBe(true);
      const seen = mine.find((event) => event.payload.threadId === id);
      if (!seen) throw Error("Missing barrier event");
      return seen.sequence;
    }
    const ref = { threadId: publicIssue.threadId };
    expect(
      (
        await command(author, issues.list, { projectId: project.id })
      ).issues.some((i) => i.threadId === ref.threadId),
    ).toBe(true);
    expect(
      (await command(reviewer, conversation.getThread, ref)).thread.isIssue,
    ).toBe(true);
    const start = await barrier("Ready to remove designations");
    const notices = () =>
      Promise.all(
        [author, reviewer].map(async (who) =>
          (await command(who, conversation.notifications, {})).map(
            (note) => note.id,
          ),
        ),
      );
    const before = await notices();
    const rejection = await author(issues.remove.name, {
      threadId: blocked.threadId,
    });
    expect(rejection).toEqual({
      status: 409,
      value: {
        error: {
          code: "issue_has_pull_requests",
          message: "Close this issue instead.",
        },
      },
    });
    expect(
      (await reviewer(issues.remove.name, { threadId: publicIssue.threadId }))
        .status,
    ).toBe(403);
    expect(
      (await command(author, issues.get, { threadId: blocked.threadId })).title,
    ).toBe("Retain this designation");
    expect(await notices()).toEqual(before);
    await command(author, issues.remove, { threadId: publicIssue.threadId });
    await command(author, issues.remove, { threadId: privateIssue.threadId });
    expect(
      (await author(issues.remove.name, { threadId: publicIssue.threadId }))
        .status,
    ).toBe(404);
    expect(await notices()).toEqual(before);
    await barrier("Removal complete");
    function changes(window: typeof mine) {
      const ids = [
        publicIssue.threadId,
        privateIssue.threadId,
        blocked.threadId,
      ];
      return window
        .filter(
          (e) =>
            e.sequence > start &&
            e.type.startsWith("projects.issue.") &&
            ids.includes(e.payload.threadId ?? ""),
        )
        .map(({ type, payload }) => ({ type, payload }));
    }
    const removed = (threadId: string) => ({
      type: "projects.issue.removed",
      payload: { threadId },
    });
    expect(changes(mine)).toEqual([
      removed(publicIssue.threadId),
      removed(privateIssue.threadId),
    ]);
    expect(changes(theirs)).toEqual([removed(publicIssue.threadId)]);
    for (const who of [author, reviewer]) {
      const remaining = await command(who, issues.list, {
        projectId: project.id,
      });
      expect(
        remaining.issues.some((i) => i.threadId === publicIssue.threadId),
      ).toBe(false);
      expect(
        remaining.issues.some((i) => i.threadId === blocked.threadId),
      ).toBe(true);
      const { thread } = await command(who, conversation.getThread, {
        threadId: publicIssue.threadId,
      });
      expect(thread).toMatchObject({
        body: "Keep the original post",
        isIssue: false,
      });
      const children = await command(who, conversation.listReplies, ref);
      expect(children.threads.map(({ id, body }) => ({ id, body }))).toEqual([
        { id: reply.id, body: reply.body },
      ]);
    }
  } finally {
    for (const socket of sockets) socket.close();
  }
});

test("reassigns an existing issue from the thread author and updates both My issues lists", async ({
  scenario,
}) => {
  const { author, reviewer, identities, project, original, issue } = scenario;
  await test.step("reassign the issue and move it between the two My issues lists", async () => {
    const filter = { mine: true, projectId: project.id };
    const mine = async (send: Session) =>
      (await command(send, issues.list, filter)).issues.map(
        (entry) => entry.threadId,
      );
    expect(await mine(author)).toEqual([issue.threadId]);
    expect(await mine(reviewer)).toEqual([]);
    const reassigned = await command(author, issues.update, {
      threadId: issue.threadId,
      assigneeId: identities.reviewer,
    });
    expect(reassigned).toMatchObject({
      assigneeId: identities.reviewer,
      status: "todo",
    });
    const thread = await command(reviewer, conversation.getThread, {
      threadId: original.id,
    });
    expect(thread.thread.authorId).toBe(identities.author);
    expect(await mine(author)).toEqual([]);
    expect(await mine(reviewer)).toEqual([issue.threadId]);
  });
});

test("allocates the title-derived branch, keeps it across title changes, and falls back to the ID", async ({
  scenario,
}) => {
  const { author, reviewer, issue, project, repository, github, checkout } =
    scenario;
  const initial = await repository.ref(baseBranch);
  const issueRef = { threadId: issue.threadId };
  await command(author, issues.update, {
    ...issueRef,
    title: `PATCH /// ${"A".repeat(44)} -- now`,
  });
  const assigned = await command(author, issues.branch, issueRef);
  const first = assigned.branch;
  if (!first) throw new Error("Expected an allocated Issue branch");
  expect
    .soft(
      first,
      "BR-01: collapse punctuation and cap the slug at 40 characters",
    )
    .toBe(`flow-001-patch-${"a".repeat(34)}`);
  expect(await repository.ref(first)).toBe(initial);
  await command(reviewer, issues.update, {
    ...issueRef,
    title: "Renamed after allocation",
  });
  expect((await command(reviewer, issues.branch, issueRef)).branch).toBe(first);
  expect((await command(author, issues.branch, issueRef)).branch).toBe(first);
  await checkout(issue.identifier, first);

  const secondThread = await command(author, conversation.createThread, {
    channelId: project.channelId,
    body: "문구 검토",
  });
  const secondRef = { threadId: secondThread.id };
  const secondIssue = await command(author, issues.attach, secondRef);
  expect(secondIssue.identifier).toBe("FLOW-002");
  await command(author, issues.update, {
    ...secondRef,
    title: "문구 검토 / 가나다",
  });
  const second = (await command(reviewer, issues.branch, secondRef)).branch;
  if (!second) throw new Error("Expected an allocated Issue branch");
  expect
    .soft(
      second,
      "BR-01: titles without ASCII alphanumerics use only the Issue ID",
    )
    .toBe("flow-002");
  expect(await repository.ref(second)).toBe(initial);
  await checkout(secondIssue.identifier, second);
  expect(github.changes).toMatchObject([
    {
      action: "branch",
      actor: "app",
      input: { ref: `refs/heads/${first}`, sha: initial },
    },
    {
      action: "branch",
      actor: "app",
      input: { ref: `refs/heads/${second}`, sha: initial },
    },
  ]);
});

test("publishes only selected files, reviews as another member, and squashes into main", async ({
  scenario,
}) => {
  const {
    author,
    reviewer,
    identities,
    original,
    issue,
    repository,
    github,
    checkout,
    runLocal,
  } = scenario;
  const initial = await repository.ref(baseBranch);
  const local =
    await test.step("check out the shared branch and push only the selected file", async () => {
      const assigned = await command(author, issues.branch, {
        threadId: issue.threadId,
      });
      const branch = assigned.branch;
      if (!branch)
        throw new Error("Expected the server to allocate an issue branch");
      expect(assigned.status).toBe("todo");
      expect(
        (
          await command(reviewer, issues.branch, {
            threadId: issue.threadId,
          })
        ).branch,
      ).toBe(branch);
      expect(await repository.ref(branch)).toBe(initial);
      await checkout(issue.identifier, branch);
      await writeFile(join(repository.worktree, selectedPath), selectedContent);
      await writeFile(join(repository.worktree, excludedPath), excludedContent);
      await git(repository.worktree, "add", "--", excludedPath);
      const changes = [{ path: excludedPath, status: "modified" }];
      expect(await runLocal("local.getStatus")).toMatchObject({
        branch,
        changes: expect.arrayContaining([
          ...changes,
          { path: selectedPath, status: "modified" },
        ]),
      });
      await runLocal("local.commitAndPush", {
        branch,
        paths: [selectedPath],
        message: "Update the release notes",
      });
      const sha = await repository.ref(branch);
      expect(await repository.changedPaths(initial, sha)).toEqual([
        selectedPath,
      ]);
      expect(await git(repository.bare, "show", `${sha}:${selectedPath}`)).toBe(
        selectedContent,
      );
      expect(
        (
          await git(repository.worktree, "diff", "--cached", "--name-only")
        ).trim(),
      ).toBe(excludedPath);
      expect(await runLocal("local.getStatus")).toMatchObject({
        branch,
        changes,
      });
      return { branch, sha };
    });

  const pull =
    await test.step("create a draft PR under the issue and mark it ready", async () => {
      const id = randomUUID();
      const body = "Publish the selected release notes.";
      const created = await command(author, pulls.create, {
        id,
        issueId: issue.threadId,
        body,
        draft: true,
      });
      expect(created).toMatchObject({
        threadId: id,
        issueId: issue.threadId,
        authorId: identities.author,
        headBranch: local.branch,
        headSha: local.sha,
        baseBranch,
        changedFiles: 1,
        state: "draft",
      });
      const issueRef = { threadId: issue.threadId };
      expect(await command(reviewer, issues.get, issueRef)).toMatchObject({
        status: "in_progress",
      });
      expect(
        await command(author, pulls.change, { pullId: id, action: "close" }),
      ).toMatchObject({ state: "closed" });
      expect(
        await command(reviewer, pulls.change, { pullId: id, action: "reopen" }),
      ).toMatchObject({ state: "draft" });
      const ready = await command(author, pulls.change, {
        pullId: id,
        action: "ready",
      });
      expect(ready.state).toBe("open");
      expect(await command(reviewer, issues.get, issueRef)).toMatchObject({
        status: "need_review",
      });
      const discussion = await command(reviewer, conversation.getThread, {
        threadId: id,
      });
      expect(discussion.thread).toMatchObject({
        type: "pr",
        parentThreadId: original.id,
        authorId: identities.author,
        body,
      });
      const files = await command(reviewer, pulls.files, { pullId: id });
      expect(files).toMatchObject({
        headSha: local.sha,
        files: [
          {
            filename: selectedPath,
            patch: expect.stringContaining(selectedContent.trim()),
          },
        ],
      });
      return ready;
    });

  await test.step("review as the other member and squash the reviewed commit", async () => {
    const note = "The selected release notes are ready.";
    const reviewId = randomUUID();
    const pullId = pull.threadId;
    const issueRef = { threadId: issue.threadId };
    const confirmation = { pullId, headSha: local.sha };
    await command(reviewer, pulls.review, {
      ...confirmation,
      id: randomUUID(),
      verdict: "request_changes",
      body: "Document the scope before merging.",
    });
    const blocked = {
      status: 409,
      value: { error: { code: "not_mergeable" } },
    };
    expect(await author(issues.completion.name, issueRef)).toMatchObject(
      blocked,
    );
    expect(
      await author(issues.update.name, {
        ...issueRef,
        status: "completed",
        confirmMerges: [confirmation],
      }),
    ).toMatchObject(blocked);
    expect(await repository.ref(baseBranch)).toBe(initial);
    expect((await command(reviewer, issues.get, issueRef)).status).not.toBe(
      "completed",
    );
    const review = await command(reviewer, pulls.review, {
      id: reviewId,
      pullId,
      headSha: local.sha,
      verdict: "approve",
      body: note,
    });
    expect(review.threadId).toBe(reviewId);
    expect(await command(author, issues.completion, issueRef)).toMatchObject({
      pulls: [confirmation],
    });
    const visible = await command(author, conversation.getThread, {
      threadId: reviewId,
    });
    expect(visible.thread).toMatchObject({
      authorId: identities.reviewer,
      parentThreadId: pullId,
      body: note,
    });
    const reviewedFiles = await command(reviewer, pulls.files, { pullId });
    expect(reviewedFiles.files[0]?.patch).toContain("@@");
    expect(
      await command(author, pulls.merge, { pullId, headSha: local.sha }),
    ).toMatchObject({ state: "merged" });
    expect(github.treeSync.comparisons).toBe(1);
    await command(reviewer, fileCommands.listTree, {
      projectId: scenario.project.id,
    });
    expect(github.treeSync.comparisons).toBe(1);
    for (const account of [author, reviewer]) {
      expect(await command(account, pulls.files, { pullId })).toEqual(
        reviewedFiles,
      );
    }
    expect(
      await command(reviewer, issues.get, { threadId: issue.threadId }),
    ).toMatchObject({
      status: "completed",
      assigneeId: identities.author,
    });
    const followUp = {
      id: randomUUID(),
      pullId,
      headSha: local.sha,
      body: "Confirmed the merged release notes.",
      verdict: "comment" as const,
    };
    expect(await command(reviewer, pulls.review, followUp)).toEqual({
      threadId: followUp.id,
    });
    expect(await command(reviewer, pulls.review, followUp)).toEqual({
      threadId: followUp.id,
    });
    expect(
      await reviewer(pulls.review.name, {
        ...followUp,
        id: randomUUID(),
        headSha: initial,
      }),
    ).toMatchObject({
      status: 409,
      value: { error: { code: "head_changed" } },
    });
    for (const verdict of ["approve", "request_changes"]) {
      expect(
        await reviewer(pulls.review.name, {
          ...followUp,
          id: randomUUID(),
          verdict,
        }),
      ).toMatchObject({
        status: 409,
        value: { error: { code: "pull_closed" } },
      });
    }
    const timeline = await command(reviewer, reviewDetails.timeline, {
      pullId,
    });
    // 03 RV-05: a Comment without inline comments is a PR comment on GitHub
    // and a reply here, never a review.
    expect(timeline.reviews.map((review) => review.threadId)).not.toContain(
      followUp.id,
    );
    expect(
      github.discussions.issueComments.filter((comment) =>
        comment.body.endsWith(`\n${followUp.body}`),
      ),
    ).toHaveLength(1);
    expect(
      await command(reviewer, conversation.getThread, {
        threadId: followUp.id,
      }),
    ).toMatchObject({
      thread: {
        parentThreadId: pullId,
        authorId: identities.reviewer,
        body: followUp.body,
      },
    });
    expect(timeline.activities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "draft_opened",
          actorId: identities.author,
          commitCount: 1,
        }),
        expect.objectContaining({ kind: "ready", actorId: identities.author }),
        expect.objectContaining({ kind: "merged", actorId: identities.author }),
      ]),
    );
    const main = await repository.ref(baseBranch);
    expect(
      (
        await git(repository.bare, "rev-list", "--parents", "-n", "1", main)
      ).trim(),
    ).toBe(`${main} ${initial}`);
    expect(await repository.changedPaths(initial, main)).toEqual([
      selectedPath,
    ]);
    expect(await git(repository.bare, "show", `${main}:${excludedPath}`)).toBe(
      baseExcludedContent,
    );
    expect(await git(repository.bare, "show", `${main}:${selectedPath}`)).toBe(
      selectedContent,
    );
    expect(github.changes).toMatchObject([
      { action: "branch", actor: "app", input: { sha: initial } },
      {
        action: "create",
        actor: "author",
        input: { head: local.branch, draft: true },
      },
      { action: "close", actor: "author" },
      { action: "reopen", actor: "reviewer" },
      { action: "ready", actor: "author" },
      {
        action: "review",
        actor: "reviewer",
        input: { event: "REQUEST_CHANGES", commit_id: local.sha },
      },
      {
        action: "review",
        actor: "reviewer",
        input: { event: "APPROVE", commit_id: local.sha },
      },
      {
        action: "merge",
        actor: "author",
        input: { merge_method: "squash", sha: local.sha },
      },
    ]);
    expect(github.failures).toEqual([]);
  });
});

for (const method of ["merge", "rebase"] as const) {
  test(`direct merge uses repository policy, the reviewed version and a single writer (${method})`, async ({
    scenario,
  }) => {
    const { author, reviewer, issue, github, repository, checkout, runLocal } =
      scenario;
    github.methods.clear();
    github.methods.add("merge");
    github.methods.add("rebase");
    const { branch } = await command(author, issues.branch, {
      threadId: issue.threadId,
    });
    if (!branch) throw new Error("Expected an issue branch");
    await checkout(issue.identifier, branch);
    await writeFile(join(repository.worktree, selectedPath), selectedContent);
    await runLocal("local.commitAndPush", {
      branch,
      paths: [selectedPath],
      message: "Review release notes",
    });
    const pullId = randomUUID();
    await command(author, pulls.create, {
      id: pullId,
      issueId: issue.threadId,
      body: "Release notes",
      draft: true,
    });
    const { headSha } = pulls.get.output.parse(await command(author, pulls.change, {
      pullId,
      action: "ready",
    }));
    const input = { pullId, headSha, method };
    const expectConflict = async (request: ReturnType<Session>, code: string) =>
      expect(await request).toMatchObject({
        status: 409,
        value: { error: { code } },
      });
    github.externalReview(999, "external-reviewer", "CHANGES_REQUESTED");
    const options = await command(reviewer, pulls.mergeOptions, { pullId });
    expect(options).toEqual({
      methods: ["merge", "rebase"],
      headSha,
      dataVersion: 0,
      requesters: [{ id: "999", name: "external-reviewer" }],
      mergeAllowed: true,
      mergeBlockReason: null,
    });
    await expectConflict(
      author(pulls.merge.name, input),
      "merge_confirmation_required",
    );
    await expectConflict(
      author(issues.completion.name, { threadId: issue.threadId }),
      "not_mergeable",
    );
    await expectConflict(
      author(pulls.merge.name, { ...input, method: "squash" }),
      "not_mergeable",
    );
    await expectConflict(
      author(pulls.merge.name, { ...input, expectedDataVersion: 2 }),
      "pull_request_changed",
    );
    await expectConflict(
      author(pulls.merge.name, { ...input, headSha: "stale" }),
      "pull_request_changed",
    );
    github.externalReview(998, "later-reviewer", "CHANGES_REQUESTED");
    await expectConflict(
      author(pulls.merge.name, { ...input, confirmedRequesters: ["999"] }),
      "merge_confirmation_required",
    );
    github.externalReview(998, "later-reviewer", "APPROVED");
    const confirmed = { ...input, confirmedRequesters: ["999"] };
    github.beforeMerge(async () => {
      github.head(await repository.ref(baseBranch));
    });
    await expectConflict(
      author(pulls.merge.name, confirmed),
      "pull_request_changed",
    );
    github.head(headSha);
    expect(
      github.changes.filter((item) => item.action === "merge"),
    ).toHaveLength(0);
    const gate = new EventEmitter();
    const entered = once(gate, "entered");
    github.beforeMerge(async () => {
      const release = once(gate, "release");
      gate.emit("entered");
      await release;
    });
    const winning = reviewer(pulls.merge.name, confirmed);
    try {
      await Promise.race([
        entered,
        winning.then((result) => {
          throw new Error(JSON.stringify(result));
        }),
      ]);
      for (const member of [reviewer, author])
        expect(await command(member, pulls.mergeStatus, { pullId })).toEqual({
          merging: true,
        });
      await expectConflict(
        author(pulls.merge.name, confirmed),
        "merge_in_progress",
      );
    } finally {
      gate.emit("release");
    }
    expect(await winning).toMatchObject({
      status: 200,
      value: { state: "merged" },
    });
    expect(await command(author, pulls.mergeStatus, { pullId })).toEqual({
      merging: false,
    });
    expect(github.changes.filter((item) => item.action === "merge")).toEqual([
      {
        actor: "reviewer",
        action: "merge",
        input: { merge_method: method, sha: headSha },
      },
    ]);
    expect(
      await git(repository.bare, "show", `${baseBranch}:${selectedPath}`),
    ).toBe(selectedContent);
    expect(github.failures).toEqual([]);
  });
}

test("reserves issue numbers before the model and keeps explicit edits when a delayed reply arrives", async ({
  scenario,
}) => {
  const { author, reviewer, project } = scenario;
  const release = new Map<string, () => void>();
  const provider = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: [{ id: "project-flow" }] }));
      return;
    }
    let payload = "";
    for await (const bytes of req) payload += bytes;
    const label = [
      "Manual title case",
      "Delayed title case",
      "Attached title case",
    ].find((text) => payload.includes(text));
    if (label)
      await new Promise<void>((resolve) => release.set(label, resolve));
    const content = JSON.stringify({
      title: "Generated title",
      priority: "high",
      status: "in_progress",
      dueDate: "2027-01-01",
    });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content } }],
      }),
    );
  });
  provider.listen(0, "127.0.0.1");
  try {
    await once(provider, "listening");
    const address = provider.address();
    if (!address || typeof address === "string")
      throw Error("Expected a fixture port");
    const { model } = await command(author, modelCommands.get, {});
    if (!model) throw Error("Missing fixture model");
    await command(author, modelCommands.set, {
      id: model.id,
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      modelId: "project-flow",
      alias: "Delayed model",
      apiKey: randomUUID(),
    });

    const manual = await command(author, issues.create, {
      channelId: project.channelId,
      body: "Manual title case",
      priority: "low",
      dueDate: "2026-12-05",
    });
    expect(manual).toMatchObject({
      identifier: "FLOW-002",
      titlePending: true,
      priority: "low",
      dueDate: "2026-12-05",
      status: "todo",
    });
    const manualRef = { threadId: manual.threadId };
    await expect.poll(() => release.has("Manual title case")).toBe(true);
    expect(await command(reviewer, issues.get, manualRef)).toMatchObject({
      identifier: manual.identifier,
      titlePending: true,
    });
    await command(reviewer, issues.update, {
      ...manualRef,
      title: "Human title",
    });
    release.get("Manual title case")?.();

    const original = await command(author, conversation.createThread, {
      channelId: project.channelId,
      body: "Attached title case",
    });
    const attachedRef = { threadId: original.id };
    const attached = await command(reviewer, issues.attach, {
      ...attachedRef,
      priority: "low",
    });
    expect(attached).toMatchObject({
      identifier: "FLOW-003",
      priority: "low",
      titlePending: true,
    });
    await expect.poll(() => release.has("Attached title case")).toBe(true);
    await command(author, issues.update, { ...attachedRef, dueDate: null });
    release.get("Attached title case")?.();
    await expect
      .poll(() => command(author, issues.get, attachedRef))
      .toMatchObject({
        title: "Generated title",
        titlePending: false,
        priority: "low",
        status: "in_progress",
        dueDate: null,
      });

    const late = await command(author, issues.create, {
      channelId: project.channelId,
      body: "# Delayed title case",
    });
    const lateRef = { threadId: late.threadId };
    await expect.poll(() => release.has("Delayed title case")).toBe(true);
    await expect
      .poll(() => command(reviewer, issues.get, lateRef), {
        timeout: 25000,
        intervals: [500, 1000],
      })
      .toMatchObject({
        title: "Delayed title case",
        titleSource: "first_line",
        titlePending: false,
      });
    release.get("Delayed title case")?.();
    await expect
      .poll(() => command(reviewer, issues.get, lateRef))
      .toMatchObject({
        title: "Generated title",
        titleSource: "generated",
        status: "todo",
        priority: "none",
      });
    expect(await command(author, issues.get, manualRef)).toMatchObject({
      title: "Human title",
      titleSource: "manual",
      titlePending: false,
      priority: "low",
      dueDate: "2026-12-05",
    });
  } finally {
    for (const resume of release.values()) resume();
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
});

test("03 IS-07 regenerates only the issue title and ignores superseded model answers", async ({
  scenario,
  members,
  browser,
  workspaceURL,
}, info) => {
  const { author, reviewer, issue, project } = scenario;
  type Reply = (title: string) => void;
  const pending: Reply[] = [];
  const provider = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: [{ id: "project-flow" }] }));
      return;
    }
    let payload = "";
    for await (const bytes of req) payload += bytes;
    const delayed = [
      "Original issue task for regeneration",
      "A private issue",
    ].some((text) => payload.includes(text));
    const title = delayed
      ? await new Promise<string>((resolve) => pending.push(resolve))
      : "Provider check";
    const content = JSON.stringify({
      title,
      priority: "high",
      status: "in_progress",
      dueDate: "2027-01-01",
    });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content } }],
      }),
    );
  });
  provider.listen(0, "127.0.0.1");
  const listening = once(provider, "listening");
  const browserSession = await browser.newContext();
  try {
    await expect
      .poll(
        async () =>
          (await command(author, issues.get, { threadId: issue.threadId }))
            .titlePending,
      )
      .toBe(false);
    await listening;
    const port = provider.address();
    if (!port || typeof port === "string")
      throw new Error("Fixture port missing");
    const { model } = await command(author, modelCommands.get, {});
    if (!model) throw new Error("Missing fixture model");
    await command(author, modelCommands.set, {
      id: model.id,
      baseUrl: `http://127.0.0.1:${port.port}/v1`,
      modelId: "project-flow",
      alias: "Delayed model",
      apiKey: randomUUID(),
    });

    const first = await command(author, issues.create, {
      channelId: project.channelId,
      body: "Original issue task for regeneration",
      priority: "low",
      status: "backlog",
      dueDate: "2026-12-05",
    });
    const ref = { threadId: first.threadId };
    const fields = {
      priority: "low",
      status: "backlog",
      dueDate: "2026-12-05",
      assigneeId: first.assigneeId,
      identifier: first.identifier,
    };
    await expect.poll(() => pending.length).toBe(1);

    const cookie = await members.cookie("reviewer");
    await browserSession.addCookies(
      cookie.split("; ").map((part) => {
        const split = part.indexOf("=");
        return {
          name: part.slice(0, split),
          value: part.slice(split + 1),
          url: workspaceURL,
        };
      }),
    );
    const page = await browserSession.newPage();
    await page.goto(`${workspaceURL}/#/thread/${first.threadId}`);
    const originalBody = page
      .locator('[data-slot="root-post"]')
      .getByText("Original issue task for regeneration", { exact: true });
    const regenerate = page.getByRole("menuitem", {
      name: "Regenerate title",
      exact: true,
    });
    await originalBody.click({ button: "right" });
    await expect(regenerate).toBeVisible();
    for (const width of [1424, 1014, 784]) {
      await page.setViewportSize({ width, height: 860 });
      await expect(regenerate).toBeVisible();
      for (const dark of [false, true]) {
        await previewDarkTokens(page, dark);
        await page.screenshot({
          path: info.outputPath(
            `regenerate-title-${width}-${dark ? "dark" : "light"}.png`,
          ),
        });
      }
      await previewDarkTokens(page, false);
    }
    const response = page.waitForResponse((r) =>
      r.url().endsWith(`/${issues.regenerateTitle.name}`),
    );
    await regenerate.click();
    expect((await response).ok()).toBe(true);

    pending[0]?.("Obsolete automatic title");
    await expect.poll(() => pending.length).toBe(2);
    expect(await command(author, issues.get, ref)).toMatchObject({
      ...fields,
      title: first.title,
      titlePending: true,
    });
    pending[1]?.("Fresh generated title");
    await expect
      .poll(() => command(reviewer, issues.get, ref))
      .toMatchObject({
        ...fields,
        title: "Fresh generated title",
        titleSource: "generated",
        titlePending: false,
      });

    await command(reviewer, conversation.leaveChannel, {
      channelId: project.channelId,
    });
    await command(reviewer, issues.regenerateTitle, ref);
    await expect.poll(() => pending.length).toBe(3);
    await command(author, issues.update, {
      ...ref,
      title: "Manual title wins",
    });
    pending[2]?.("Obsolete regeneration");

    const privateIssue = await command(author, issues.create, {
      channelId: project.channelId,
      body: "A private issue",
      title: "A manually entered private title",
      visibility: "private",
    });
    const privateRef = { threadId: privateIssue.threadId };
    expect(
      await reviewer(issues.regenerateTitle.name, privateRef),
    ).toMatchObject({ status: 404 });
    expect(
      await command(author, issues.regenerateTitle, privateRef),
    ).toMatchObject({
      title: privateIssue.title,
      titleSource: "manual",
      titlePending: true,
    });
    await expect.poll(() => pending.length).toBe(4);
    pending[3]?.("A regenerated private title");
    await expect
      .poll(() => command(author, issues.get, privateRef))
      .toMatchObject({
        title: "A regenerated private title",
        titleSource: "generated",
        titlePending: false,
      });
    expect(await command(reviewer, issues.get, ref)).toMatchObject({
      ...fields,
      title: "Manual title wins",
      titleSource: "manual",
      titlePending: false,
    });

    await page.goto(`${workspaceURL}/#/project-issues/${project.id}`);
    await page
      .locator('[data-slot="issue-groups"]')
      .getByText("Manual title wins", { exact: true })
      .click({ button: "right" });
    await expect(regenerate).toBeVisible();
  } finally {
    await browserSession.close();
    for (const reply of pending) reply("Cleanup");
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
});

test("fulfils each review request, preserves the approval on re-request and counts only visible inline replies", async ({
  scenario,
}) => {
  const {
    author,
    reviewer,
    identities,
    issue,
    repository,
    checkout,
    runLocal,
  } = scenario;
  const { branch } = await command(author, issues.branch, {
    threadId: issue.threadId,
  });
  if (!branch) throw Error("Expected an issue branch");
  await checkout(issue.identifier, branch);
  await writeFile(join(repository.worktree, selectedPath), selectedContent);
  await runLocal("local.commitAndPush", {
    branch,
    paths: [selectedPath],
    message: "Review release notes",
  });
  const pullId = randomUUID();
  await command(author, pulls.create, {
    id: pullId,
    issueId: issue.threadId,
    body: "Review release notes",
    draft: true,
  });
  const { headSha } = pulls.get.output.parse(await command(author, pulls.change, {
    pullId,
    action: "ready",
  }));
  const target = { pullId, memberId: identities.reviewer };
  const timeline = (session: Session) =>
    command(session, reviewDetails.timeline, { pullId });
  const assertState = async (requested: boolean, requests: number) => {
    const pending = requested ? ["flow-reviewer"] : [];
    expect((await command(reviewer, pulls.get, { pullId })).reviewers).toEqual(
      pending,
    );
    expect(
      (await command(reviewer, pulls.list, { section: "toReview" })).pulls.find(
        (p) => p.threadId === pullId,
      )?.reviewers,
    ).toEqual(pending);
    const activity = (await timeline(author)).activities.filter(
      (e) => e.kind === "review_requested",
    );
    expect(new Set(activity.map((e) => e.id)).size).toBe(requests);
    expect(
      activity.every(
        (e) =>
          e.actorId === identities.author &&
          e.reviewerLogin === "flow-reviewer",
      ),
    ).toBe(true);
  };
  await command(author, pulls.reviewers, target);
  await assertState(true, 1);
  const comment = {
    pullId,
    headSha,
    id: randomUUID(),
    verdict: "comment" as const,
    body: "One question",
    comments: [
      {
        path: selectedPath,
        line: 1,
        side: "RIGHT" as const,
        body: "Which release?",
      },
    ],
  };
  await command(reviewer, pulls.review, comment);
  await assertState(false, 1);
  const [inline] = (await timeline(author)).comments;
  if (!inline) throw Error("Missing inline review");
  expect(inline.replyCount).toBe(0);
  const parent = { parentThreadId: inline.threadId };
  await command(author, conversation.createThread, {
    ...parent,
    body: "Public answer",
  });
  await command(reviewer, conversation.createThread, {
    ...parent,
    body: "Private note",
    visibility: "private",
  });
  const deleted = await command(reviewer, conversation.createThread, {
    ...parent,
    body: "Removed answer",
  });
  await command(reviewer, conversation.deleteThread, { threadId: deleted.id });
  expect((await timeline(author)).comments[0]?.replyCount).toBe(1);
  expect((await timeline(reviewer)).comments[0]?.replyCount).toBe(2);
  await command(author, pulls.reviewers, target);
  await command(reviewer, pulls.review, comment);
  await assertState(true, 2);
  const approval = {
    pullId,
    headSha,
    id: randomUUID(),
    verdict: "approve" as const,
    body: "Looks good",
  };
  await command(reviewer, pulls.review, approval);
  await assertState(false, 2);
  await command(author, pulls.reviewers, target);
  await command(reviewer, pulls.refresh, { pullId });
  await command(reviewer, pulls.review, approval);
  await assertState(true, 3);
  const detail = await timeline(reviewer);
  expect(detail.reviews.map((r) => r.verdict)).toEqual(["comment", "approve"]);
  expect(
    detail.activities.filter((e) => e.kind === "review_request_removed"),
  ).toHaveLength(0);
  await command(author, pulls.reviewers, { ...target, remove: true });
  await assertState(false, 3);
  expect(
    (await timeline(reviewer)).activities.filter(
      (e) => e.kind === "review_request_removed",
    ),
  ).toHaveLength(1);
});

test("queues a private Issue under its original account, hides its assignment and preserves edits on retransmission", async ({
  scenario,
}) => {
  const { author, reviewer, identities, project } = scenario;
  const id = randomUUID(),
    thread = { threadId: id };
  const input = {
    id,
    channelId: project.channelId,
    body: "Prepare a private release",
    title: "Private release",
    priority: "low",
    status: "todo",
    visibility: "private",
    expectedMemberId: identities.author,
  };
  expect((await reviewer(issues.create.name, input)).status).toBe(403);
  expect(
    (
      await author(issues.create.name, {
        ...input,
        expectedWorkspaceId: randomUUID(),
      })
    ).status,
  ).toBe(403);
  const [first, retry] = await Promise.all([
    command(author, issues.create, input),
    command(author, issues.create, input),
  ]);
  expect(first.identifier).toBe(retry.identifier);
  expect(first.assigneeId).toBe(identities.author);
  expect(
    (await command(author, conversation.getThread, thread)).thread.isPrivate,
  ).toBe(true);
  await command(author, issues.update, {
    ...thread,
    assigneeId: identities.reviewer,
    priority: "high",
  });
  expect(await command(author, issues.create, input)).toMatchObject({
    threadId: id,
    assigneeId: identities.reviewer,
    priority: "high",
  });
  const mine = () =>
    command(reviewer, issues.list, { projectId: project.id, mine: true });
  expect((await mine()).issues.some((i) => i.threadId === id)).toBe(false);
  expect((await reviewer(issues.get.name, thread)).status).toBe(404);
  expect((await reviewer(conversation.getThread.name, thread)).status).toBe(
    404,
  );
  expect(
    (
      await command(reviewer, issues.list, { projectId: project.id })
    ).issues.some((i) => i.threadId === id),
  ).toBe(false);
  expect(
    (await command(reviewer, conversation.notifications, {})).filter(
      (n) => n.thread.id === id,
    ),
  ).toHaveLength(0);
  const visible = await command(author, conversation.publishThread, {
    ...thread,
    scope: "thread_only",
  });
  expect(visible.isPrivate).toBe(false);
  expect((await mine()).issues.map((i) => i.threadId)).toContain(id);
  expect(await command(reviewer, issues.get, thread)).toMatchObject({
    identifier: first.identifier,
    priority: "high",
  });
});

test("Completed checks required statuses, protection and current access at preview and at merge", async ({
  scenario,
}) => {
  const { author, reviewer, github, issue, repository, checkout, runLocal } =
    scenario;
  const threadId = issue.threadId,
    { branch } = await command(author, issues.branch, { threadId });
  if (!branch) throw Error("Expected an issue branch");
  await checkout(issue.identifier, branch);
  await writeFile(join(repository.worktree, selectedPath), selectedContent);
  await runLocal("local.commitAndPush", {
    branch,
    paths: [selectedPath],
    message: "Test completion policy",
  });
  const pullId = randomUUID();
  const { headSha } = await command(author, pulls.create, {
    id: pullId,
    issueId: threadId,
    body: "Completion checks",
    draft: true,
  });
  const complete = {
    requestId: randomUUID(),
    threadId,
    status: "completed",
    confirmMerges: [{ pullId, headSha }],
  };
  const p = github.protection;
  const blocked = async (message: string) => {
    for (const who of [author, reviewer]) {
      for (const response of [
        await who(issues.completion.name, { threadId }),
        await who(issues.update.name, complete),
      ])
        expect(response).toMatchObject({
          status: 409,
          value: { error: { code: "not_mergeable", message } },
        });
    }
    expect(github.changes.filter((c) => c.action === "merge")).toHaveLength(0);
  };
  p.installed = false;
  await blocked("GitHub can't access " + repositoryName);
  p.installed = true;
  await blocked("Pull request is still a draft");
  await command(author, pulls.change, { pullId, action: "ready" });
  p.mergeStateStatus = "BLOCKED";
  p.reviewDecision = "REVIEW_REQUIRED";
  p.pages = [
    [
      {
        __typename: "CheckRun",
        isRequired: true,
        status: "QUEUED",
        conclusion: null,
      },
    ],
    [{ __typename: "StatusContext", isRequired: true, state: "FAILURE" }],
  ];
  github.externalReview(1001, "external-reviewer", "CHANGES_REQUESTED");
  await blocked("Changes requested in review");
  github.externalReview(1001, "external-reviewer", "APPROVED");
  await blocked("Checks are failing");
  p.pages.pop();
  await blocked("Checks are running");
  p.pages = [
    [
      {
        __typename: "CheckRun",
        isRequired: false,
        status: "COMPLETED",
        conclusion: "FAILURE",
      },
    ],
  ];
  await blocked("Review required");
  p.reviewDecision = null;
  await blocked("Blocked by branch protection");
  p.mergeStateStatus = "UNSTABLE";
  expect(
    (await command(reviewer, issues.completion, { threadId })).pulls,
  ).toMatchObject([{ pullId, headSha }]);
  p.canWrite.reviewer = false;
  expect(await reviewer(issues.update.name, complete)).toMatchObject({
    status: 403,
    value: { error: { code: "forbidden" } },
  });
  expect(github.changes.filter((c) => c.action === "merge")).toHaveLength(0);
  expect((await command(author, issues.get, { threadId })).status).not.toBe(
    "completed",
  );
  p.canWrite.reviewer = true;
  github.head(await repository.ref(baseBranch));
  p.mergeStateStatus = "BLOCKED";
  expect(await reviewer(issues.update.name, complete)).toMatchObject({
    status: 409,
    value: { error: { code: "pull_request_changed" } },
  });
  github.head(headSha);
  p.mergeStateStatus = "UNSTABLE";
  expect(
    await reviewer(issues.update.name, {
      ...complete,
      confirmMerges: [{ pullId, headSha, expectedDataVersion: 1 }],
    }),
  ).toMatchObject({
    status: 409,
    value: { error: { code: "pull_request_changed" } },
  });
  github.failNextMerge();
  expect(await reviewer(issues.update.name, complete)).toMatchObject({
    status: 502,
    value: {
      error: { code: "github_unreachable", message: "Couldn't reach GitHub" },
    },
  });
  expect((await command(author, issues.get, { threadId })).status).not.toBe(
    "completed",
  );
  await writeFile(
    join(repository.worktree, selectedPath),
    "Revised release notes.\n",
  );
  await runLocal("local.commitAndPush", {
    branch,
    paths: [selectedPath],
    message: "Change reviewed head",
  });
  const nextSha = await repository.ref(branch);
  github.head(nextSha);
  expect(await reviewer(issues.update.name, complete)).toMatchObject({
    status: 409,
    value: { error: { code: "pull_request_changed" } },
  });
  const reconfirmed = {
    ...complete,
    requestId: randomUUID(),
    confirmMerges: [{ pullId, headSha: nextSha }],
  };
  const gate = new EventEmitter(),
    entered = once(gate, "entered");
  github.beforeMerge(async () => {
    gate.emit("entered");
    await once(gate, "release");
  });
  const winning = command(reviewer, issues.update, reconfirmed);
  await entered;
  try {
    for (const member of [author, reviewer])
      expect(
        await command(member, issues.merging, { threadIds: [threadId] }),
      ).toEqual({ threadIds: [threadId] });
  } finally {
    gate.emit("release");
  }
  const success = await winning;
  expect(github.failures).toEqual([]);
  expect(success.status).toBe("completed");
  expect((await command(author, pulls.get, { pullId })).state).toBe("merged");
  const history = await command(author, reviewDetails.timeline, { pullId });
  expect(history.activities).toContainEqual(
    expect.objectContaining({
      kind: "merged",
      byIssueStatus: true,
      actorId: scenario.identities.reviewer,
    }),
  );

  await command(author, issues.update, { threadId, status: "todo" });
  expect(await command(reviewer, issues.update, reconfirmed)).toEqual(success);
  expect((await command(author, issues.get, { threadId })).status).toBe("todo");
  expect((await author(issues.update.name, reconfirmed)).status).toBe(409);
  expect(
    await command(reviewer, issues.merging, { threadIds: [threadId] }),
  ).toEqual({ threadIds: [] });
  expect(github.changes.filter((c) => c.action === "merge")).toHaveLength(1);
});

async function openCompletion(scenario: Awaited<ReturnType<typeof setup>>) {
  const { author, issue, repository, checkout, runLocal } = scenario;
  const threadId = issue.threadId,
    { branch } = await command(author, issues.branch, { threadId });
  if (!branch) throw Error("Expected an issue branch");
  await checkout(issue.identifier, branch);
  await writeFile(join(repository.worktree, selectedPath), selectedContent);
  await runLocal("local.commitAndPush", {
    branch,
    paths: [selectedPath],
    message: "Complete from the issue",
  });
  const pullId = randomUUID();
  const { headSha } = await command(author, pulls.create, {
    id: pullId,
    issueId: threadId,
    body: "Completion retry",
    draft: false,
  });
  return {
    pullId,
    headSha,
    complete: {
      requestId: randomUUID(),
      threadId,
      status: "completed",
      confirmMerges: [{ pullId, headSha }],
    },
  };
}

/** Pushes another commit to the issue branch that `openCompletion` checked out. */
async function pushSecondCommit(
  scenario: Awaited<ReturnType<typeof setup>>,
  threadId: string,
) {
  const { author, repository, runLocal } = scenario;
  const { branch } = await command(author, issues.branch, { threadId });
  if (!branch) throw Error("Expected an issue branch");
  await writeFile(join(repository.worktree, selectedPath), "Second change.\n");
  await runLocal("local.commitAndPush", {
    branch,
    paths: [selectedPath],
    message: "Second change",
  });
  return { branch, sha: await repository.ref(branch) };
}

test("a completion retry confirms its own merge after a sync marked the PR merged", async ({
  scenario,
}) => {
  const { author, reviewer, github } = scenario;
  const { pullId, complete } = await openCompletion(scenario);
  const threadId = complete.threadId;
  // GitHub merges, then the follow-up read fails and the command rolls back.
  github.beforeMerge(async () => github.failNextPullRead());
  expect((await reviewer(issues.update.name, complete)).status).toBe(502);
  github.beforeMerge();
  expect(github.mergeCalls).toBe(1);
  expect((await command(author, pulls.get, { pullId })).state).not.toBe(
    "merged",
  );
  // A sync records the merge before the member retries.
  await command(author, pulls.refresh, { pullId });
  expect((await command(author, pulls.get, { pullId })).state).toBe("merged");
  // Only a resend of the request that merged it accepts the merge.
  expect(
    await reviewer(issues.update.name, {
      ...complete,
      requestId: randomUUID(),
    }),
  ).toMatchObject({
    status: 409,
    value: { error: { code: "pull_request_changed" } },
  });
  const retried = await command(reviewer, issues.update, complete);
  expect(retried.status).toBe("completed");
  expect(github.mergeCalls).toBe(1);
  // Another member did not merge it, so the same confirmation is rejected.
  expect(
    await author(issues.update.name, { ...complete, requestId: randomUUID() }),
  ).toMatchObject({
    status: 409,
    value: { error: { code: "pull_request_changed" } },
  });
  expect((await command(author, issues.get, { threadId })).status).toBe(
    "completed",
  );
  expect(github.failures).toEqual([]);
});

test("an Issue completion stores the merge base of the head it merged", async ({
  scenario,
}) => {
  const { reviewer, github, repository } = scenario;
  const base = await repository.ref(baseBranch);
  // The open PR's merge base lookup fails, so none is stored.
  github.failNextMergeBase();
  const { pullId, complete } = await openCompletion(scenario);
  expect((await command(reviewer, issues.update, complete)).status).toBe(
    "completed",
  );
  expect(await command(reviewer, pulls.files, { pullId })).toMatchObject({
    mergeBaseSha: base,
  });
  expect(github.failures).toEqual([]);
});

test("files reuse an open PR's merge base only for the synced head and base", async ({
  scenario,
}) => {
  const { author, github, repository } = scenario;
  const main = await repository.ref(baseBranch);
  const { pullId, headSha: first, complete } = await openCompletion(scenario);
  const readFiles = () => command(author, pulls.files, { pullId });
  const expectCached = async (sha: string) => {
    const before = github.mergeBaseReads;
    expect((await readFiles()).mergeBaseSha).toBe(sha);
    expect(github.mergeBaseReads).toBe(before);
  };
  const expectLive = async (sha?: string) => {
    const before = github.mergeBaseReads;
    expect((await readFiles()).mergeBaseSha).toBe(sha);
    expect(github.mergeBaseReads).toBe(before + 1);
  };
  await command(author, pulls.refresh, { pullId });
  await expectCached(main);

  github.head((await pushSecondCommit(scenario, complete.threadId)).sha);
  // A stale stored value cannot stand in for a failed compare of a new pair.
  github.failNextMergeBase();
  await expectLive();
  await expectLive(main);
  const syncAndExpectCached = async (sha: string) => {
    await command(author, pulls.refresh, { pullId });
    await expectCached(sha);
  };
  await syncAndExpectCached(main);
  // GitHub's Edit changes the base to a branch at the PR's first commit.
  await git(repository.bare, "update-ref", "refs/heads/release", first);
  github.retarget("release");
  await expectLive(first);
  await syncAndExpectCached(first);
  github.retarget(baseBranch);
  await syncAndExpectCached(main);
  // The base branch itself advances to the PR's first commit.
  await git(repository.bare, "update-ref", `refs/heads/${baseBranch}`, first);
  await expectLive(first);
  await syncAndExpectCached(first);
  // Even on a cache hit, a move between the two snapshots invalidates the diff.
  await git(repository.bare, "update-ref", "refs/heads/previous", main);
  github.afterFileRead(() => github.retarget("previous"));
  const before = github.mergeBaseReads;
  expect(await author(pulls.files.name, { pullId })).toMatchObject({
    status: 409,
    value: { error: { code: "head_changed" } },
  });
  expect(github.mergeBaseReads).toBe(before);
  expect(github.failures).toEqual([]);
});

test("a completion resend merges only the PRs its failed attempt left open", async ({
  scenario,
}) => {
  const { author, reviewer, github, repository } = scenario;
  const { headSha: first, complete } = await openCompletion(scenario);
  const threadId = complete.threadId;
  // GitHub allows a second open PR from the branch once the first targets
  // another base.
  await git(
    repository.bare,
    "update-ref",
    "refs/heads/release",
    await repository.ref(baseBranch),
  );
  github.retarget("release");
  const { branch, sha: second } = await pushSecondCommit(scenario, threadId);
  const number = await github.openPull("reviewer", branch);
  await expect
    .poll(
      async () =>
        (await command(author, pulls.list, {})).pulls.some(
          (pr) => pr.number === number,
        ),
      { timeout: 45000, intervals: [500] },
    )
    .toBe(true);
  const { pulls: open } = await command(reviewer, issues.completion, {
    threadId,
  });
  expect(open.map((pr) => pr.headSha)).toEqual([first, second]);
  const confirmed = {
    ...complete,
    confirmMerges: open.map(({ pullId, headSha, expectedDataVersion }) => ({
      pullId,
      headSha,
      expectedDataVersion,
    })),
  };
  const merged = () =>
    github.changes
      .filter((change) => change.action === "merge")
      .map((change) => change.input.sha);
  // The first PR merges on GitHub, then the second merge fails.
  github.beforeMerge(async () => github.failNextMerge());
  expect(await reviewer(issues.update.name, confirmed)).toMatchObject({
    status: 502,
    value: { error: { code: "github_unreachable" } },
  });
  github.beforeMerge();
  expect(github.mergeCalls).toBe(2);
  expect(merged()).toEqual([first]);
  expect((await command(author, issues.get, { threadId })).status).not.toBe(
    "completed",
  );
  // The resend accepts its own merge and merges only the PR left open.
  expect((await command(reviewer, issues.update, confirmed)).status).toBe(
    "completed",
  );
  expect(github.mergeCalls).toBe(3);
  expect(merged()).toEqual([first, second]);
  for (const { pullId } of open)
    expect((await command(author, pulls.get, { pullId })).state).toBe("merged");
  expect(github.failures).toEqual([]);
});

test("preserves mixed-head draft anchors and distinguishes moved, outdated and unresolved inline comments", async ({
  scenario,
}) => {
  const { author, reviewer, github, issue, repository, checkout, runLocal } =
    scenario;
  const { branch } = await command(author, issues.branch, {
    threadId: issue.threadId,
  });
  if (!branch) throw Error("Expected an issue branch");
  await checkout(issue.identifier, branch);
  const change = async (content: string) => {
    await writeFile(join(repository.worktree, selectedPath), content);
    await runLocal("local.commitAndPush", {
      branch,
      paths: [selectedPath],
      message: "Change release notes",
    });
    return repository.ref(branch);
  };
  const original = await change(selectedContent);
  const pullId = randomUUID();
  await command(author, pulls.create, {
    id: pullId,
    issueId: issue.threadId,
    body: "Review two revisions",
    draft: true,
  });
  const current = await change("Different text at the original line.\n");
  github.head(current);
  const previous = {
    headSha: original,
    path: selectedPath,
    side: "RIGHT",
    line: 1,
    hunk: "+Ready for review.",
    body: "Original note",
    diffPosition: 2,
  };
  const input = {
    id: randomUUID(),
    pullId,
    headSha: current,
    verdict: "comment",
    body: "Review both revisions",
    comments: [
      previous,
      {
        ...previous,
        headSha: current,
        hunk: "+Different text at the original line.",
        body: "Current note",
      },
    ],
  };
  const timeline = (who: Session) =>
    command(who, reviewDetails.timeline, { pullId });
  const failure = await reviewer(pulls.review.name, {
    ...input,
    comments: [{ ...previous, diffPosition: 99 }, input.comments[1]],
  });
  expect(failure).toMatchObject({
    status: 409,
    value: {
      error: {
        code: "inline_anchor_rejected",
        message: "Position is outside the original diff",
      },
    },
  });
  expect((await timeline(author)).reviews).toHaveLength(0);
  expect(github.inline).toHaveLength(0);
  await command(reviewer, pulls.review, input);
  await command(reviewer, pulls.review, input);
  expect(github.changes.filter((c) => c.action === "review")).toHaveLength(1);
  const old = github.inline.find((row) => row.original_commit_id === original);
  const fresh = github.inline.find((row) => row.original_commit_id === current);
  if (!old || !fresh) throw Error("Missing remote inline comment");
  expect(old.reviewId).toBe(fresh.reviewId);
  expect(old.id).not.toBe(old.reviewId);
  fresh.line = 4;
  for (const who of [author, reviewer]) {
    const result = await timeline(who);
    expect(result.comments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          githubCommentId: String(old.id),
          headSha: original,
          originalHunk: previous.hunk,
          positionHeadSha: current,
          position: null,
        }),
        expect.objectContaining({
          githubCommentId: String(fresh.id),
          headSha: current,
          line: 1,
          position: {
            headSha: current,
            line: 4,
            side: "RIGHT",
            path: selectedPath,
          },
        }),
      ]),
    );
  }
  github.inline.splice(github.inline.indexOf(old), 1);
  const unresolved = (await timeline(author)).comments.find(
    (row) => row.githubCommentId === String(old.id),
  );
  expect(unresolved).toBeDefined();
  expect(unresolved).not.toHaveProperty("position");
  expect(unresolved).not.toHaveProperty("positionHeadSha");
});

for (const mode of [
  "manual",
  "automatic",
  "push during cleanup",
  "remote rejection",
  "protected",
  "new default",
  "fork",
] as const) {
  test(`merged Issue branch cleanup: ${mode}`, async ({ scenario }) => {
    const { author, reviewer, github, issue, repository, checkout, runLocal } =
      scenario;
    const threadId = issue.threadId;
    const { branch } = await command(author, issues.branch, { threadId });
    if (!branch) throw Error("Expected an Issue branch");
    await checkout(issue.identifier, branch);
    await writeFile(join(repository.worktree, selectedPath), selectedContent);
    await runLocal("local.commitAndPush", {
      branch,
      paths: [selectedPath],
      message: "Change release notes",
    });
    const pullId = randomUUID();
    await command(author, pulls.create, {
      id: pullId,
      issueId: threadId,
      body: "Branch cleanup",
      draft: true,
    });
    const { headSha } = pulls.get.output.parse(await command(author, pulls.change, {
      pullId,
      action: "ready",
    }));
    const cleanup = github.branchCleanup;
    cleanup.automatic = mode === "automatic";
    cleanup.reject = mode === "remote rejection";
    cleanup.protected = mode === "protected";
    if (mode === "new default") cleanup.defaultBranch = branch;
    if (mode === "fork") cleanup.headRepositoryId = 704;
    let expectedTip = headSha;
    if (mode === "push during cleanup")
      cleanup.beforeDelete = async () => {
        await writeFile(
          join(repository.worktree, selectedPath),
          "New work after the merge.\n",
        );
        await runLocal("local.commitAndPush", {
          branch,
          paths: [selectedPath],
          message: "Start another release",
        });
        expectedTip = await repository.ref(branch);
        expect(expectedTip).not.toBe(headSha);
      };
    if (mode === "manual") {
      await github.mergeExternally();
      // The poller and the public Refresh command use the same refreshPull.
      await command(reviewer, pulls.refresh, { pullId });
    } else if (mode === "remote rejection") {
      github.treeSync.failNext = true;
      await command(author, issues.update, {
        threadId,
        status: "completed",
        confirmMerges: [{ pullId, headSha }],
      });
    } else {
      await command(author, pulls.merge, { pullId, headSha });
    }
    expect((await command(reviewer, pulls.get, { pullId })).state).toBe(
      "merged",
    );
    expect((await command(reviewer, issues.get, { threadId })).status).toBe(
      "completed",
    );
    expect(await repository.ref(baseBranch)).toBeTruthy();
    if (mode === "remote rejection") {
      expect(github.treeSync.comparisons).toBe(1);
      await command(reviewer, fileCommands.listTree, {
        projectId: scenario.project.id,
      });
      expect(github.treeSync.comparisons).toBe(2);
    }
    const attempts = [
      "manual",
      "push during cleanup",
      "remote rejection",
    ].includes(mode)
      ? 1
      : 0;
    expect(cleanup.attempts).toBe(attempts);
    if (mode === "automatic" || mode === "manual") {
      expect(await repository.ref(branch).catch(() => null)).toBeNull();
      // Recreate even at the identical SHA. Replaying the old merge must leave it alone.
      await git(repository.bare, "update-ref", `refs/heads/${branch}`, headSha);
    }
    await command(author, pulls.refresh, { pullId });
    await command(reviewer, pulls.refresh, { pullId });
    expect(await repository.ref(branch)).toBe(expectedTip);
    expect(cleanup.attempts).toBe(attempts);
    const timeline = await command(author, reviewDetails.timeline, { pullId });
    expect(
      timeline.activities.filter((row) => row.kind === "merged"),
    ).toHaveLength(1);
    expect(github.failures).toEqual([]);
  });
}

for (const origin of ["Issue completion", "external GitHub"] as const) {
  test(`recovers commit history after a merged compare failure: ${origin}`, async ({
    scenario,
  }) => {
    const { author, reviewer, github, issue, repository, checkout, runLocal } =
      scenario;
    const threadId = issue.threadId,
      { branch } = await command(author, issues.branch, { threadId });
    if (!branch) throw Error("Expected Issue branch");
    await checkout(issue.identifier, branch);
    async function push(body: string) {
      await writeFile(join(repository.worktree, selectedPath), body);
      await runLocal("local.commitAndPush", {
        branch,
        paths: [selectedPath],
        message: "Revise release notes",
      });
    }
    await push(selectedContent);
    const pullId = randomUUID();
    await command(author, pulls.create, {
      id: pullId,
      issueId: threadId,
      body: "Compare recovery",
      draft: true,
    });
    await command(author, pulls.change, { pullId, action: "ready" });
    await push("First follow-up.\n");
    const middleSha = await repository.ref(branch);
    await push("Release notes including both follow-ups.\n");
    const headSha = await repository.ref(branch);
    github.head(headSha);
    const input = {
      requestId: randomUUID(),
      threadId,
      status: "completed",
      confirmMerges: [{ pullId, headSha }],
    };
    const history = async () =>
      (await command(author, reviewDetails.timeline, { pullId })).activities;
    const expectMerge = async () => {
      const merged = (await history()).filter((row) => row.kind === "merged");
      expect(merged).toHaveLength(1);
      expect(merged[0]?.actorId).toBe(scenario.identities.reviewer);
      expect(merged[0]?.byIssueStatus === true).toBe(
        origin === "Issue completion",
      );
    };
    const expectedCalls = origin === "Issue completion" ? 1 : 0;
    let originalReceipt: typeof issue | undefined;
    github.failNextMergedCompare();
    if (origin === "Issue completion") {
      originalReceipt = await command(reviewer, issues.update, input);
      expect(originalReceipt.status).toBe("completed");
      expect(await command(reviewer, issues.update, input)).toEqual(
        originalReceipt,
      );
      expect((await author(issues.update.name, input)).status).toBe(409);
      const otherIssue = await command(author, issues.create, {
        channelId: scenario.project.channelId,
        title: "Another release",
        body: "Track the next release separately.",
      });
      for (const other of [
        { threadId: otherIssue.threadId },
        { requestId: randomUUID() },
      ]) {
        expect(
          (await reviewer(issues.update.name, { ...input, ...other })).status,
        ).toBe(409);
      }
      for (const other of [
        { pullId, headSha: middleSha },
        { pullId, headSha, expectedDataVersion: 1 },
        { pullId: randomUUID(), headSha },
      ]) {
        expect(
          (
            await reviewer(issues.update.name, {
              ...input,
              confirmMerges: [other],
            })
          ).status,
        ).toBe(409);
      }
    } else {
      // The same member had a valid preview but merged on GitHub instead.
      expect(
        (await command(reviewer, issues.completion, { threadId })).pulls,
      ).toMatchObject([{ pullId, headSha }]);
      await github.mergeExternally();
      expect((await reviewer(issues.update.name, input)).status).toBe(409);
      await command(author, pulls.refresh, { pullId });
    }
    const completed = await command(author, issues.get, { threadId });
    expect(completed.status).toBe("completed");
    expect((await command(author, pulls.get, { pullId })).state).toBe("merged");
    await expectMerge();
    const commits = async () =>
      (await history())
        .filter((row) => row.kind === "commit")
        .map((row) => row.headSha);
    expect(await commits()).not.toContain(headSha);
    // Read-only timeline queries do not refresh PRs. The real 30s scheduler
    // must recover the entire unrecorded range, even though the PR is merged.
    await expect
      .poll(commits, { timeout: 45000, intervals: [1000] })
      .toEqual(expect.arrayContaining([middleSha, headSha]));
    await command(author, pulls.refresh, { pullId });
    const restored = await commits();
    for (const sha of [middleSha, headSha])
      expect(restored.filter((commit) => commit === sha)).toHaveLength(1);
    await expectMerge();
    expect(github.mergeCalls).toBe(expectedCalls);
    if (origin === "Issue completion") {
      await command(author, issues.update, { threadId, status: "todo" });
      expect(await command(reviewer, issues.update, input)).toEqual(
        originalReceipt,
      );
      expect((await command(author, issues.get, { threadId })).status).toBe(
        "todo",
      );
      await command(author, projects.changeMember, {
        projectId: scenario.project.id,
        userId: scenario.identities.reviewer,
        role: null,
      });
      expect((await reviewer(issues.update.name, input)).status).toBe(404);
    } else expect((await reviewer(issues.update.name, input)).status).toBe(409);
    expect(github.mergeCalls).toBe(expectedCalls);
    expect(github.failures).toEqual([]);
  });
}

test("a default-branch push moves a private file thread and notifies each project reader once", async ({
  scenario,
  workspaceURL,
  members,
}) => {
  const { author, reviewer, project, repository, github } = scenario;
  const projectId = project.id;
  const original = { projectId, path: selectedPath },
    renamed = { projectId, path: "handoff notes.md" };
  const { channelId } = await command(
    author,
    fileCommentCommands.ensure,
    original,
  );
  const post = await command(author, conversation.createThread, {
    channelId,
    file: original,
    fileAnchor: { quote: "Release notes", prefix: "", suffix: ".", line: 1 },
    body: "Keep the source discussion private.",
    visibility: "private",
  });
  const sockets: WebSocket[] = [];
  async function listen(who: "author" | "reviewer") {
    const url = new URL("/api/events?after=0", workspaceURL);
    url.protocol = "ws:";
    const socket = new WebSocket(url, {
      headers: { cookie: await members.cookie(who) },
    });
    sockets.push(socket);
    const events: { type: string; payload: unknown }[] = [];
    socket.on("message", (raw) => {
      const event: unknown = JSON.parse(raw.toString());
      if (
        !event ||
        typeof event !== "object" ||
        !("type" in event) ||
        !("payload" in event)
      )
        return;
      if (
        event.type === "file.treeChanged" ||
        event.type === "fileChannel.pathChanged"
      )
        events.push({ type: event.type, payload: event.payload });
    });
    await once(socket, "open");
    return events;
  }
  try {
    const mine = await listen("author"),
      theirs = await listen("reviewer");
    await rename(
      join(repository.worktree, selectedPath),
      join(repository.worktree, renamed.path),
    );
    await writeFile(
      join(repository.worktree, excludedPath),
      "A change on the default branch.\n",
    );
    await git(repository.worktree, "add", "-A");
    await git(
      repository.worktree,
      "commit",
      "-m",
      "Rename release notes on main",
    );
    await git(repository.worktree, "push", repository.bare, baseBranch);
    const commitSha = await repository.ref(baseBranch);
    github.treeSync.failNext = true;
    expect(
      (await reviewer(fileCommands.listTree.name, { projectId })).status,
    ).toBe(502);
    expect(
      (await command(author, fileCommentCommands.get, original)).channelId,
    ).toBe(channelId);
    const change = {
      type: "file.treeChanged",
      payload: {
        projectId,
        commitSha,
        paths: [selectedPath, renamed.path, excludedPath].sort(),
      },
    };
    const move = {
      type: "fileChannel.pathChanged",
      payload: {
        projectId,
        channelId,
        oldPath: selectedPath,
        newPath: renamed.path,
      },
    };
    // Do not refresh the tree until the real 30s poll publishes the change.
    await expect
      .poll(() => [mine, theirs], { timeout: 45000, intervals: [500] })
      .toEqual([[move, change], [change]]);
    expect(mine).toEqual([move, change]);
    expect(
      (await command(reviewer, fileCommentCommands.get, renamed)).channelId,
    ).toBeNull();
    const moved = await command(author, fileCommentCommands.get, renamed);
    expect(moved.channelId).toBe(channelId);
    expect(moved.anchors.map((anchor) => anchor.threadId)).toEqual([post.id]);
    expect(
      (await command(author, fileCommentCommands.get, original)).channelId,
    ).toBeNull();
    for (const member of [author, reviewer]) {
      expect(
        (await command(member, fileCommands.listTree, { projectId })).paths,
      ).toEqual([renamed.path, excludedPath].sort());
      expect(
        (
          await command(member, fileCommands.read, {
            projectId,
            path: excludedPath,
          })
        ).content,
      ).toBe("A change on the default branch.\n");
    }
    expect(github.treeSync.comparisons).toBe(2);
    expect(mine).toEqual([move, change]);
    expect(theirs).toEqual([change]);
    expect(github.failures).toEqual([]);
  } finally {
    for (const socket of sockets) socket.terminate();
  }
});

test("a rename with edits outside the first 300 files keeps its original thread", async ({
  scenario,
}) => {
  const { author, reviewer, project, repository, github } = scenario;
  const projectId = project.id,
    before = { projectId, path: selectedPath },
    after = { projectId, path: "zz renamed.md" };
  const originalSha = await repository.ref(baseBranch);
  const { channelId } = await command(
    author,
    fileCommentCommands.ensure,
    before,
  );
  await command(author, conversation.createThread, {
    channelId,
    file: before,
    body: "Original file discussion",
    fileAnchor: { quote: "Release notes", prefix: "", suffix: ".", line: 1 },
  });
  await rename(
    join(repository.worktree, before.path),
    join(repository.worktree, after.path),
  );
  await writeFile(
    join(repository.worktree, after.path),
    "Release notes.\nOK.\n",
  );
  for (let i = 0; i < 301; i++)
    await writeFile(join(repository.worktree, `new-${i}.md`), `File ${i}\n`);
  await git(repository.worktree, "add", "-A");
  await git(
    repository.worktree,
    "commit",
    "-m",
    "Large change with an edited rename",
  );
  await git(repository.worktree, "push", repository.bare, baseBranch);
  const tree = await command(reviewer, fileCommands.listTree, { projectId });
  expect(tree.paths).toHaveLength(303);
  expect(
    (await command(reviewer, fileCommentCommands.get, after)).channelId,
  ).toBe(channelId);
  expect(
    (await command(author, fileCommentCommands.get, before)).channelId,
  ).toBeNull();
  expect(github.treeSync.comparisons).toBe(1);
  // Replace the default ref with a different line of history. The move must
  // follow the shared source across both renames, then back across a rewind.
  await git(repository.worktree, "switch", "-c", "replacement", originalSha);
  const replacement = { projectId, path: "alternative.md" };
  await rename(
    join(repository.worktree, before.path),
    join(repository.worktree, replacement.path),
  );
  await git(repository.worktree, "add", "-A");
  await git(repository.worktree, "commit", "-m", "Rename on alternate history");
  await git(
    repository.worktree,
    "push",
    "--force",
    repository.bare,
    "HEAD:refs/heads/" + baseBranch,
  );
  expect(
    (await command(author, fileCommands.listTree, { projectId })).paths,
  ).toEqual([replacement.path, excludedPath].sort());
  expect(
    (await command(reviewer, fileCommentCommands.get, replacement)).channelId,
  ).toBe(channelId);
  await git(
    repository.worktree,
    "push",
    "--force",
    repository.bare,
    originalSha + ":refs/heads/" + baseBranch,
  );
  await command(reviewer, fileCommands.listTree, { projectId });
  expect(
    (await command(reviewer, fileCommentCommands.get, before)).channelId,
  ).toBe(channelId);
  expect(github.failures).toEqual([]);
});

async function pushIssueBranch(
  scenario: Awaited<ReturnType<typeof setup>>,
  threadId: string,
) {
  const { author, checkout, runLocal, repository } = scenario;
  const { branch, identifier } = await command(author, issues.branch, {
    threadId,
  });
  if (!branch) throw Error("Issue branch was not assigned");
  await checkout(identifier, branch);
  await writeFile(
    join(repository.worktree, selectedPath),
    "Release changes for " + identifier + "\n",
  );
  await runLocal("local.commitAndPush", {
    branch,
    paths: [selectedPath],
    message: "Prepare " + identifier,
  });
  return branch;
}

test("discovers matching external PR replies across pages and preserves private parents and publications", async ({
  scenario,
}) => {
  test.setTimeout(145000);
  const { author, reviewer, issue, project, github, identities, repository } =
    scenario;
  const branch = await pushIssueBranch(scenario, issue.threadId);
  const other = async (title: string, visibility = "public") => {
    const row = await command(author, issues.create, {
      channelId: project.channelId,
      title,
      visibility,
      body: title,
    });
    const branch = await pushIssueBranch(scenario, row.threadId);
    return { id: row.threadId, branch };
  };
  const closed = await other("Closed between polls");
  const merged = await other("Merged between polls");
  const hidden = await other("Private issue", "private");
  const draft = await other("Interrupted private publication");
  const draftId = randomUUID();
  await command(author, pulls.createPrivate, {
    id: draftId,
    issueId: draft.id,
    branch: draft.branch,
    body: "Unpublished body",
    draft: true,
    paths: [selectedPath],
  });
  const stamp = new Date().toISOString();
  const sha = await repository.ref(branch);
  // All these entries have the same GitHub timestamp. The matching PRs are on page 2.
  for (let n = 200; n < 301; n++)
    await github.openOnGithub(n, "unassigned-" + n, { sha, updatedAt: stamp });
  await github.openOnGithub(101, branch, { base: "release", updatedAt: stamp });
  await github.openOnGithub(102, branch, { headRepoId: 804, updatedAt: stamp });
  await github.openOnGithub(103, branch, { baseRepoId: 804, updatedAt: stamp });
  await github.openOnGithub(2, branch, { actor: "reviewer", updatedAt: stamp });
  await github.openOnGithub(3, closed.branch, {
    actor: "outside",
    state: "closed",
    updatedAt: stamp,
  });
  await repository.merge(await repository.ref(merged.branch), "merge");
  github.branchCleanup.automatic = true;
  await github.openOnGithub(4, merged.branch, {
    actor: "reviewer",
    state: "merged",
    updatedAt: stamp,
  });
  await github.openOnGithub(5, hidden.branch, {
    actor: "author",
    updatedAt: stamp,
  });
  await github.openOnGithub(6, draft.branch, {
    actor: "author",
    body: `Unpublished body\n\n<!-- work-system-pull:${draftId} -->`,
    updatedAt: stamp,
  });
  github.discovery.failPage = 2;
  const list = async (send: Session) =>
    (await command(send, pulls.list, {})).pulls;
  await expect
    .poll(() => github.discovery.pages.filter((n) => n === 2).length, {
      timeout: 45000,
      intervals: [500],
    })
    .toBeGreaterThan(0);
  expect(await list(author)).toEqual([]);
  await expect
    .poll(async () => (await list(reviewer)).length, {
      timeout: 45000,
      intervals: [500],
    })
    .toBe(3);
  const all = await list(author);
  expect(all.map((pr) => pr.number).sort()).toEqual([2, 3, 4]);
  for (const send of [author, reviewer]) {
    for (const [n, id, state, memberId] of [
      [2, issue.threadId, "open", identities.reviewer],
      [3, closed.id, "closed", null],
      [4, merged.id, "merged", identities.reviewer],
    ] as const) {
      const pr = all.find((p) => p.number === n);
      if (!pr) throw Error("Expected imported PR " + n);
      expect(
        await command(send, pulls.get, { pullId: pr.threadId }),
      ).toMatchObject({ issueId: id, number: n, state, authorId: memberId });
      const { threads } = await command(send, conversation.listReplies, {
        threadId: id,
      });
      expect(threads.filter((reply) => reply.type === "pr")).toMatchObject([
        {
          id: pr.threadId,
          parentThreadId: id,
          type: "pr",
          authorId: memberId,
          body: "Opened on GitHub " + n,
        },
      ]);
      if (!memberId) {
        expect(pr.githubAuthor).toMatchObject({
          id: "99901",
          login: "external-bot",
        });
        expect(threads.find((reply) => reply.id === pr.threadId)).toMatchObject(
          { githubAuthor: { login: "external-bot" } },
        );
      }
    }
  }
  expect(
    (await command(reviewer, issues.get, { threadId: issue.threadId })).status,
  ).toBe("need_review");
  expect(
    (await command(reviewer, issues.get, { threadId: merged.id })).status,
  ).toBe("completed");
  expect(
    (await reviewer(conversation.getThread.name, { threadId: hidden.id }))
      .status,
  ).toBe(404);
  expect(
    (await command(author, conversation.getThread, { threadId: draftId }))
      .thread.isPrivate,
  ).toBe(true);
  expect(
    (await reviewer(conversation.getThread.name, { threadId: draftId })).status,
  ).toBe(404);
  expect(github.discovery.details.every((n) => n < 100)).toBe(true);
  // Publishing the parent permits its deferred PR on the next tick, even
  // though the remote PR did not change. A later PR at the cursor is also visible.
  await command(author, conversation.publishThread, { threadId: hidden.id });
  await github.openOnGithub(7, closed.branch, {
    actor: "outside",
    draft: true,
    updatedAt: stamp,
  });
  await expect
    .poll(async () => (await list(reviewer)).map((pr) => pr.number).sort(), {
      timeout: 45000,
      intervals: [500],
    })
    .toEqual([2, 3, 4, 5, 7]);
  expect(
    (
      await command(reviewer, conversation.listReplies, { threadId: hidden.id })
    ).threads.filter((row) => row.type === "pr"),
  ).toHaveLength(1);
  expect(github.failures).toEqual([]);
});

for (const first of ["poll", "retry during poll"] as const) {
  test(`remote PR creation with a lost response converges on the original reply UUID: ${first}`, async ({
    scenario,
  }) => {
    const { author, reviewer, github, issue } = scenario;
    await pushIssueBranch(scenario, issue.threadId);
    const input = {
      issueId: issue.threadId,
      id: randomUUID(),
      body: "Keep this exact body",
      draft: true,
    };
    github.discovery.failCreateResponse = true;
    expect((await author(pulls.create.name, input)).status).toBe(502);
    const result = async () =>
      (await command(reviewer, pulls.list, { issueId: issue.threadId })).pulls;
    if (first === "retry during poll")
      github.discovery.beforePage = async () => {
        expect((await command(author, pulls.create, input)).threadId).toBe(
          input.id,
        );
      };
    await expect
      .poll(async () => (await result()).map((p) => p.threadId), {
        timeout: 45000,
        intervals: [500],
      })
      .toEqual([input.id]);
    expect((await command(author, pulls.create, input)).threadId).toBe(
      input.id,
    );
    expect((await reviewer(pulls.create.name, input)).status).toBe(409);
    expect(
      (await command(reviewer, conversation.getThread, { threadId: input.id }))
        .thread.body,
    ).toBe(input.body);
    expect(
      (
        await command(reviewer, conversation.listReplies, {
          threadId: issue.threadId,
        })
      ).threads.filter((row) => row.type === "pr"),
    ).toHaveLength(1);
    expect(
      github.changes.filter((change) => change.action === "create"),
    ).toHaveLength(1);
    expect(github.failures).toEqual([]);
  });
}

test("synchronizes an external reviewer and a GitHub team with the same login independently", async ({
  scenario,
}) => {
  const { author, reviewer, issue, github, identities } = scenario;
  await pushIssueBranch(scenario, issue.threadId);
  const pullId = randomUUID();
  await command(author, pulls.create, {
    id: pullId,
    issueId: issue.threadId,
    draft: true,
    body: "Team review request",
  });
  await command(author, pulls.change, { pullId, action: "ready" });
  const requests = github.externalRequests,
    slug = "mobile",
    avatar = "https://avatars.example.test/outsider";
  requests.users.push({ id: 899, login: slug, avatar_url: avatar });
  requests.teams.push({
    id: 900,
    slug,
    name: "Mobile Team",
    node_id: "team-node",
  });
  requests.changedAt = new Date().toISOString();
  requests.history.push(
    {
      event: "review_requested",
      created_at: requests.changedAt,
      actor: { id: 711, login: "flow-author" },
      requested_reviewer: { login: slug },
    },
    {
      event: "review_requested",
      created_at: requests.changedAt,
      actor: { id: 712, login: "flow-reviewer" },
      requested_team: { slug },
    },
  );
  await command(reviewer, pulls.refresh, { pullId });
  for (const send of [author, reviewer]) {
    const snapshot = await command(send, pulls.get, { pullId });
    expect(snapshot.reviewerProfiles).toEqual([
      { kind: "user", id: "899", login: slug, name: slug, avatarUrl: avatar },
      {
        kind: "team",
        id: "900",
        login: slug,
        name: "Mobile Team",
        avatarUrl: requests.avatar,
      },
    ]);
    expect(
      requestedPeople(snapshot, [], () => {
        throw Error("External requests have no workspace identity");
      }),
    ).toEqual([
      { key: "github:user:899", name: slug, avatarSrc: avatar },
      {
        key: "github:team:900",
        name: "Mobile Team",
        avatarSrc: requests.avatar,
      },
    ]);
    const history = (
      await command(send, reviewDetails.timeline, { pullId })
    ).activities.filter((e) => e.kind === "review_requested");
    expect(history).toHaveLength(2);
    expect(
      history.find((e) => e.reviewerProfile?.kind === "user")?.actorId,
    ).toBe(identities.author);
    expect(
      history.find((e) => e.reviewerProfile?.kind === "team")?.actorId,
    ).toBe(identities.reviewer);
  }
  requests.teams.length = 0;
  requests.changedAt = new Date().toISOString();
  requests.history.push({
    event: "review_request_removed",
    created_at: requests.changedAt,
    actor: { id: 712, login: "flow-reviewer" },
    requested_team: { slug },
  });
  await command(author, pulls.refresh, { pullId });
  await command(reviewer, pulls.refresh, { pullId });
  const pr = await command(reviewer, pulls.get, { pullId });
  expect(pr.reviewers).toEqual([slug]);
  expect(pr.reviewerProfiles?.map((r) => r.kind)).toEqual(["user"]);
  const removed = (
    await command(author, reviewDetails.timeline, { pullId })
  ).activities.filter((e) => e.kind === "review_request_removed");
  expect(removed).toMatchObject([
    {
      actorId: identities.reviewer,
      reviewerProfile: { kind: "team", name: "Mobile Team" },
    },
  ]);
  expect(github.failures).toEqual([]);
});

test("syncs GitHub PR comment revisions to both accounts only after a complete listing", async ({
  scenario,
  members,
  workspaceURL,
}) => {
  test.setTimeout(95000);
  const { author, reviewer, issue, github } = scenario;
  await pushIssueBranch(scenario, issue.threadId);
  const pullId = randomUUID();
  await command(author, pulls.create, {
    id: pullId,
    issueId: issue.threadId,
    body: "Remote discussion",
    draft: true,
  });
  const sockets: WebSocket[] = [];
  const watch = async (who: "author" | "reviewer") => {
    const url = new URL("/api/events?after=0", workspaceURL);
    url.protocol = "ws:";
    const socket = new WebSocket(url, {
      headers: { cookie: await members.cookie(who) },
    });
    sockets.push(socket);
    const events: { type: string; threadId: string }[] = [];
    socket.on("message", (raw) => {
      const event = JSON.parse(raw.toString());
      if (event.type?.startsWith("thread.") && event.payload?.threadId)
        events.push({ type: event.type, threadId: event.payload.threadId });
    });
    await once(socket, "open");
    return events;
  };
  try {
    const observers = [await watch("author"), await watch("reviewer")];
    const created = "2026-01-01T00:00:00Z";
    const original = {
      id: 8801,
      body: "External question",
      user: {
        id: 82001,
        login: "outside-reviewer",
        avatar_url: "https://avatars.example.test/outside",
      },
      created_at: created,
      updated_at: created,
    };
    github.discussions.issueComments.push(original);
    const replies = async (send: Session) =>
      (await command(send, conversation.listReplies, { threadId: pullId }))
        .threads;
    await expect
      .poll(
        async () =>
          (await replies(reviewer)).filter((r) => r.body === original.body)
            .length,
        { timeout: 45000, intervals: [750] },
      )
      .toBe(1);
    const post = (await replies(author)).find((r) => r.body === original.body);
    expect(post?.githubAuthor).toEqual({
      id: "82001",
      login: "outside-reviewer",
      avatarUrl: original.user.avatar_url,
    });
    expect(post?.authorId).toBeNull();
    if (!post) throw Error("Missing imported comment");
    github.discussions.omitId = original.id;
    for (let i = 0; i < 100; i++)
      github.discussions.issueComments.push({
        ...original,
        id: 9000 + i,
        body: "Uncommitted page",
      });
    github.discussions.failPage = 2;
    expect((await reviewer(pulls.refresh.name, { pullId })).status).toBe(502);
    expect((await replies(reviewer)).map((r) => r.body)).toContain(
      original.body,
    );
    expect(
      (await replies(author)).some((r) => r.body === "Uncommitted page"),
    ).toBe(false);
    github.discussions.failPage = 0;
    github.discussions.issueComments.splice(1);
    await command(reviewer, pulls.refresh, { pullId });
    expect((await replies(author)).find((r) => r.id === post.id)?.body).toBe(
      original.body,
    );
    github.discussions.omitId = 0;
    original.body = "Revised external question";
    original.updated_at = "2026-01-02T00:00:00Z";
    await command(author, pulls.refresh, { pullId });
    await command(reviewer, pulls.refresh, { pullId });
    for (const send of [author, reviewer])
      expect((await replies(send)).find((r) => r.id === post.id)?.body).toBe(
        original.body,
      );
    github.discussions.issueComments.length = 0;
    await command(reviewer, pulls.refresh, { pullId });
    await command(author, pulls.refresh, { pullId });
    for (const events of observers)
      await expect
        .poll(() =>
          events.filter((e) => e.threadId === post.id).map((e) => e.type),
        )
        .toEqual(["thread.created", "thread.updated", "thread.deleted"]);
    expect(github.failures).toEqual([]);
  } finally {
    for (const socket of sockets) socket.terminate();
  }
});

test("imports GitHub reviews, original anchors and replies by object kind and preserves dismissed history", async ({
  scenario,
}) => {
  test.setTimeout(95000);
  const { author, reviewer, github, identities, issue } = scenario;
  await pushIssueBranch(scenario, issue.threadId);
  const pullId = randomUUID();
  const { headSha } = await command(author, pulls.create, {
    id: pullId,
    issueId: issue.threadId,
    body: "Discussion thread",
    draft: true,
  });
  await command(author, pulls.change, { pullId, action: "ready" });
  const bot = {
    id: 82001,
    login: "external-bot",
    avatar_url: "https://avatars.example.test/bot",
  };
  const opened = "2026-01-01T00:00:00Z";
  const approved = "2026-01-01T00:00:01Z";
  github.reviews.push(
    {
      id: 981,
      body: "Please adjust",
      user: bot,
      state: "CHANGES_REQUESTED",
      submitted_at: opened,
      commit_id: headSha,
    },
    {
      id: 982,
      body: "External approval",
      user: bot,
      state: "APPROVED",
      submitted_at: approved,
      commit_id: headSha,
    },
    {
      id: 983,
      body: "Private pending review",
      user: bot,
      state: "PENDING",
      commit_id: headSha,
    },
  );
  const root = {
    id: 981,
    reviewId: 981,
    node_id: "inline-981",
    body: "Inline question",
    user: { id: bot.id },
    original_commit_id: headSha,
    path: selectedPath,
    line: 1,
    original_line: 1,
    side: "RIGHT",
    diff_hunk: "@@ -1 +1 @@\n+added",
  };
  github.inline.push(root);
  github.replies.push({
    id: 984,
    body: "Member answer",
    user: { id: 712 },
    in_reply_to_id: 981,
  });
  github.discussions.issueComments.push({
    id: 981,
    body: "PR-level comment",
    user: bot,
    created_at: opened,
    updated_at: opened,
  });
  const timeline = (send: Session) =>
    command(send, reviewDetails.timeline, { pullId });
  const replies = async (send: Session, threadId: string) =>
    (await command(send, conversation.listReplies, { threadId })).threads;
  await expect
    .poll(async () => (await timeline(reviewer)).reviews.length, {
      timeout: 45000,
      intervals: [900],
    })
    .toBe(2);
  const initial = await timeline(author);
  const first = initial.reviews.find((r) => r.body === "Please adjust");
  const later = initial.reviews.find((r) => r.body === "External approval");
  const inline = initial.comments[0];
  if (!first || !later || !inline)
    throw Error("Missing reviewed GitHub discussion");
  expect(first).toMatchObject({
    authorId: null,
    githubAuthor: { id: "82001", login: bot.login, avatarUrl: bot.avatar_url },
    verdict: "request_changes",
  });
  expect(inline).toMatchObject({
    reviewId: first.threadId,
    githubCommentId: "981",
    headSha,
    originalHunk: root.diff_hunk,
    replyCount: 1,
  });
  const answer = (await replies(reviewer, inline.threadId))[0];
  expect(answer).toMatchObject({
    body: "Member answer",
    authorId: identities.reviewer,
    parentThreadId: inline.threadId,
  });
  if (!answer) throw Error("Missing inline reply");
  const prComment = (await replies(author, pullId)).find(
    (r) => r.body === "PR-level comment",
  );
  expect(new Set([first.threadId, inline.threadId, prComment?.id]).size).toBe(
    3,
  );
  expect(prComment).toBeTruthy();
  await command(author, issues.completion, { threadId: issue.threadId });
  const approval = github.reviews.find((r) => r.id === 982);
  if (!approval) throw Error("Missing upstream approval");
  approval.state = "DISMISSED";
  root.body = "Edited inline";
  github.discussions.failInlinePage = 2;
  for (let i = 0; i < 99; i++)
    github.inline.push({ ...root, id: 10000 + i, node_id: `padding-${i}` });
  expect((await reviewer(pulls.refresh.name, { pullId })).status).toBe(502);
  expect(
    (await timeline(author)).reviews.find((r) => r.threadId === later.threadId)
      ?.verdict,
  ).toBe("approve");
  expect((await timeline(reviewer)).comments[0]?.body).toBe("Inline question");
  github.inline.splice(1);
  github.discussions.failInlinePage = 0;
  github.discussions.commentUpdates.set(
    root.id,
    new Date(Date.now() + 5000).toISOString(),
  );
  const answerOnGitHub = github.replies.find((c) => c.id === 984);
  if (!answerOnGitHub) throw Error("Missing upstream answer");
  answerOnGitHub.body = "Updated by member";
  github.discussions.commentUpdates.set(
    984,
    new Date(Date.now() + 5000).toISOString(),
  );
  await command(author, pulls.refresh, { pullId });
  await command(reviewer, pulls.refresh, { pullId });
  for (const send of [author, reviewer]) {
    const data = await timeline(send);
    expect(data.reviews).toHaveLength(2);
    expect(
      data.reviews.find((r) => r.threadId === later.threadId),
    ).toMatchObject({ verdict: "dismissed", body: "External approval" });
    expect(data.comments).toMatchObject([
      { threadId: inline.threadId, body: "Edited inline", replyCount: 1 },
    ]);
    expect(
      (await replies(send, inline.threadId)).find((r) => r.id === answer.id)
        ?.body,
    ).toBe("Updated by member");
    expect(
      (await send(issues.completion.name, { threadId: issue.threadId })).status,
    ).toBe(409);
  }
  github.replies.length = 0;
  await command(reviewer, pulls.refresh, { pullId });
  expect((await timeline(author)).comments[0]?.replyCount).toBe(0);
  expect(
    (await replies(reviewer, pullId)).find((r) => r.id === prComment?.id)?.body,
  ).toBe("PR-level comment");
  expect(github.failures).toEqual([]);
});

test("keeps private review revisions and inline UUIDs visible only to the reviewer", async ({
  scenario,
}) => {
  const { author, reviewer, github, issue } = scenario;
  await pushIssueBranch(scenario, issue.threadId);
  const pullId = randomUUID();
  const { headSha } = await command(author, pulls.create, {
    id: pullId,
    issueId: issue.threadId,
    draft: true,
    body: "Review drafts",
  });
  const id = randomUUID();
  const inline = {
    id: randomUUID(),
    headSha,
    path: selectedPath,
    side: "RIGHT",
    line: 1,
    hunk: "@@ -1 +1 @@",
    body: "Private inline",
  };
  const save = {
    pullId,
    id,
    expectedVersion: 0,
    headSha,
    verdict: "approve",
    body: "Private verdict",
    comments: [inline],
  };
  const first = await command(reviewer, privateReviews.save, save);
  expect(first).toMatchObject({ version: 1, comments: [inline] });
  expect(await command(reviewer, privateReviews.save, save)).toEqual(first);
  expect(
    (await command(reviewer, privateReviews.list, { pullId })).reviews,
  ).toEqual([first]);
  expect(
    (await command(author, privateReviews.list, { pullId })).reviews,
  ).toEqual([]);
  for (const definition of [
    privateReviews.get,
    privateReviews.remove,
    privateReviews.publish,
  ])
    expect(
      (
        await author(definition.name, {
          pullId,
          id,
          expectedVersion: 1,
          scope: "thread_only",
        })
      ).status,
    ).toBe(404);
  for (const threadId of [id, inline.id])
    expect(
      (await author(conversation.getThread.name, { threadId })).status,
    ).toBe(404);
  expect(
    (await command(author, reviewDetails.timeline, { pullId })).reviews,
  ).toEqual([]);
  expect((await reviewer(pulls.review.name, save)).status).toBe(409);
  const edit = {
    ...save,
    expectedVersion: 1,
    body: "Edited verdict",
    verdict: "request_changes",
    comments: [{ ...inline, body: "Edited inline" }],
  };
  const racing = await Promise.all([
    reviewer(privateReviews.save.name, edit),
    reviewer(privateReviews.save.name, { ...edit, body: "Other device" }),
  ]);
  expect(racing.map((r) => r.status).sort()).toEqual([200, 409]);
  const winner = await command(reviewer, privateReviews.get, { pullId, id });
  expect(winner).toMatchObject({
    version: 2,
    verdict: "request_changes",
    comments: edit.comments,
  });
  expect(
    await command(reviewer, privateReviews.save, {
      ...edit,
      body: winner.body,
    }),
  ).toEqual(winner);
  expect(
    (
      await reviewer(privateReviews.remove.name, {
        pullId,
        id,
        expectedVersion: 1,
      })
    ).status,
  ).toBe(409);
  const empty = await command(reviewer, privateReviews.save, {
    ...edit,
    expectedVersion: 2,
    comments: [],
  });
  expect(empty.comments).toEqual([]);
  expect(
    (await reviewer(conversation.getThread.name, { threadId: inline.id }))
      .status,
  ).toBe(404);
  for (let n = 0; n < 2; n++)
    await command(reviewer, privateReviews.remove, {
      pullId,
      id,
      expectedVersion: 3,
    });
  expect(
    (await command(reviewer, privateReviews.list, { pullId })).reviews,
  ).toEqual([]);
  expect((await reviewer(privateReviews.get.name, { pullId, id })).status).toBe(
    404,
  );
  expect(github.reviews).toHaveLength(0);
  expect(github.failures).toEqual([]);
});

test("publishes the private review and original inline UUID once after a lost response", async ({
  scenario,
}) => {
  const { author, reviewer, github, issue } = scenario;
  await pushIssueBranch(scenario, issue.threadId);
  const pullId = randomUUID();
  const { headSha } = await command(author, pulls.create, {
    id: pullId,
    issueId: issue.threadId,
    body: "Review publication",
    draft: true,
  });
  const githubCalls: string[] = [];
  const received = channel("http.server.request.start");
  const githubPort = Number(new URL(github.url).port);
  const observe = (message: unknown) => {
    if (
      message &&
      typeof message === "object" &&
      "request" in message &&
      message.request instanceof IncomingMessage &&
      message.request.socket.localPort === githubPort
    )
      githubCalls.push(`${message.request.method} ${message.request.url}`);
  };
  received.subscribe(observe);
  try {
    for (const scope of ["thread_only", "with_replies"] as const) {
      const id = randomUUID(),
        inlineId = randomUUID();
      const save = {
        pullId,
        id,
        expectedVersion: 0,
        headSha,
        verdict: "comment",
        body: "Review body",
        comments: [
          {
            id: inlineId,
            headSha,
            path: selectedPath,
            side: "RIGHT",
            line: 1,
            hunk: "@@ -1 +1 @@",
            body: "Inline before publication",
          },
        ],
      };
      const draft = await command(reviewer, privateReviews.save, save);
      const note = await command(reviewer, conversation.createThread, {
        parentThreadId: id,
        body: "Separate reply",
        visibility: "private",
      });
      const publish = { pullId, id, expectedVersion: draft.version, scope };
      const before = github.reviews.length;
      const binding = { runId: randomUUID(), deviceKey: "a".repeat(64) };
      const answerId = randomUUID();
      await command(reviewer, agentRunCommands.bind, {
        ...binding,
        answerId,
        threadId: note.id,
        deviceName: "Fixture reviewer",
        startedAt: new Date().toISOString(),
        harness: "codex",
      });
      const beforeReject = githubCalls.length;
      const rejected = await reviewer(conversation.publishThread.name, {
        threadId: id,
        scope: "with_replies",
      });
      expect(rejected.status).toBe(409);
      expect(rejected.value).toMatchObject({
        error: { message: "Wait for the agent to finish." },
      });
      expect(githubCalls.slice(beforeReject)).toEqual([]);
      expect(github.reviews.length).toBe(before);
      await command(reviewer, agentRunCommands.update, {
        ...binding,
        updateSeq: 1,
        state: "completed",
        body: "Agent answer",
      });
      if (scope === "thread_only") {
        github.discussions.loseReviewResponse = true;
        expect(
          (await reviewer(privateReviews.publish.name, publish)).status,
        ).toBe(502);
        expect(github.reviews.length).toBe(before + 1);
        await command(author, pulls.refresh, { pullId });
        expect(
          await command(reviewer, privateReviews.get, { id, pullId }),
        ).toEqual(draft);
        expect(
          (await author(conversation.getThread.name, { threadId: id })).status,
        ).toBe(404);
        expect(
          (await command(author, reviewDetails.timeline, { pullId })).reviews,
        ).toEqual([]);
      } else {
        await command(reviewer, conversation.publishThread, {
          threadId: id,
          scope,
        });
      }
      for (let n = 0; n < 2; n++)
        expect(
          await command(reviewer, privateReviews.publish, publish),
        ).toEqual({
          threadId: id,
        });
      expect(
        githubCalls
          .slice(beforeReject)
          .filter((path) => /^POST .*\/reviews$/.test(path)),
      ).toHaveLength(1);
      expect(
        (await author(conversation.getThread.name, { threadId: answerId }))
          .status,
      ).toBe(scope === "thread_only" ? 404 : 200);
      expect(github.reviews.length).toBe(before + 1);
      for (const session of [author, reviewer]) {
        const timeline = await command(session, reviewDetails.timeline, {
          pullId,
        });
        expect(timeline.reviews.filter((r) => r.threadId === id)).toHaveLength(
          1,
        );
        expect(
          timeline.comments.filter((r) => r.threadId === inlineId),
        ).toHaveLength(1);
      }
      expect(
        (await author(conversation.getThread.name, { threadId: note.id }))
          .status,
      ).toBe(scope === "thread_only" ? 404 : 200);
      expect(
        (await command(reviewer, privateReviews.list, { pullId })).reviews,
      ).toEqual([]);
    }
  } finally {
    received.unsubscribe(observe);
  }
  expect(github.failures).toEqual([]);
});

test("recovers original review and nested reply UUIDs when GitHub polling wins a lost-response retry", async ({
  scenario,
}) => {
  const { author, reviewer, github, issue } = scenario;
  await pushIssueBranch(scenario, issue.threadId);
  const pullId = randomUUID();
  const { headSha } = await command(author, pulls.create, {
    id: pullId,
    issueId: issue.threadId,
    draft: true,
    body: "Recover discussion receipts",
  });
  const review = {
    pullId,
    headSha,
    id: randomUUID(),
    verdict: "comment",
    body: "Native review",
    comments: [
      {
        path: selectedPath,
        body: "Native inline",
        line: 1,
        side: "RIGHT",
        hunk: "@@ -1 +1 @@",
      },
    ],
  };
  github.discussions.loseReviewResponse = true;
  expect((await reviewer(pulls.review.name, review)).status).toBe(502);
  await command(author, pulls.refresh, { pullId });
  const recovered = await command(reviewer, pulls.review, review);
  expect(recovered.threadId).toBe(review.id);
  const timeline = await command(author, reviewDetails.timeline, { pullId });
  expect(timeline.reviews.map((r) => [r.threadId, r.body])).toEqual([
    [review.id, "Native review"],
  ]);
  const inline = timeline.comments[0];
  if (!inline) throw Error("Missing inline anchor for recovered review");
  expect(inline.body).toBe("Native inline");
  const direct = await command(reviewer, conversation.createThread, {
    parentThreadId: inline.threadId,
    body: "First answer",
  });
  const nested = {
    id: randomUUID(),
    parentThreadId: direct.id,
    body: "Another nested answer",
  };
  github.discussions.loseReplyResponse = true;
  expect((await author(conversation.createThread.name, nested)).status).toBe(
    502,
  );
  await command(reviewer, pulls.refresh, { pullId });
  await command(author, conversation.createThread, nested);
  await command(author, pulls.refresh, { pullId });
  for (const send of [author, reviewer]) {
    const result = await command(send, conversation.listReplies, {
      threadId: direct.id,
    });
    expect(result.threads.map((row) => [row.id, row.body])).toEqual([
      [nested.id, nested.body],
    ]);
  }
  expect(github.replies).toHaveLength(2);
  expect(github.reviews).toHaveLength(1);
  expect(github.failures).toEqual([]);
});

test("holds failed Issue title jobs in creation order and uses another provider only after an admin changes the default", async ({
  scenario,
}) => {
  test.setTimeout(95000);
  const { author, reviewer, project, identities } = scenario;
  const calls: { model: string; label: string }[] = [];
  let releaseLate: (() => void) | undefined;
  const provider = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url?.endsWith("/models")) {
      res.end(
        JSON.stringify({
          data: [{ id: "queue-primary" }, { id: "queue-standby" }],
        }),
      );
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = JSON.stringify(body.messages);
    const label = [
      "Queue Alpha",
      "Queue Bravo",
      "Queue Manual",
      "Queue Revoked",
      "Queue Late",
      "Queue Flight",
    ].find((text) => prompt.includes(text));
    if (!label) {
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
      );
      return;
    }
    calls.push({ model: body.model, label });
    if (body.model === "queue-primary") {
      res.writeHead(401);
      res.end(JSON.stringify({ error: { message: "Fixture key revoked" } }));
      return;
    }
    if (label === "Queue Late" || label === "Queue Flight")
      await new Promise<void>((resolve) => {
        releaseLate = resolve;
      });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: "assistant",
              content: JSON.stringify({
                title: "Generated " + label,
                priority: "high",
                status: "completed",
                dueDate: "2027-03-01",
              }),
            },
          },
        ],
      }),
    );
  });
  provider.listen(0, "127.0.0.1");
  try {
    await once(provider, "listening");
    const address = provider.address();
    if (!address || typeof address === "string")
      throw Error("Missing fixture address");
    const add = (modelId: string) =>
      command(author, aiModelCommands.create, {
        scope: "workspace",
        provider: "compatible",
        method: "api_key",
        apiKey: randomUUID(),
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        models: [{ modelId, alias: modelId }],
      });
    const primary = await add("queue-primary"),
      standby = await add("queue-standby");
    const choose = (aiModelId: string, modelId: string) =>
      command(author, aiModelCommands.setDefault, { aiModelId, modelId });
    await choose(primary.id, "queue-primary");
    const attach = async (send: Session, label: string) => {
      const origin = await command(send, conversation.createThread, {
        channelId: project.channelId,
        body: `# ${label}\nOriginal context`,
      });
      await command(send, issues.attach, { threadId: origin.id });
      return { threadId: origin.id };
    };
    const alpha = await attach(author, "Queue Alpha");
    await expect
      .poll(
        async () =>
          (await command(author, aiModelCommands.list, {})).models.find(
            (m) => m.id === primary.id,
          )?.status,
      )
      .toBe("needs_attention");
    const bravo = await attach(author, "Queue Bravo");
    const manual = await attach(author, "Queue Manual");
    const revoked = await attach(reviewer, "Queue Revoked");
    for (const [ref, title] of [
      [alpha, "Queue Alpha"],
      [bravo, "Queue Bravo"],
      [manual, "Queue Manual"],
      [revoked, "Queue Revoked"],
    ] as const)
      await expect
        .poll(() => command(author, issues.get, ref), { timeout: 25000 })
        .toMatchObject({
          title,
          titleSource: "first_line",
          titlePending: false,
          priority: "none",
          status: "todo",
          dueDate: null,
        });
    expect(calls).toEqual([{ model: "queue-primary", label: "Queue Alpha" }]);
    await command(author, issues.update, {
      ...manual,
      title: "Kept by a person",
    });
    await command(author, conversation.editThread, {
      ...bravo,
      body: "Edited after enqueue",
    });
    await command(author, projects.changeMember, {
      projectId: project.id,
      userId: identities.reviewer,
      role: null,
    });
    await choose(standby.id, "queue-standby");
    await expect
      .poll(() => command(author, issues.get, bravo), { timeout: 12000 })
      .toMatchObject({
        title: "Generated Queue Bravo",
        priority: "none",
        status: "todo",
        dueDate: null,
      });
    expect(await command(author, issues.get, alpha)).toMatchObject({
      title: "Generated Queue Alpha",
    });
    expect(await command(author, issues.get, manual)).toMatchObject({
      title: "Kept by a person",
    });
    expect(await command(author, issues.get, revoked)).toMatchObject({
      title: "Queue Revoked",
      titleSource: "first_line",
    });
    expect(
      calls.filter((c) => c.model === "queue-standby").map((c) => c.label),
    ).toEqual(["Queue Alpha", "Queue Bravo"]);
    const late = await attach(author, "Queue Late");
    await expect
      .poll(() => command(author, issues.get, late), { timeout: 25000 })
      .toMatchObject({
        title: "Queue Late",
        titlePending: false,
        priority: "none",
        status: "todo",
        dueDate: null,
      });
    releaseLate?.();
    await expect
      .poll(() => command(author, issues.get, late))
      .toMatchObject({
        title: "Generated Queue Late",
        titlePending: false,
        priority: "none",
        status: "todo",
        dueDate: null,
      });
  } finally {
    releaseLate?.();
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
});

test("retries on the repaired workspace model and discards an answer after the original member loses write access", async ({
  scenario,
}) => {
  const { author, reviewer, project, identities } = scenario;
  const restored = randomUUID(),
    calls: string[] = [];
  let release: (() => void) | undefined;
  const provider = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url?.endsWith("/models")) {
      res.end(JSON.stringify({ data: [{ id: "queue-original" }] }));
      return;
    }
    let bytes = "";
    for await (const chunk of req) bytes += chunk;
    const label = ["Queue Flight", "Queue Keep"].find((s) => bytes.includes(s));
    if (label) {
      if (req.headers.authorization !== "Bearer " + restored) {
        res.writeHead(401);
        res.end("{}");
        return;
      }
      calls.push(label);
      if (label === "Queue Flight")
        await new Promise<void>((resolve) => {
          release = resolve;
        });
    }
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: "assistant",
              content: JSON.stringify({
                title: "Generated " + (label ?? "probe"),
              }),
            },
          },
        ],
      }),
    );
  });
  provider.listen(0, "127.0.0.1");
  try {
    await once(provider, "listening");
    const address = provider.address();
    if (!address || typeof address === "string")
      throw Error("No provider address");
    const model = await command(author, aiModelCommands.create, {
      provider: "compatible",
      scope: "workspace",
      method: "api_key",
      apiKey: randomUUID(),
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      models: [{ alias: "Queue original", modelId: "queue-original" }],
    });
    await command(author, aiModelCommands.setDefault, {
      aiModelId: model.id,
      modelId: "queue-original",
    });
    const flight = await command(reviewer, issues.create, {
      channelId: project.channelId,
      body: "Queue Flight",
    });
    const flightRef = { threadId: flight.threadId };
    await expect
      .poll(
        async () =>
          (await command(author, aiModelCommands.list, {})).models.find(
            (m) => m.id === model.id,
          )?.status,
      )
      .toBe("needs_attention");
    const keep = await command(author, issues.create, {
      channelId: project.channelId,
      body: "Queue Keep",
    });
    await expect
      .poll(() => command(author, issues.get, { threadId: keep.threadId }))
      .toMatchObject({ titlePending: false, titleSource: "first_line" });
    await command(author, aiModelCommands.update, {
      aiModelId: model.id,
      apiKey: restored,
    });
    await expect.poll(() => !!release).toBe(true);
    await command(author, projects.changeMember, {
      projectId: project.id,
      userId: identities.reviewer,
      role: null,
    });
    release?.();
    await expect
      .poll(() => command(author, issues.get, { threadId: keep.threadId }))
      .toMatchObject({
        title: "Generated Queue Keep",
        titleSource: "generated",
      });
    expect(await command(author, issues.get, flightRef)).toMatchObject({
      title: "Queue Flight",
      titleSource: "first_line",
      titlePending: false,
    });
    expect(calls).toEqual(["Queue Flight", "Queue Keep"]);
  } finally {
    release?.();
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
});

for (const repair of ["same model", "new default"] as const)
  test(`retains PR description inputs while the workspace model is unavailable: ${repair}`, async ({
    scenario,
  }) => {
    const { author, reviewer, issue, project } = scenario;
    const calls: { model: string; prompt: string }[] = [];
    let broken = true;
    let release: (() => void) | undefined;
    const provider = createServer(async (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.endsWith("/models")) {
        res.end(
          JSON.stringify({
            data: [{ id: "description-model" }, { id: "alternate" }],
          }),
        );
        return;
      }
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const prompt = JSON.stringify(body.messages);
      const title = prompt.includes("Between descriptions");
      if (prompt.includes("retained-diff") || title) {
        calls.push({ model: body.model, prompt });
        if (prompt.includes("retained-diff-inflight"))
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        if (broken) {
          res.writeHead(401);
          res.end("{}");
          return;
        }
      }
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: title
                  ? JSON.stringify({ title: "Recovered queue title" })
                  : "Recovered description",
              },
            },
          ],
        }),
      );
    });
    provider.listen(0, "127.0.0.1");
    try {
      await once(provider, "listening");
      const addr = provider.address();
      if (!addr || typeof addr === "string") throw Error("No fixture port");
      const add = (id: string) =>
        command(author, aiModelCommands.create, {
          scope: "workspace",
          provider: "compatible",
          method: "api_key",
          apiKey: randomUUID(),
          baseUrl: `http://127.0.0.1:${addr.port}/v1`,
          models: [{ modelId: id, alias: id }],
        });
      const model = await add("description-model"),
        alternate = await add("alternate");
      await command(author, aiModelCommands.setDefault, {
        aiModelId: model.id,
        modelId: "description-model",
      });
      const make = (label: string, issueId = issue.threadId) => ({
        issueId,
        requestId: randomUUID(),
        diffs: [
          { path: "docs/" + label + ".md", diff: "+retained-diff-" + label },
        ],
        commitMessages: ["Original commit " + label],
      });
      const first = make("first");
      const queued = await author(pulls.description.name, first);
      expect(queued).toMatchObject({
        status: 200,
        value: { description: "", pendingId: first.requestId },
      });
      const middle = await command(author, issues.create, {
        channelId: project.channelId,
        body: "Between descriptions",
      });
      await expect
        .poll(() => command(author, issues.get, { threadId: middle.threadId }))
        .toMatchObject({ titlePending: false });
      const second = make("second");
      await command(reviewer, pulls.description, second);
      expect(calls).toHaveLength(1);
      expect(
        (
          await reviewer("projects.pull.descriptionStatus", {
            issueId: issue.threadId,
            requestId: first.requestId,
          })
        ).status,
      ).toBe(404);
      const cancelled = make("cancelled");
      await command(author, pulls.description, cancelled);
      const ref = (input: typeof first) => ({
        issueId: input.issueId,
        requestId: input.requestId,
      });
      await command(author, pulls.cancelDescription, ref(cancelled));
      const preCancelled = make("already stopped");
      await command(author, pulls.cancelDescription, ref(preCancelled));
      expect(await author(pulls.description.name, preCancelled)).toMatchObject({
        status: 409,
        value: { error: { code: "cancelled" } },
      });
      expect(
        await author(pulls.description.name, { ...first, commitMessages: [] }),
      ).toMatchObject({ status: 409, value: { error: { code: "conflict" } } });
      await command(author, issues.update, {
        threadId: issue.threadId,
        title: "Changed after enqueue",
      });
      broken = false;
      if (repair === "new default")
        await command(author, aiModelCommands.setDefault, {
          aiModelId: alternate.id,
          modelId: "alternate",
        });
      else
        await command(author, aiModelCommands.update, {
          aiModelId: model.id,
          apiKey: randomUUID(),
        });
      for (const [input, send] of [
        [first, author],
        [second, reviewer],
      ] as const) {
        await expect
          .poll(() => send("projects.pull.descriptionStatus", ref(input)), {
            timeout: 15000,
          })
          .toMatchObject({
            status: 200,
            value: { state: "ready", description: "Recovered description" },
          });
      }
      expect(calls).toHaveLength(4);
      expect(calls[2]?.prompt).toContain("Between descriptions");
      expect(
        (await command(author, issues.get, { threadId: middle.threadId }))
          .title,
      ).toBe("Recovered queue title");
      expect([...new Set(calls.slice(1).map((c) => c.model))]).toEqual([
        repair === "new default" ? "alternate" : "description-model",
      ]);
      for (const [i, label] of ["first", "second"].entries()) {
        expect(calls[i * 2 + 1]?.prompt).toContain("retained-diff-" + label);
        expect(calls[i * 2 + 1]?.prompt).toContain("Original commit " + label);
        expect(calls[i * 2 + 1]?.prompt).not.toContain("Changed after enqueue");
      }
      expect(
        await author("projects.pull.descriptionStatus", ref(cancelled)),
      ).toMatchObject({ status: 200, value: { state: "cancelled" } });
      const flight = make("inflight");
      const response = reviewer(pulls.description.name, flight);
      try {
        await expect.poll(() => !!release).toBe(true);
        await command(author, projects.changeMember, {
          projectId: project.id,
          userId: scenario.identities.reviewer,
          role: null,
        });
      } finally {
        release?.();
      }
      expect([403, 404]).toContain((await response).status);
      expect([403, 404]).toContain(
        (await reviewer(pulls.descriptionStatus.name, ref(second))).status,
      );
    } finally {
      release?.();
      provider.closeAllConnections();
      await new Promise<void>((resolve) => provider.close(() => resolve()));
    }
  });

for (const recovery of [
  "repair",
  "new default",
  "revoked while waiting",
] as const) {
  test(
    "guards PR Summary revisions and permissions across workspace model recovery: " +
      recovery,
    async ({ scenario, members, workspaceURL }) => {
      test.setTimeout(165_000);
      const {
        author,
        reviewer,
        issue,
        project,
        identities,
        github,
        repository,
        runLocal,
      } = scenario;
      const branch = await pushIssueBranch(scenario, issue.threadId);
      await command(author, issues.update, {
        threadId: issue.threadId,
        title: "Original Summary Issue title",
      });
      const pullId = randomUUID(),
        ref = { pullId };
      let mode: "fail" | "ready" | "hold" = "fail";
      let release: (() => void) | undefined;
      const received: { model: string; prompt: string; at: number }[] = [];
      const provider = createServer(async (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url?.endsWith("/models"))
          return res.end(
            JSON.stringify({ data: [{ id: "first" }, { id: "next" }] }),
          );
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        const prompt = body.messages[0].content;
        let content = "OK";
        if (prompt.includes("Group the changes")) {
          received.push({ model: body.model, prompt, at: Date.now() });
          if (mode === "fail") {
            res.writeHead(401);
            return res.end("{}");
          }
          if (mode === "hold")
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          content = JSON.stringify([
            {
              title: "Summary " + received.length,
              description: "Release notes",
              changes: [{ path: selectedPath, startLine: 1, endLine: 1 }],
            },
          ]);
        }
        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content } }],
          }),
        );
      });
      let ownerSocket: WebSocket | undefined;
      provider.listen(0, "127.0.0.1");
      try {
        await once(provider, "listening");
        const addr = provider.address();
        if (!addr || typeof addr === "string")
          throw Error("Expected fixture port");
        const add = (modelId: string) =>
          command(author, aiModelCommands.create, {
            scope: "workspace",
            provider: "compatible",
            method: "api_key",
            apiKey: randomUUID(),
            baseUrl: "http://127.0.0.1:" + addr.port + "/v1",
            models: [{ modelId, alias: modelId }],
          });
        const first = await add("first"),
          next = await add("next");
        await command(author, aiModelCommands.setDefault, {
          aiModelId: first.id,
          modelId: "first",
        });
        const original = await command(author, pulls.create, {
          id: pullId,
          issueId: issue.threadId,
          body: "Summary PR description with context",
          draft: true,
        });
        const summary = (session: Session, regenerate = false) =>
          command(session, reviewDetails.summary, { pullId, regenerate });
        // Creation alone triggers the first call. Reading a failed summary must not enqueue another one.
        await expect.poll(() => received.length).toBe(1);
        await expect
          .poll(() => summary(author))
          .toMatchObject({ state: "failed", sections: [] });
        expect(received[0]?.prompt).toContain(
          "Summary PR description with context",
        );
        expect(received[0]?.prompt).toContain("Original Summary Issue title");
        expect(received[0]?.prompt).toContain("Publish selected release notes");
        expect(received[0]?.prompt).toContain(selectedPath);
        expect(received[0]?.prompt).toContain(original.title);
        await command(reviewer, issues.update, {
          threadId: issue.threadId,
          title: "After outage",
        });
        mode = "ready";
        if (recovery === "repair")
          await command(author, aiModelCommands.update, {
            aiModelId: first.id,
            apiKey: randomUUID(),
          });
        else
          await command(author, aiModelCommands.setDefault, {
            aiModelId: next.id,
            modelId: "next",
          });
        // Repair replays the preserved source even before any client requests another read.
        await expect.poll(() => received.length, { timeout: 15000 }).toBe(2);
        await expect
          .poll(() => summary(reviewer))
          .toMatchObject({
            state: "ready",
            headSha: original.headSha,
            sections: [{ title: "Summary 2" }],
          });
        expect(received[1]?.prompt).toBe(received[0]?.prompt);
        expect(received[1]?.model).toBe(
          recovery === "repair" ? "first" : "next",
        );
        const advance = async (label: string) => {
          await writeFile(
            join(repository.worktree, selectedPath),
            label + "\n",
          );
          await runLocal("local.commitAndPush", {
            branch,
            paths: [selectedPath],
            message: label,
          });
          const sha = await repository.ref(branch);
          github.head(sha);
          return sha;
        };
        if (recovery === "repair") {
          mode = "hold";
          await summary(reviewer, true);
          await expect.poll(() => !!release).toBe(true);
          await advance("Intermediate change");
          await command(author, pulls.refresh, ref);
          mode = "ready";
          release?.();
          release = undefined;
          await expect
            .poll(() => summary(author))
            .toMatchObject({
              state: "updating",
              headSha: original.headSha,
              sections: [{ title: "Summary 2" }],
            });
          const latest = await advance("Latest change for Summary");
          const lastPush = Date.now();
          await command(author, pulls.refresh, ref);
          await expect
            .poll(() => received.length, {
              timeout: 135000,
              intervals: [1000, 5000, 10000],
            })
            .toBe(4);
          expect(received[3]?.at).toBeGreaterThanOrEqual(lastPush + 120000);
          expect(received[3]?.prompt).toContain("Latest change for Summary");
          await expect
            .poll(() => summary(author))
            .toMatchObject({
              state: "ready",
              headSha: latest,
              sections: [{ title: "Summary 4" }],
            });
          mode = "fail";
          await summary(author, true);
          await expect
            .poll(() => summary(author))
            .toMatchObject({ state: "failed", headSha: latest });
          const outageHead = await advance(
            "Commit while the summary model was offline",
          );
          mode = "ready";
          await command(author, aiModelCommands.update, {
            aiModelId: first.id,
            apiKey: randomUUID(),
          });
          const updating = await summary(author);
          expect(updating).toMatchObject({
            state: "updating",
            headSha: latest,
            sections: [{ title: "Summary 4" }],
          });
          await summary(author, true);
          await expect
            .poll(() => summary(author), { timeout: 15000 })
            .toMatchObject({
              state: "ready",
              headSha: outageHead,
              sections: [{ title: "Summary 6" }],
            });
          expect(received.at(-1)?.prompt).toContain(
            "Commit while the summary model was offline",
          );
          await command(author, pulls.refresh, ref);
          expect(await summary(author)).toMatchObject({
            state: "ready",
            headSha: outageHead,
            sections: [{ title: "Summary 6" }],
          });
          expect(received).toHaveLength(6);
        } else {
          const url = new URL("/api/events?after=0", workspaceURL);
          url.protocol = "ws:";
          ownerSocket = new WebSocket(url, {
            headers: { cookie: await members.cookie("author") },
          });
          const visible: {
            sequence: number;
            type: string;
            payload?: { pullId?: string };
          }[] = [];
          ownerSocket.on("message", (raw) =>
            visible.push(JSON.parse(raw.toString())),
          );
          await once(ownerSocket, "open");
          mode = recovery === "new default" ? "hold" : "fail";
          await summary(reviewer, true);
          if (recovery === "new default")
            await expect.poll(() => !!release).toBe(true);
          else
            await expect
              .poll(() => summary(reviewer))
              .toMatchObject({ state: "failed" });
          await command(author, projects.changeMember, {
            projectId: project.id,
            userId: identities.reviewer,
            role: null,
          });
          mode = "ready";
          release?.();
          release = undefined;
          if (recovery === "revoked while waiting") {
            await command(author, aiModelCommands.update, {
              aiModelId: next.id,
              apiKey: randomUUID(),
            });
            // A later workspace job provides a FIFO barrier for the denied summary.
            const requestId = randomUUID();
            const accepted = await command(author, pulls.description, {
              issueId: issue.threadId,
              requestId,
              diffs: [],
              commitMessages: ["After revoked summary"],
            });
            if (accepted.pendingId)
              await expect
                .poll(
                  () =>
                    command(author, pulls.descriptionStatus, {
                      issueId: issue.threadId,
                      requestId,
                    }),
                  { timeout: 15000 },
                )
                .toMatchObject({ state: "ready" });
          }
          expect((await reviewer(reviewDetails.summary.name, ref)).status).toBe(
            404,
          );
          await expect
            .poll(() => summary(author))
            .toMatchObject({
              state: "failed",
              sections: [{ title: "Summary 2" }],
            });
          await expect
            .poll(
              () => {
                const removal = visible.findLast(
                  (e) => e.type === "projects.memberUpdated",
                );
                return (
                  !!removal &&
                  visible.some(
                    (e) =>
                      e.sequence > removal.sequence &&
                      e.type === "pullRequest.summaryUpdated" &&
                      e.payload?.pullId === pullId,
                  )
                );
              },
              { timeout: 15000 },
            )
            .toBe(true);
          await summary(author, true);
          await expect
            .poll(() => summary(author), { timeout: 15000 })
            .toMatchObject({
              state: "ready",
              sections: [{ title: "Summary 4" }],
            });
          expect(received).toHaveLength(4);
          if (recovery === "new default") {
            // Summary may observe a push before the regular PR poll sees that head.
            const unseen = await advance("Summary observed this head first");
            await summary(author, true);
            const expected = {
              state: "ready",
              headSha: unseen,
              sections: [{ title: "Summary 5" }],
            };
            await expect
              .poll(() => summary(author), { timeout: 15000 })
              .toMatchObject(expected);
            await command(author, pulls.refresh, ref);
            expect(await summary(author)).toMatchObject(expected);
            expect(received).toHaveLength(5);
          }
        }
      } finally {
        ownerSocket?.close();
        release?.();
        provider.closeAllConnections();
        await new Promise<void>((resolve) => provider.close(() => resolve()));
      }
    },
  );
}

test("03 PR-17 offers a streamed file resolution only for the current conflicting revisions", async ({
  scenario,
  members,
  workspaceURL,
}) => {
  const { author, reviewer, issue, project, repository, github, runLocal } =
    scenario;
  const { pullId, headSha } = await openCompletion(scenario);
  const { branch } = await command(author, issues.get, {
    threadId: issue.threadId,
  });
  const original = await repository.ref(baseBranch);
  expect(branch).toBeTruthy();
  const folder = repository.worktree;
  await git(folder, "switch", baseBranch);
  await writeFile(
    join(folder, selectedPath),
    "Change from the default branch.\n",
  );
  await git(folder, "add", "--", selectedPath);
  await git(folder, "commit", "-m", "Update default");
  await git(folder, "push", "origin", baseBranch);
  await git(folder, "switch", String(branch));
  const base = await repository.ref(baseBranch);
  expect(base).not.toBe(original);
  github.protection.mergeStateStatus = "DIRTY";

  const ref = { pullId, expectedHeadSha: headSha };
  expect(await command(reviewer, pulls.prepareBaseMerge, ref)).toEqual({
    ...ref,
    expectedBaseSha: base,
    projectId: project.id,
    branch,
    baseBranch,
  });
  const accountId = scenario.identities.author;
  const target = {
    ...ref,
    expectedBaseSha: base,
    expectedMemberId: accountId,
    branch,
  };
  const started = await runLocal("local.startBaseMerge", target);
  assert(
    started && "mergeId" in started && typeof started.mergeId === "string",
  );
  const handle = { ...target, mergeId: started.mergeId };
  const file = await runLocal("local.readBaseMergeFile", {
    ...handle,
    path: selectedPath,
  });
  assert(
    file && "state" in file && file.state === "unmerged" && "revision" in file,
  );
  expect(file.base).toBe("Change from the default branch.\n");
  expect(file.issue).toBe(selectedContent);

  const seen: string[] = [];
  const proposal = "Combined issue and default changes.\n";
  const mock = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "project-flow" }] }));
      return;
    }
    let body = "";
    for await (const part of req) body += part;
    const input = JSON.parse(body);
    if (!input.stream) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: "Ready" } }] }));
      return;
    }
    seen.push(input.messages[0].content);
    res.setHeader("Content-Type", "text/event-stream");
    for (const content of ["Combined ", "issue and default changes.\n"])
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
      );
    res.end("data: [DONE]\n\n");
  });
  const listening = once(mock, "listening");
  mock.listen(0, "127.0.0.1");
  await listening;
  try {
    const address = mock.address();
    if (!address || typeof address === "string") throw Error("Listen failed");
    const { model } = await command(author, modelCommands.get, {});
    if (!model) throw Error("Fixture model missing");
    await command(author, modelCommands.set, {
      id: model.id,
      modelId: "project-flow",
      alias: "Resolution fixture",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      apiKey: randomUUID(),
    });
    const request = {
      ...ref,
      expectedBaseSha: base,
      path: file.path,
      ancestor: file.ancestor,
      issue: file.issue,
      base: file.base,
    };
    const response = await fetch(
      new URL(`/api/commands/${pulls.suggestResolution.name}`, workspaceURL),
      {
        method: "POST",
        headers: {
          cookie: await members.cookie("author"),
          Origin: new URL(workspaceURL).origin,
          Accept: "application/x-ndjson",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(request),
      },
    );
    const wire = await response.text();
    expect(response.status, wire).toBe(200);
    const frames = wire
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(frames).toEqual([
      { type: "delta", text: "Combined " },
      { type: "delta", text: "issue and default changes.\n" },
      { type: "done", result: { content: proposal } },
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(JSON.stringify(file.issue));
    expect(seen[0]).toContain(JSON.stringify(file.base));
    expect(seen[0]).toContain("Completion retry");
    expect(await repository.ref(String(branch))).toBe(headSha);

    expect(
      (
        await author(pulls.suggestResolution.name, {
          ...request,
          expectedBaseSha: original,
        })
      ).status,
    ).toBe(409);
    await command(reviewer, projects.leave, { projectId: project.id });
    expect((await reviewer(pulls.suggestResolution.name, request)).status).toBe(
      404,
    );
    expect(seen).toHaveLength(1);

    await runLocal("local.writeResolution", {
      ...handle,
      path: file.path,
      content: proposal,
      revision: file.revision,
    });
    const completed = await runLocal("local.completeBaseMerge", handle);
    assert(
      completed && "sha" in completed && typeof completed.sha === "string",
    );
    expect(await repository.ref(String(branch))).toBe(completed.sha);
    expect(
      await git(repository.bare, "show", `${completed.sha}:${file.path}`),
    ).toBe(proposal);
    expect(await repository.ref(baseBranch)).toBe(base);
  } finally {
    mock.closeAllConnections();
    await new Promise<void>((resolve) => mock.close(() => resolve()));
  }
});
