import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import { test } from "../../../tests/e2e/project-flow/fixture";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { listen } from "../../local/src/http";
import { git } from "../../local/src/projects";
import { Runtime } from "../../local/src/runtime";
import { setupProjectPair } from "./project-pair";

test("File plugins export a new project file and download a copy without changing the original", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  projectFlow: { github, repository },
  modelProvider,
}) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 940 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(workspaceDataDir, "device"),
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("../../local/test/fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_SETTINGS: "1",
    WS_FIXTURE_PLAN: "default",
    WS_FIXTURE_PLUGIN_SKILLS: "[]",
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, env);
  const runtime = new Runtime();
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    const { ownerSession: session, project } = await setupProjectPair(
      owner.request,
      peer.request,
      workspaceURL,
      modelProvider,
      github,
    );

    const path = "Check.scene",
      disk = join(repository.worktree, path);
    const original = Buffer.from("original");
    await writeFile(disk, original);
    await git(repository.worktree, "add", "--", path);
    await git(repository.worktree, "commit", "-m", "Sample scene");
    await git(repository.worktree, "push", repository.bare, "main");
    const dir = join(workspaceDataDir, "scene-package");
    await mkdir(dir);
    await writeFile(
      join(dir, "plugin.json"),
      JSON.stringify({
        name: "scene",
        version: "1.0.0",
        description: "Scene editor",
        extensions: {
          "work-system": {
            fileTypes: [{ kind: "file", extension: "scene", name: "Scene" }],
            screens: [
              { type: "file", extensions: ["scene"], resource: "index.html" },
            ],
          },
        },
      }),
    );
    await writeFile(
      join(dir, "index.html"),
      `<!doctype html><button hidden>Export preview</button><output></output><script>
      if (document.querySelector('meta[name="work-system-background"]')) {
        const host = window.parent.parent;
        addEventListener("message", e => {
          if (e.source !== host || e.data?.type !== "run" || e.ports.length !== 1) return;
          const port = e.ports[0];
          port.postMessage({type:"progress",message:"Frame 1"});
          if (e.data.task === "proxy") return;
          const file = new Blob([e.data.payload.scene],{type:e.data.payload.mime});
          port.postMessage({type:"done",file});
        });
        host.postMessage({type:"work-system/background-ready"},"*");
      } else {
      const send = (id,method,params) => parent.postMessage({jsonrpc:"2.0",id,method,params},"*");
      const button = document.querySelector("button");
      addEventListener("message",({source,data})=>{
        if (source!==parent) return;
        if (data.method==="work-system/files/action"){
          const accepted = data.params.id===":print" && data.params.revision===1;
          parent.postMessage({jsonrpc:"2.0",id:data.id,result:{accepted}},"*");
          if(accepted)send(3,"work-system/files/print",{file:new File(["%PDF-1.7"],"scene.pdf")});
          return;
        }
        if (!data.result)return;
        if(data.id===1 && data.result.hostContext["work-system/context"].fileWorkspace){
          send(undefined,"ui/notifications/initialized",{});
          button.hidden=false;
          const capabilities=data.result.hostContext["work-system/context"];
          const add=(label,run)=>{
            const action=document.createElement("button");
            action.textContent=label;
            action.onclick=run;
            document.body.append(action);
          };
          if(capabilities.fileMenu&&capabilities.printPdf) send(5,"work-system/files/menu",{
            copy:false, print:true, printing:false, items:[{id:"details",label:"Show details",placement:"toolbar",icon:"settings"}], revision:1
          });
          if (capabilities.backgroundJobs) for(const task of ["proxy","render","aggregate"]) {
            add("Queue "+task,()=>send(4,"work-system/jobs/start",{
              name:task==="aggregate"?"Report.csv":"Scene.mov",task,
              payload:task==="aggregate"?{mime:"text/csv",scene:"name,total\\nAlpha,3"}:{mime:"video/quicktime",scene:new Blob(["scene output"])}
            }));
          }
        }
        if(data.id===2)document.querySelector("output").textContent=data.result.accepted?"Saved":"Canceled";
      });
      button.onclick = () => send(2,"work-system/files/export",{
        file:new File([new Uint8Array([12,41,96,177])],"preview.png")
      });
      send(1,"ui/initialize",{protocolVersion:"2026-01-26",appInfo:{name:"Scene",version:"1.0.0"},appCapabilities:{}});
      }
    </script>`,
    );
    const zip = execFileSync("zip", ["-q", "-", "plugin.json", "index.html"], {
      cwd: dir,
    });
    const uploadId = randomUUID();
    const upload = await invoke(owner.request, conversationCommands.upload, {
      id: uploadId,
      name: "scene.zip",
      size: zip.length,
      offset: 0,
      data: zip.toString("base64"),
    });
    expect(upload.ready).toBe(true);
    const source = { source: "package" as const, uploadId };
    const review = await invoke(owner.request, pluginCommands.inspect, source);
    await invoke(owner.request, pluginCommands.add, {
      ...source,
      packageHash: review.packageHash,
    });
    await runtime.parent({
      type: "bind",
      accountId: session.member.id,
      workspaceId: session.workspace.id,
      serverOrigin: workspaceURL,
      sessionCookie: (await owner.cookies())
        .map((c) => `${c.name}=${c.value}`)
        .join("; "),
    });
    if (!runtime.projects || !runtime.agents)
      throw Error("Missing authenticated device");
    await runtime.projects.command("local.connectFolder", {
      projectId: project.id,
      repository: repositoryName,
      defaultBranch: "main",
      method: "existing",
      ...(await runtime.projects.grant(repository.worktree)),
    });

    sidecar = await listen(workspaceURL, (name, input) =>
      runtime.command(name, input),
    );
    const page = await owner.newPage();
    await page.addInitScript((discovery) => {
      if (window === window.top)
        Object.assign(window, {
          workSystemLocal: {
            discovery: async () => discovery,
            printPdf: async (data: string, name: string) => {
              document.body.dataset.printed = `${name} ${atob(data)}`;
              return true;
            },
          },
        });
    }, sidecar.discovery);
    await page.goto(
      "/#/file/" +
        encodeURIComponent(JSON.stringify({ projectId: project.id, path })),
    );
    const frame = page
      .locator(".ws-pane:visible")
      .last()
      .frameLocator("iframe:visible")
      .frameLocator('iframe[title="Plugin content"]');
    const exportPreview = frame.getByRole("button", { name: "Export preview" });
    await exportPreview.click({ timeout: 12000 });
    const dialog = page.getByRole("dialog");
    const dest = dialog.getByRole("textbox");
    await expect(dest).toHaveValue("preview.png");
    const save = dialog.getByRole("button", { name: "Save to project" });
    await dest.fill(path);
    await save.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dest.fill("preview.png");
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(frame.getByText("Saved", { exact: true })).toBeVisible();
    const output = join(repository.worktree, "preview.png");
    expect([...(await readFile(output))]).toEqual([12, 41, 96, 177]);
    await exportPreview.click();
    await save.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(frame.getByText("Canceled", { exact: true })).toBeVisible();
    await exportPreview.click();
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Download" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("preview.png");
    expect(await readFile(await file.path())).toEqual(await readFile(output));
    const more = page
      .locator(".ws-pane:visible")
      .getByRole("button", { name: "More", exact: true });
    await expect(
      page.getByRole("button", { name: "Show details", exact: true }),
    ).toBeVisible();
    await more.click();
    await page.getByRole("menuitem", { name: /^Print/ }).click();
    await expect(page.locator("body")).toHaveAttribute(
      "data-printed",
      "Check.scene %PDF-1.7",
    );
    const jobs = page.getByRole("region", { name: "Background jobs" });
    await frame.getByRole("button", { name: "Queue proxy" }).click();
    await dialog.getByRole("button", { name: "Start" }).click();
    await expect(jobs.getByText("Frame 1")).toBeVisible();
    await jobs.getByRole("button", { name: "Cancel" }).click();
    await expect(jobs).toHaveCount(0);
    await frame.getByRole("button", { name: "Queue render" }).click();
    await dialog.getByRole("button", { name: "Start", exact: true }).click();
    await expect(jobs.getByText("Ready to save")).toBeVisible();
    await jobs.getByRole("button", { name: "Save…" }).click();
    await expect(dest).toHaveValue("Scene.mov");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(jobs.getByText("Ready to save")).toBeVisible();
    await jobs.getByRole("button", { name: "Save…" }).click();
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(jobs).toHaveCount(0);
    expect(await readFile(join(repository.worktree, "Scene.mov"), "utf8")).toBe(
      "scene output",
    );
    await frame.getByRole("button", { name: "Queue aggregate" }).click();
    await expect(dialog).toContainText("Report.csv");
    await dialog.getByRole("button", { name: "Start", exact: true }).click();
    await jobs.getByRole("button", { name: "Save…" }).click();
    await expect(dest).toHaveValue("Report.csv");
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(jobs).toHaveCount(0);
    expect(
      await readFile(join(repository.worktree, "Report.csv"), "utf8"),
    ).toBe("name,total\nAlpha,3");
    await more.click();
    const openIn = page.getByRole("menuitem", { name: "Open in", exact: true });
    await openIn.hover();
    await page.getByRole("menuitem", { name: /^Split view/ }).click();
    await expect(page.locator(".ws-pane:visible")).toHaveCount(2);
    await expect(
      frame.getByRole("button", { name: "Export preview" }),
    ).toBeVisible({ timeout: 12000 });
    const tabs = page.locator('[data-slot="tab"]');
    const count = await tabs.count();
    await more.last().click();
    await openIn.hover();
    await page.getByRole("menuitem", { name: /^New tab/ }).click();
    await expect(tabs).toHaveCount(count + 1);
    expect(await readFile(disk)).toEqual(original);
  } finally {
    await owner.close();
    await peer.close();
    if (sidecar) {
      sidecar.server.closeAllConnections();
      await new Promise<void>((done) => sidecar?.server.close(() => done()));
    }
    await runtime.shutdown();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
