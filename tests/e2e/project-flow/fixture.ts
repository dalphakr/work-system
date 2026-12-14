import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { APIRequestContext, Browser } from "@playwright/test";
import { test as base } from "../workspace.ts";
import { startGithub } from "./github.ts";
import { createRepository } from "./repository.ts";

type Flow = {
  repository: Awaited<ReturnType<typeof createRepository>>;
  github: Awaited<ReturnType<typeof startGithub>>;
};

export type Session = (
  name: string,
  data: Record<string, unknown>,
) => Promise<{ status: number; value: unknown }>;

interface MemberSession {
  send: Session;
  cookie: () => Promise<string>;
  close: () => Promise<void>;
}

type Members = {
  author: Session;
  reviewer: Session;
  cookie: (who: "author" | "reviewer") => Promise<string>;
};

export interface ScenarioFixtures {
  members: Members;
  projectFlow: Flow;
  workspaceURL: string;
  modelProvider: { url: string; key: string };
}

async function withMembers(
  create: () => Promise<MemberSession>,
  use: (members: Members) => Promise<void>,
) {
  const author = await create();
  try {
    const reviewer = await create();
    try {
      await use({
        author: author.send,
        reviewer: reviewer.send,
        cookie: (who) => (who === "author" ? author : reviewer).cookie(),
      });
    } finally {
      await reviewer.close();
    }
  } finally {
    await author.close();
  }
}

function cookieHeader(cookies: { name: string; value: string }[]) {
  return cookies.map(({ name, value }) => name + "=" + value).join("; ");
}

async function apiMember(
  create: () => Promise<APIRequestContext>,
): Promise<MemberSession> {
  const context = await create();
  return {
    send: async (name, data) => {
      const response = await context.post(`/api/commands/${name}`, { data });
      const value: unknown = await response.json();
      return { status: response.status(), value };
    },
    cookie: async () => cookieHeader((await context.storageState()).cookies),
    close: () => context.dispose(),
  };
}

async function chromiumMember(
  browser: Browser,
  baseURL: string,
): Promise<MemberSession> {
  const context = await browser.newContext({ baseURL });
  try {
    const page = await context.newPage();
    await page.goto("/healthz");
    return {
      send: (name, data) =>
        page.evaluate(
          async ({ name, data }) => {
            const response = await fetch(`/api/commands/${name}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(data),
            });
            const value: unknown = await response.json();
            return { status: response.status, value };
          },
          { name, data },
        ),
      cookie: async () => cookieHeader(await context.cookies(baseURL)),
      close: () => context.close(),
    };
  } catch (error) {
    await context.close();
    throw error;
  }
}

export const test = base.extend<{ projectFlow: Flow; members: Members }>({
  members:
    process.env.WORK_SYSTEM_PROJECT_FLOW_CHROMIUM === "1"
      ? async ({ browser, workspaceURL }, use) =>
          withMembers(() => chromiumMember(browser, workspaceURL), use)
      : async ({ playwright, workspaceURL }, use) =>
          withMembers(
            () =>
              apiMember(() =>
                playwright.request.newContext({ baseURL: workspaceURL }),
              ),
            use,
          ),
  projectFlow: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires explicit fixture dependencies.
    async ({}, use) => {
      const directory = await realpath(
        await mkdtemp(join(tmpdir(), "work-system project e2e ")),
      );
      const original = new Map<string, string | undefined>();
      const set = (key: string, value: string | undefined) => {
        original.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      };

      try {
        set("GIT_CONFIG_GLOBAL", "/dev/null");
        set("GIT_CONFIG_NOSYSTEM", "1");
        set("GIT_CONFIG_COUNT", "0");
        set("GIT_CONFIG_PARAMETERS", undefined);
        set("GIT_DIR", undefined);
        set("GIT_WORK_TREE", undefined);
        set("GIT_INDEX_FILE", undefined);
        set("GIT_COMMON_DIR", undefined);
        const repository = await createRepository(directory);
        const github = await startGithub(repository);

        try {
          const preload = new URL("./github-fetch.mjs", import.meta.url);
          set(
            "NODE_OPTIONS",
            [process.env.NODE_OPTIONS, `--import=${preload.href}`]
              .filter(Boolean)
              .join(" "),
          );
          set("WORK_SYSTEM_E2E_GITHUB_URL", github.url);
          set("WORK_SYSTEM_E2E_BARE_REPO", repository.bare);
          set("GIT_SSH_VARIANT", "ssh");
          set(
            "GIT_SSH_COMMAND",
            `'${repository.transport.replaceAll("'", "'\\''")}'`,
          );
          await use({ repository, github });
        } finally {
          await github.close();
        }
      } finally {
        for (const [key, value] of original) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        await rm(directory, { recursive: true, force: true });
      }
    },
    { auto: true },
  ],
});
