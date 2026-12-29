import { execFileSync, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import {
  attachmentChunkBytes,
  conversationCommands as chat,
} from "@work-system/protocol/conversations";
import {
  githubCommands,
  managementCommands,
} from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { test as base } from "../../web/browser/home-project-fixture";

export function sender(request: APIRequestContext, origin: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Use an isolated loopback workspace.");
  return async (name: string, body: unknown) => {
    // The fixture can idle through an entire simulator interaction. Do not
    // reuse a closing socket or retry a command that might already be stored.
    const response = await request
      .post(`${origin}/api/commands/${name}`, {
        data: body,
        headers: { Connection: "close" },
        maxRetries: 0,
      })
      .catch((error: unknown) => {
        // Playwright's call log includes the fixture member's session cookie.
        const reason =
          error instanceof Error
            ? error.message.split("\n")[0]
            : "Request failed";
        throw new Error(`${name}: ${reason}`);
      });
    const value = await response.json();
    if (!response.ok())
      throw Error(
        name +
          " returned " +
          response.status() +
          " " +
          String(value?.error?.message ?? ""),
      );
    return value;
  };
}

type Sender = ReturnType<typeof sender>;
export interface Scenario {
  origin: string;
  exerciseRecovery(): Promise<string>;
  rejectNextPost(): Promise<string>;
  pauseDirectory(): Promise<{ busy: Promise<string>; release(): void }>;
  closeIdleConnections(): Promise<string>;
  holdDelivery(): Promise<{
    stored: Promise<string>;
    release(lost?: boolean): void;
  }>;
  connectAgent(): Promise<string>;
  answerMention(): Promise<string>;
  linkOnEdit(
    kind: "files" | "data" | "mixed",
    state: "draft" | "open" | "merged",
  ): Promise<string>;
  issueResponses: number[];
  sendResponses: number[];
  issueAttempts: unknown[];
  mediaResponses: number[];
  rowResponses: number[];
  owner: Sender;
  guest: Sender;
  email: string;
  password: string;
  memberId: string;
  peerId: string;
  minaId: string;
  peerEmail: string;
  peerPassword: string;
  projectId: string;
  channelId: string;
  threadId: string;
  timelineId: string;
  spacingId: string;
  replyId: string;
  directId: string;
  database: string;
}
function id() {
  const time = Date.now().toString(16).padStart(12, "0");
  return `${time.slice(0, 8)}-${time.slice(8)}-7${randomUUID().slice(15)}`;
}
function pdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    ...[6, 7].map(
      (index) =>
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 380 490] /Resources << /Font << /F1 5 0 R >> >> /Contents " +
        index +
        " 0 R >>",
    ),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...["June campaign", "Revenue by region"].map((heading, i) => {
      const line =
        "BT /F1 24 Tf 26 437 Td (" +
        heading +
        ") Tj /F1 13 Tf 0 -32 Td (Northwind    /    June 2026    /    " +
        (i + 1) +
        ") Tj 0 -82 Td (Launch budget        12,400 USD) Tj 0 -28 Td (Campaign owner       Anna Park) Tj ET";
      return `<< /Length ${line.length} >>\nstream\n${line}\nendstream`;
    }),
  ];
  let file = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, content] of objects.entries()) {
    offsets.push(file.length);
    file += `${index + 1} 0 obj\n${content}\nendobj\n`;
  }
  const xref = file.length;
  return Buffer.from(
    file +
      "xref\n0 8\n0000000000 65535 f \n" +
      offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("") +
      "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n" +
      xref +
      "\n%%EOF\n",
  );
}
export function silentAudio(size = 44 + 32000) {
  const data = Buffer.alloc(size);
  data.write("RIFF", 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(16000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(data.length - 44, 40);
  return data;
}
export async function readerSample(name: "intro.mp4" | "안내서.pdf") {
  const checkedIn = await readFile(
    new URL(
      `../../../packages/ui/src/screens/plugin/samples/${name}`,
      import.meta.url,
    ),
  );
  const downloaded = process.env.MOBILE_GITHUB_SAMPLES;
  if (!downloaded) return checkedIn;
  const remote = await readFile(join(downloaded, name));
  if (!remote.equals(checkedIn))
    throw Error("The GitHub blob differs from the committed reader sample.");
  return remote;
}

export const reportPath = "reports/Sales by region.md";
export const reportText = [
  "# Sales by region",
  '{% big_value metric="revenue" /%}',
  '{% dropdown id="market" data="sales.orders" value_column="region" /%}',
  [
    "```sql orders",
    "select region, sum(total) as revenue from sales.orders",
    "where region = {{ market | 'Seoul' }} group by region",
    "```",
  ].join("\n"),
  '{% bar_chart data="orders" x="region" y="revenue" /%}',
].join("\n\n");

async function files(cwd: string, bare: string) {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
  for (const folder of ["reports", "assets", "src"])
    await mkdir(join(cwd, folder), { recursive: true });
  await writeFile(
    join(cwd, "README.md"),
    "# June campaign\n\nNorthwind launch notes for the **dashboard** and mobile clients.\n\n## This week\n\n- [x] Review the copy\n- [ ] Confirm the launch date\n\n| Channel | Budget |\n|---|---:|\n| Search | $6,400 |\n| Social | $6,000 |\n\n[Release notes](reports/Release%20notes.md)\n\n서울 캠페인 · June 2026\n",
  );
  await writeFile(
    join(cwd, "reports/Release notes.md"),
    "## Release notes\n\n- Revised the campaign budget\n- Added regional delivery dates\n",
  );
  await writeFile(
    join(cwd, "src/stats.ts"),
    "export const total = (values: number[]) =>\n  values.reduce((sum, n) => sum + n, 0);\n",
  );
  await writeFile(join(cwd, "assets/Campaign.pdf"), pdf());
  await writeFile(join(cwd, "assets/Outline.wav"), silentAudio());
  if (process.env.MOBILE_MEDIA_LIMITS === "1") {
    await writeFile(
      join(cwd, "assets/Long recording.wav"),
      silentAudio(100 * 1024 ** 2),
    );
    await writeFile(
      join(cwd, "assets/Too large.pdf"),
      Buffer.alloc(50 * 1024 ** 2 + 1),
    );
  }
  await writeFile(
    join(cwd, "assets/intro.mp4"),
    await readerSample("intro.mp4"),
  );
  await writeFile(
    join(cwd, "assets/안내서.pdf"),
    await readerSample("안내서.pdf"),
  );
  await writeFile(
    join(cwd, "assets/intro.vtt"),
    "WEBVTT\n\n00:00.000 --> 00:00.850\nNorthwind launch\n\n00:01.300 --> 00:03.000\n서울 캠페인 · Budget and schedule for this week's launch in the city centre.\nConfirm the updated copy before the final review.\n",
  );
  await writeFile(
    join(cwd, "assets/Cover.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 340" width="520" height="340"><rect width="520" height="340" fill="#e7edf6"/><circle cx="260" cy="154" r="96" fill="#eead6a"/><path fill="#1a4c49" d="M0 230L130 120L290 265 410 155 520 261V340H0Z"/><path fill="#376e63" d="M0 260L98 218L215 268 391 241 520 290V340H0Z"/></svg>',
  );
  if (process.env.WORK_SYSTEM_REFERENCE_PACKAGES)
    await writeFile(join(cwd, reportPath), reportText);
  git("add", "--", "README.md", "assets", "reports", "src");
  git("commit", "-m", "Add mobile review samples");
  git("push", bare, "main");
}
async function table(owner: Sender, member: string) {
  const db = rdbCommands.list.output
    .parse(await owner("rdb.list", {}))
    .rdbs.find((v) => v.kind === "builtin");
  if (!db) throw Error("Expected the isolated built-in database.");
  const rdb = db.id;
  await owner("rdb.update", {
    rdbId: rdb,
    display_name: "Warehouse",
    require_review: false,
  });
  const scope = { rdb, branch: "original", local_changes: [] };
  async function apply(name: string, extra: object) {
    const { changes } = await owner(name, { ...scope, ...extra });
    const targetId = id();
    const dataChanges = changes.map(
      (change: Record<string, unknown>, i: number) => {
        const { branch: _, ...rest } = change;
        const row = change.op === "insert";
        const pk =
          row && Array.isArray(change.primaryKey) ? change.primaryKey : [];
        return {
          ...rest,
          ...(row
            ? {
                targetKind: "table",
                primaryKey: pk.length
                  ? Object.fromEntries(
                      pk.map((key: string) => [
                        key,
                        (change.after as Record<string, unknown>)[key],
                      ]),
                    )
                  : undefined,
              }
            : {}),
          id: id(),
          seq: i + 1,
          targetId: change.targetId ?? targetId,
          version: 1,
          recordedBy: member,
          recordedAgent: null,
          recordedAt: new Date().toISOString(),
        };
      },
    );
    if (
      (await owner("data.apply", { dataChanges, rdb, requestId: id() }))
        .state !== "applied"
    )
      throw Error("Fixture changes failed.");
  }
  await apply("entity.save", {
    name: "customers",
    definition: {
      display_name: "Customers",
      description: "Customers in the sales report",
      synonyms: [],
      key_schema: "sales",
      key_table: "orders",
      key_columns: ["id"],
      label_column: "customer",
    },
  });
  await apply("metricView.save", {
    name: "Monthly revenue",
    yaml: "base: sales.orders\ndimensions:\n  region: region\nmetrics:\n  revenue:\n    label: Revenue\n    sql: sum(total)\n",
  });
  return rdb;
}

export const test = base.extend<{ scenario: Scenario }>({
  scenario: async (
    { workspaceDataDir, projectFlow, playwright, modelProvider },
    use,
  ) => {
    const work = join(workspaceDataDir, "sample-phone-only");
    await mkdir(work);
    const env = {
      ...process.env,
      WORK_SYSTEM_DATA_DIR: work,
    } as NodeJS.ProcessEnv;
    delete env.DATABASE_URL;
    const child = fork(
      fileURLToPath(new URL("./server.mjs", import.meta.url)),
      [],
      {
        cwd: fileURLToPath(new URL("../../server/", import.meta.url)),
        execArgv: ["--import", "tsx"],
        env,
      },
    );
    const out = once(child, "exit");
    const receive = async () => {
      while (true) {
        const message = await Promise.race([
          once(child, "message").then(([v]): unknown => v),
          out.then(() => {
            throw Error("The mobile fixture stopped early");
          }),
        ]);
        if (typeof message === "string") return message;
      }
    };
    const workspaceURL = await receive();
    const mediaResponses: number[] = [];
    const issueResponses: number[] = [];
    const rowResponses: number[] = [];
    const sendResponses: number[] = [];
    const issueAttempts: unknown[] = [];
    child.on("message", (event: unknown) => {
      if (
        event &&
        typeof event === "object" &&
        "sendStatus" in event &&
        typeof event.sendStatus === "number"
      )
        sendResponses.push(event.sendStatus);
      if (event && typeof event === "object" && "issueAttempt" in event)
        issueAttempts.push(event.issueAttempt);
      if (
        event &&
        typeof event === "object" &&
        "mediaStatus" in event &&
        typeof event.mediaStatus === "number"
      )
        mediaResponses.push(event.mediaStatus);
      if (
        event &&
        typeof event === "object" &&
        "rowsStatus" in event &&
        typeof event.rowsStatus === "number"
      )
        rowResponses.push(event.rowsStatus);
      if (
        event &&
        typeof event === "object" &&
        "issueStatus" in event &&
        typeof event.issueStatus === "number"
      ) {
        issueResponses.push(event.issueStatus);
      }
    });
    const contexts = await Promise.all(
      [0, 1, 2].map(() => playwright.request.newContext()),
    );
    const [main, peer, second] = contexts;
    if (!main || !peer || !second) throw Error("Missing API clients.");
    const owner = sender(main, workspaceURL),
      guest = sender(peer, workspaceURL);
    const email = "jinsu@example.test",
      password = randomUUID();
    try {
      const { repository, github } = projectFlow;
      await files(repository.worktree, repository.bare);
      const self = account.createOwner.output.parse(
        await owner(account.createOwner.name, {
          workspaceName: "Northwind",
          name: "Jinsu Choi",
          email,
          password,
        }),
      );
      const memberId = self.member.id;
      const seeded = receive();
      child.send("seed");
      await seeded;
      await owner("workspace_model.set", {
        baseUrl: modelProvider.url,
        modelId: "fixture",
        alias: "Fixture",
        apiKey: modelProvider.key,
      });
      async function invite(
        client: Sender,
        email: string,
        name: string,
        secret = randomUUID(),
      ) {
        const invite = await owner(account.createInvite.name, { email });
        const token = new URL(invite.link).pathname.split("/").pop();
        const user = account.acceptInvite.output.parse(
          await client(account.acceptInvite.name, {
            token,
            name,
            password: secret,
          }),
        );
        return user.member.id;
      }
      const peerEmail = "anna@example.test";
      const peerPassword = randomUUID();
      const peerId = await invite(guest, peerEmail, "Anna Park", peerPassword);
      const minaId = await invite(
        sender(second, workspaceURL),
        "mina@example.test",
        "Mina Kim",
      );
      await owner(githubCommands.setup.name, {
        ...github.config,
        callback: new URL("/github/callback", workspaceURL).href,
      });
      for (const [client, actor] of [
        [owner, "author"],
        [guest, "reviewer"],
        [sender(second, workspaceURL), "third"],
      ] as const) {
        const auth = new URL(
          (await client(githubCommands.authorize.name, {})).url,
        );
        const challenge = auth.searchParams.get("code_challenge");
        if (!challenge) throw Error("Missing challenge.");
        await client(githubCommands.connect.name, {
          state: auth.searchParams.get("state"),
          code: github.code(actor, challenge),
        });
      }
      const project = await owner(managementCommands.create.name, {
        name: "Dashboard",
        identifier: "DSH",
        repository: repositoryName,
        visibility: "public",
        memberIds: [peerId, minaId],
      });
      const projectId = project.id;
      const create = async (name: string, projectId?: string) =>
        chat.createChannel.output.parse(
          await owner(chat.createChannel.name, { name, projectId }),
        );
      await create("announcements");
      await create("design");
      const channelId = (await create("discussion", projectId)).id;
      await owner(chat.addMembers.name, {
        channelId,
        memberIds: [peerId, minaId],
      });
      const message = async (actor: Sender, body: string, extra: object = {}) =>
        chat.createThread.output.parse(
          await actor(chat.createThread.name, {
            channelId,
            id: randomUUID(),
            body,
            ...extra,
          }),
        );
      const threadId = (
        await message(
          guest,
          "Kicking off the mobile pass on the client dashboard. KPI cards collapse to two columns under 600 px and the revenue chart moves below them.\n\n[@Jinsu Choi](member://" +
            memberId +
            ") can you take the table view?",
          {
            issue: {
              title: "Redesign the client dashboard",
              priority: "high",
              status: "todo",
              assigneeId: memberId,
            },
          },
        )
      ).id;
      const replyId = (
        await message(
          sender(second, workspaceURL),
          "The table can stay above the fold if the labels wrap.",
          { parentThreadId: threadId },
        )
      ).id;
      await message(owner, "I’ll check the numbers.", {
        parentThreadId: threadId,
      });
      await owner(chat.addReaction.name, { threadId, emoji: "👍" });
      await guest(chat.addReaction.name, { threadId, emoji: "🎉" });
      await owner(chat.save.name, { threadId });
      await owner(chat.follow.name, { threadId });
      const timelineId = (
        await message(owner, "Can you review the timeline before Friday?")
      ).id;
      const spacingId = (
        await message(
          guest,
          "Spacing tokens are updated. Dark mode screenshots are in #design-review.",
        )
      ).id;
      const directId = (await owner(chat.openDirect.name, { memberId: peerId }))
        .id;
      await message(guest, "Are we ready for the review?", {
        channelId: directId,
      });
      await owner(chat.createGroup.name, {
        memberIds: [peerId, minaId],
        name: "Launch team",
      });
      const samples = await create("campaign-files");
      const upload = async (name: string, bytes: Buffer) => {
        const fileId = randomUUID();
        for (
          let offset = 0;
          offset < bytes.length;
          offset += attachmentChunkBytes
        ) {
          await owner(chat.upload.name, {
            id: fileId,
            name,
            size: bytes.length,
            offset,
            data: bytes
              .subarray(offset, offset + attachmentChunkBytes)
              .toString("base64"),
          });
        }
        return `[${name}](attachment://${fileId})`;
      };
      const links = [
        await upload("Campaign.pdf", pdf()),
        await upload("Outline.wav", silentAudio()),
        await upload(
          "Campaign notes.md",
          Buffer.from("# Campaign notes\n\nThis is a read-only attachment."),
        ),
      ];
      await message(
        owner,
        ["Assets for the June campaign", ...links].join("\n\n"),
        { channelId: samples.id },
      );
      const database = await table(owner, memberId);
      await use({
        origin: workspaceURL,
        exerciseRecovery() {
          const result = receive();
          child.send("recovery");
          return result;
        },
        rejectNextPost() {
          const ready = receive();
          child.send("reject-next-post");
          return ready;
        },
        async pauseDirectory() {
          const ready = receive();
          child.send("pause-directory");
          if ((await ready) !== "directory-ready")
            throw Error("Failed to pause the directory");
          return {
            busy: receive(),
            release: () => child.send("resume-directory"),
          };
        },
        async closeIdleConnections() {
          const closed = receive();
          child.send("close-idle");
          return closed;
        },
        async holdDelivery() {
          const ready = receive();
          child.send("hold-delivery");
          if ((await ready) !== "delivery-ready")
            throw Error("Could not delay the reply");
          return {
            stored: receive(),
            release: (lost = false) =>
              child.send(lost ? "lose-delivery" : "resume-delivery"),
          };
        },
        connectAgent() {
          const result = receive();
          child.send({ connectAgent: memberId });
          return result;
        },
        answerMention() {
          const result = receive();
          child.send("answerMention");
          return result;
        },
        mediaResponses,
        rowResponses,
        sendResponses,
        issueResponses,
        issueAttempts,
        linkOnEdit(kind, state) {
          const result = receive();
          child.send({
            linkOnEdit: {
              projectId,
              database,
              targetId: id(),
              channelId,
              issueId: threadId,
              authorId: peerId,
              kind,
              state,
            },
          });
          return result;
        },
        owner,
        guest,
        email,
        password,
        memberId,
        peerId,
        minaId,
        peerEmail,
        peerPassword,
        projectId,
        channelId,
        threadId,
        timelineId,
        spacingId,
        replyId,
        directId,
        database,
      });
    } finally {
      await Promise.all(contexts.map((c) => c.dispose()));
      if (child.connected) child.disconnect();
      await out;
    }
  },
});
