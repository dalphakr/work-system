import { execFileSync } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(
  !process.env.PAD_TEST_HOST,
  "Build the Swift tablet test host on macOS.",
);
test("an iPad checkout persists edits, refuses a stale save, and pushes only selected files", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const bare = projectFlow.repository.bare;
  const host = await tablet(page, bare);
  try {
    await connect(page, scenario);
    const asset = (
      await readdir(fileURLToPath(new URL("../dist/assets/", import.meta.url)))
    ).find((s) => /^dispatch-.*\.js$/.test(s));
    if (!asset) throw Error("Missing device command bundle.");
    async function run<T = unknown>(name: string, data: object = {}) {
      return page.evaluate(
        async ({ name, asset, input }) => {
          const api = await import("/assets/" + asset);
          try {
            return await api.tabletCommand(name, input);
          } catch (error) {
            if (error instanceof Error)
              throw Error(
                name +
                  " " +
                  ("code" in error ? String(error.code) : error.name) +
                  " " +
                  error.message,
              );
            throw error;
          }
        },
        {
          name,
          asset,
          input: {
            projectId: scenario.projectId,
            expectedMemberId: scenario.memberId,
            ...data,
          },
        },
      ) as Promise<T>;
    }
    page.on("response", (response) => {
      if (!response.ok() && response.status() !== 304)
        console.log(response.status(), new URL(response.url()).pathname);
    });
    const root = join(host.work, "Documents", "fixture");
    const path = "README.md";
    const link = (method: string) =>
      run("local.connectFolder", { method, grantId: "picker" });
    await link("clone");
    const document = await run<{
      content: string;
      source: string;
      revision: string;
    }>("local.files.read", { path });
    expect(document.content).toContain("# June campaign");
    await run("local.createBranch", { branch: "tablet-edits" });
    const current = await run<{
      source: string;
      revision: string;
      content: string;
    }>("local.files.read", { path });
    const save = (content: string) =>
      run("local.files.write", {
        path,
        content,
        revision: current.revision,
        source: current.source,
      });
    const next = current.content + "\n\nOffline update from iPad. 한글 🏝️\n";
    await save(next);
    expect(await readFile(join(root, path), "utf8")).toBe(next);
    await expect(save("Older tab")).rejects.toThrow();
    await writeFile(join(root, "notes.md"), "Leave this unstaged.");
    await page.reload();
    await expect(
      page.getByText("discussion", { exact: true }).first(),
    ).toBeVisible();
    const status = await run<{ changes: { path: string }[]; branch: string }>(
      "local.getStatus",
    );
    expect(status.branch).toBe("tablet-edits");
    const history = () =>
      run<{
        unpushed: number;
        commits: { sha: string; paths: string[]; local: boolean }[];
      }>("local.history", { expectedBranch: "tablet-edits" });
    expect(status.changes.map((item) => item.path)).toEqual(
      expect.arrayContaining(["README.md", "notes.md"]),
    );
    const commit = await run<{ sha: string }>("local.commit", {
      paths: [path],
      branch: status.branch,
      message: "docs: update the campaign notes",
    });
    const pending = await history();
    expect(pending.unpushed).toBe(1);
    expect(pending.commits[0]).toMatchObject({
      sha: commit.sha,
      paths: [path],
      local: true,
    });
    await run("local.push", {
      branch: status.branch,
      expectedHeadSha: commit.sha,
    });
    expect((await history()).unpushed).toBe(0);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", bare, ...args], { encoding: "utf8" });
    expect(git("rev-parse", "refs/heads/tablet-edits").trim()).toBe(commit.sha);
    expect(git("show", "tablet-edits:README.md")).toBe(next);
    expect(
      git("ls-tree", "--name-only", "tablet-edits").split("\n"),
    ).not.toContain("notes.md");
    await run("local.disconnectFolder");
    expect(await readFile(join(root, "notes.md"), "utf8")).toBe(
      "Leave this unstaged.",
    );
    await link("existing");
    expect((await run<{ branch: string }>("local.getStatus")).branch).toBe(
      "tablet-edits",
    );
  } finally {
    await host.close();
  }
});
