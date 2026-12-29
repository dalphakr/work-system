import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, type Response } from "@playwright/test";
import {
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import { attachFiles, createMixed } from "@work-system/protocol/mixed-pull";
import { issueCommands, pullCommands } from "@work-system/protocol/projects";
import { insertRow } from "@work-system/protocol/row-edits";
import { createSchema } from "@work-system/protocol/schema-create";
import { createTable } from "@work-system/protocol/table-create";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Use the isolated Swift workspace host.");
type Change = { id: string; targetId: string; version: number; op: string };
type Snapshot = { hash: string; changes: Change[] };
function id() {
  const time = Date.now().toString(16).padStart(12, "0");
  return `${time.slice(0, 8)}-${time.slice(8)}-7${randomUUID().slice(15)}`;
}
const exact = (name: string) => ({ name, exact: true });
const button = (page: Page, name: string) =>
  page.getByRole("button", exact(name)).filter({ visible: true }).last();
function capture(page: Page, name: string) {
  if (
    process.env.IPAD_GE_CAPTURE === "1" ||
    (process.env.IPAD_GE_CAPTURE === "review" &&
      /-(?:peer-diff|review)$/.test(name))
  )
    return page.screenshot({
      path: test.info().outputPath(`${name}.png`),
      animations: "disabled",
    });
}
async function reply(response: Response) {
  if (!response.ok())
    throw Error(
      `${new URL(response.url()).pathname} failed with ${response.status()} ${(await response.text()).slice(0, 280)}`,
    );
  return response.json();
}
function posted(page: Page, name: string) {
  return page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === `/api/commands/${name}`,
    { timeout: 24000 },
  );
}

for (const visibility of ["public", "private", "attach"] as const) {
  test(`mixed ${visibility} PR uses one pushed selection and a matching journal receipt`, async ({
    page,
    browser,
    scenario,
    projectFlow,
  }) => {
    const {
      owner,
      guest,
      projectId,
      database: rdb,
      threadId,
      memberId,
      peerId,
    } = scenario;
    const { repository } = projectFlow;
    const host = await tablet(page, repository.bare);
    const identity = { expectedWorkspaceId: rdb, expectedMemberId: memberId };
    const scope = { ...identity, rdb, branch: threadId };
    const asset = (
      await readdir(new URL("../dist/assets/", import.meta.url))
    ).find((name) => /^dispatch-.*\.js$/.test(name));
    if (!asset) throw Error("The bundled tablet command export is missing.");
    const local = <T = unknown>(name: string, fields: object) =>
      page.evaluate(
        async ({ name, input, asset }) => {
          const client = await import(`/assets/${asset}`);
          try {
            return await client.tabletCommand(name, input);
          } catch (error) {
            if (error instanceof Error && "code" in error)
              throw Error(`${name} ${error.code} ${error.message}`);
            throw error;
          }
        },
        { asset, name, input: { ...fields, ...identity } },
      ) as Promise<T>;
    const read = () => local<Snapshot>("local.data.getChanges", scope);
    const record = async (snapshot: Snapshot, changes: unknown) =>
      local("local.data.record", {
        ...scope,
        baseHash: snapshot.hash,
        changes,
        requestId: id(),
      });
    const sent: string[] = [];
    const failures: string[] = [];
    page.setDefaultTimeout(13000);
    page.on("pageerror", (e) => failures.push(e.message.slice(0, 160)));
    page.on("response", (r) => {
      const path = new URL(r.url()).pathname;
      if (!r.ok() && r.status() !== 304 && path !== "/__ipad/disk")
        failures.push(`${r.status()} ${path}`);
    });
    page.on("request", (req) => {
      const path = new URL(req.url()).pathname;
      if (
        path === "/__ipad/git" &&
        req.postDataJSON().service === "git-receive-pack" &&
        req.postDataJSON().method === "POST"
      )
        sent.push("push");
      if (
        path === "/__ipad/runtime" &&
        req.postDataJSON().name === "projects.pull.reservePrivatePublication"
      )
        sent.push("reserve");
      if (
        [
          createMixed.name,
          attachFiles.name,
          "thread.publish",
          dataPullCommands.receipts.name,
        ].some((name) => path.endsWith(`/${name}`))
      )
        sent.push(path.split("/").at(-1) ?? "");
    });
    const privateDraft = visibility === "private";
    const attaching = visibility === "attach";
    const dataVersion = attaching ? 2 : 1;
    const table = "campaign_totals";
    const extra = "local_only";
    const file = "README.md",
      excluded = "draft.md";
    const root = join(host.work, "Documents", "fixture");
    const caption = privateDraft
      ? "Discuss the campaign allocation privately"
      : "Review the campaign allocation";
    const expectedFile = "# Campaign forecast\n\nSearch budget: $11,000.\n";
    const readAccess = async (pullId: string) =>
      pullCommands.get.output.parse(
        await guest(pullCommands.get.name, { pullId }),
      );
    try {
      await owner("rdb.addMembers", { rdbId: rdb, memberIds: [peerId] });
      const issue = issueCommands.branch.output.parse(
        await owner(issueCommands.branch.name, { threadId }),
      );
      const branch = issue.branch;
      if (!branch)
        throw Error("The fixture failed to create the issue branch.");
      const base = await repository.ref(branch);
      await connect(page, scenario);
      // Set up a real iPad checkout and journal. All selection, sending, approval
      // and visibility transitions below use the bundled desktop controls.
      await local("local.connectFolder", {
        projectId,
        method: "clone",
        grantId: "ipad-documents",
      });
      await local("local.setCurrentIssue", {
        projectId,
        branch,
        issueKey: issue.identifier,
        expectedBranch: "main",
      });
      await writeFile(join(root, file), expectedFile);
      await writeFile(join(root, excluded), "Keep this separate.\n");
      const address = { rdb, schema: "sales", table, branch: threadId };
      let existing: string | undefined;
      if (attaching) {
        const prior = await read();
        const proposal = createSchema.output.parse(
          await owner(createSchema.name, {
            rdb,
            branch: threadId,
            local_changes: prior.changes,
            schema: "campaign_archive",
          }),
        );
        await record(prior, proposal.changes);
        const recorded = await read();
        const seed = recorded.changes[0];
        if (!seed) throw Error("Missing schema proposal.");
        const initial = dataUploadReceipt.parse(
          await local("local.data.upload", {
            ...scope,
            baseHash: recorded.hash,
            targetIds: [seed.targetId],
            destination: "create_pull_request",
            body: "Add the campaign archive",
            draft: false,
          }),
        );
        expect(initial.dataVersion).toBe(1);
        existing = initial.requestId;
        expect(
          (await guest("thread.get", { threadId: existing })).thread.isPrivate,
        ).toBe(false);
        expect(await repository.ref(branch)).toBe(base);
      }
      const empty = await read();
      const ddl = createTable.output.parse(
        await owner(createTable.name, {
          ...address,
          local_changes: empty.changes,
          description: "Campaign allocations for review",
          columns: [
            { name: "id", type: "integer", primaryKey: true, nullable: false },
            { name: "channel", type: "text", nullable: false },
            { name: "amount", type: "integer" },
          ],
        }),
      );
      await record(empty, ddl.changes);
      const structure = await read();
      const first = structure.changes[0];
      if (!first) throw Error("No table recorded.");
      const inserted = insertRow.output.parse(
        await owner(insertRow.name, {
          ...address,
          local_changes: structure.changes,
          createdTable: {
            id: first.id,
            version: first.version,
            targetId: first.targetId,
          },
          values: { id: "42", channel: "Paid search", amount: "11000" },
        }),
      );
      await record(structure, inserted.changes);
      const rows = await read();
      const excludedSchema = createSchema.output.parse(
        await owner(createSchema.name, {
          rdb,
          branch: threadId,
          local_changes: rows.changes,
          schema: extra,
        }),
      );
      await record(rows, excludedSchema.changes);
      const selected = await read();
      const [definition, row, held] = selected.changes;
      if (!definition || !row || !held)
        throw Error("Incomplete mixed selection.");
      const accepted = [definition, row].map(({ id, version }) => ({
        id,
        version,
      }));
      const destinations = [...new Set([definition.targetId, row.targetId])];
      await page.goto(`${host.origin}/#/thread/${threadId}`);
      const composer = page.locator('[data-slot="composer"]:visible').last();
      await composer.locator('[contenteditable="true"]').first().tap();
      await page.getByRole("tab", exact("PR")).tap();
      const include = (name: string) =>
        page
          .getByRole("checkbox", exact(`Include ${name}`))
          .filter({ visible: true })
          .last();
      await expect(include(file)).toBeChecked({ timeout: 15000 });
      await expect(include(table)).toBeChecked({ timeout: 15000 });
      await include(excluded).uncheck();
      await include(extra).uncheck();
      if (privateDraft)
        await page
          .getByRole("checkbox", exact("Private"))
          .filter({ visible: true })
          .last()
          .check();
      await composer.locator('[contenteditable="true"]').first().fill(caption);
      if (!attaching)
        await page.getByRole("tab", exact("Ready for review")).tap();
      await expect(button(page, "Send")).toBeEnabled();
      await capture(page, `${visibility}-selection`);
      let pullId: string;
      let receipt: ReturnType<typeof dataUploadReceipt.parse>;
      let head: string;
      if (privateDraft) {
        const saved = posted(page, pullCommands.createPrivate.name);
        await button(page, "Send").tap();
        const response = await saved;
        const draft = pullCommands.createPrivate.output.parse(
          await reply(response),
        );
        pullId = draft.threadId;
        expect(response.request().postDataJSON()).toMatchObject({
          branch,
          paths: [file],
          data_targets: destinations,
        });
        expect(response.request().postDataJSON()).not.toHaveProperty(
          "data_changes",
        );
        await expect(guest("thread.get", { threadId: pullId })).rejects.toThrow(
          /404/,
        );
        expect(await repository.ref(branch)).toBe(base);
        expect(sent).toEqual([]);
        await page.goto(`${host.origin}/#/thread/${pullId}`);
        await expect(button(page, "Make public")).toBeEnabled();
        await expect(
          page.locator('[data-slot="data-diff"]:visible').first(),
        ).toContainText("Paid search");
        await capture(page, "private-draft");
        await button(page, "Make public").tap();
        const dialog = page
          .getByRole("dialog")
          .filter({ hasText: "Create this pull request?" });
        await expect(dialog).toContainText(branch);
        const confirm = dialog.getByRole(
          "button",
          exact("Create pull request"),
        );
        await expect(confirm).toBeEnabled();
        await capture(page, "private-confirm");
        const publishing = posted(page, "thread.publish");
        await confirm.tap();
        const response2 = await publishing;
        const result = await reply(response2);
        expect(result).toMatchObject({
          id: pullId,
          type: "pr",
          isPrivate: false,
        });
        head = response2.request().postDataJSON().expectedHeadSha;
        expect(response2.request().postDataJSON()).toMatchObject({
          expectedPaths: [file],
          publicationId: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
        receipt = dataUploadReceipt.parse(result.dataUpload);
        await expect(dialog).toBeHidden({ timeout: 16000 });
        expect(sent).toEqual(["reserve", "reserve", "push", "thread.publish"]);
      } else if (existing) {
        const attachingFiles = posted(page, attachFiles.name);
        await button(page, "Send").tap();
        const response = await attachingFiles;
        const ack = attachFiles.output.parse(await reply(response));
        expect(ack).toMatchObject({ pullId: existing, dataVersion: 2 });
        expect(response.request().postDataJSON()).toMatchObject({
          issueId: threadId,
          expectedDataVersion: 1,
          pullId: existing,
        });
        head = ack.headSha;
        pullId = ack.pullId;
        receipt = dataUploadReceipt.parse(ack.dataUpload);
        expect(receipt.requestId).toBe(
          response.request().postDataJSON().requestId,
        );
        await expect(
          page.locator('[data-slot="data-changes"]:visible').first(),
        ).toContainText(table, { timeout: 16000 });
        expect(sent).toEqual(["push", attachFiles.name]);
      } else {
        // Drop the successful response exactly once after the workspace commits.
        // An Add attempt must reconcile the old receipt rather than duplicate it.
        let postedReceipt: unknown;
        await page.route(
          `**/api/commands/${createMixed.name}`,
          async (route) => {
            const response = await route.fetch();
            if (!response.ok()) return route.fulfill({ response });
            postedReceipt = await response.json();
            await route.abort("failed");
          },
          { times: 1 },
        );
        await button(page, "Send").tap();
        const retry = button(page, "Retry upload");
        await expect(retry).toBeEnabled({ timeout: 23000 });
        const ack = createMixed.output.parse(postedReceipt);
        ({ pullId, headSha: head, dataUpload: receipt } = ack);
        await capture(page, "public-retry");
        expect((await read()).changes).toEqual(selected.changes);
        expect(
          await local("local.data.upload", {
            ...scope,
            destination: "add_to_pull_request",
            pullRequestId: pullId,
            expectedDataVersion: 1,
            baseHash: selected.hash,
            targetIds: destinations,
          }),
        ).toEqual(receipt);
        expect((await read()).changes).toEqual([held]);
        await retry.tap();
        await expect(
          page.locator('[data-slot="data-changes"]:visible').first(),
        ).toContainText(table, { timeout: 18000 });
        expect(sent).toEqual([
          "push",
          createMixed.name,
          dataPullCommands.receipts.name,
        ]);
      }
      expect(receipt).toMatchObject({ dataVersion, accepted });
      const recovered = dataPullCommands.receipts.output.parse(
        await owner(dataPullCommands.receipts.name, {
          issueId: threadId,
          pullRequestId: pullId,
          requestIds: [receipt.requestId],
        }),
      );
      expect(recovered.receipts).toEqual([receipt]);
      expect(await repository.ref(branch)).toBe(head);
      expect(await repository.changedPaths(base, head)).toEqual([file]);
      expect(await repository.ref("main")).toBe(base);
      expect((await read()).changes).toEqual([held]);
      expect(await readFile(join(root, excluded), "utf8")).toBe(
        "Keep this separate.\n",
      );
      const peerPull = await readAccess(pullId);
      expect(peerPull).toMatchObject({
        issueId: threadId,
        projectId,
        headSha: head,
        headBranch: branch,
        state: "open",
      });
      // This table only exists in the proposal. The PR's dataDiff endpoint
      // returns the submitted versions and their new-table references.
      const diff = await guest("dataDiff.get", {
        pullRequestId: pullId,
        rdb,
        schema: "sales",
        table,
        includeTableCreates: true,
        includeCreatedTableRefs: true,
      });
      expect(diff.changes).toMatchObject([
        { id: definition.id, version: definition.version, tableName: table },
        {
          id: row.id,
          version: row.version,
          after: {
            channel: { text: "Paid search" },
            amount: { text: "11000" },
          },
        },
      ]);
      expect(
        (await guest("table.list", { rdb, schema: "sales" })).tables,
      ).not.toContainEqual(expect.objectContaining({ name: table }));
      expect(
        (await guest("schema.list", { rdb, branch: threadId })).schemas,
      ).not.toContainEqual(expect.objectContaining({ name: extra }));
      console.log(
        visibility,
        "confirmed one push, excluded file and schema retained, receipt",
        receipt.requestId,
        "version",
        receipt.dataVersion,
        "accepted",
        receipt.accepted.length,
        "head",
        head,
      );
      const peer = await browser.newPage({
        viewport: { width: 1194, height: 790 },
        isMobile: true,
        hasTouch: true,
      });
      const peerHost = await tablet(peer, repository.bare);
      try {
        peer.setDefaultTimeout(12000);
        await connect(peer, {
          origin: scenario.origin,
          email: scenario.peerEmail,
          password: scenario.peerPassword,
        });
        await peer.goto(`${peerHost.origin}/#/pull-request/${pullId}`);
        const changes = peer
          .locator('[data-slot="data-changes"]:visible')
          .first();
        await changes.getByRole("button", exact(table)).tap();
        await expect(
          peer.locator(
            `[data-slot="data-diff"][aria-label="${table}"]:visible`,
          ),
        ).toContainText("Paid search");
        await expect(
          peer
            .locator('[data-slot="diff-file"]:visible')
            .filter({ hasText: file })
            .first(),
        ).toContainText(file);
        await expect(
          peer.locator('[data-slot="diff-section"]:visible').first(),
        ).not.toContainText(excluded);
        await capture(peer, `${visibility}-peer-diff`);
        await peer.getByRole("textbox", exact("Review")).last().tap();
        const verdict = privateDraft ? "Request changes" : "Approve";
        await peer.getByRole("tab", exact(verdict)).last().tap();
        if (privateDraft)
          await peer
            .getByRole("textbox", exact("Review"))
            .last()
            .fill("Check the paid search amount.");
        await expect(button(peer, "Submit review")).toBeEnabled();
        await capture(peer, `${visibility}-review`);
        const approving = posted(peer, "projects.review.submit");
        await button(peer, "Submit review").tap();
        const review = await approving;
        await reply(review);
        expect(review.request().postDataJSON()).toMatchObject({
          pullId,
          headSha: head,
          expectedDataVersion: dataVersion,
          verdict: privateDraft ? "request_changes" : "approve",
        });
        console.log(
          visibility,
          verdict,
          "bound to the pushed file head and the submitted data version.",
        );
      } catch (error) {
        if (!peer.isClosed())
          console.log(
            "Review page",
            (
              await peer
                .locator("body")
                .textContent({ timeout: 500 })
                .catch(() => "")
            )?.slice(-1300),
          );
        throw error;
      } finally {
        await peerHost.close();
        await peer.close();
      }
    } catch (error) {
      console.log(visibility, "calls", sent, "errors", failures);
      if (!page.isClosed())
        console.log(
          (
            await page
              .locator("body")
              .textContent({ timeout: 500 })
              .catch(() => "")
          )?.slice(-1200),
        );
      throw error;
    } finally {
      await host.close();
    }
  });
}
