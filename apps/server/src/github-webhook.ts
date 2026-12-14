import { createHmac, timingSafeEqual } from "node:crypto";
import type { HttpBindings } from "@hono/node-server";
import { type Database, lockTarget, type Transaction } from "@work-system/db";
import { members } from "@work-system/db/schema/account";
import {
  githubWebhookDeliveries,
  githubWebhookKeys,
} from "@work-system/db/schema/github-webhooks";
import {
  githubApps,
  githubInstallations,
  projectMembers,
  projects,
} from "@work-system/db/schema/projects";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { context } from "./context.ts";
import { installationAvailable } from "./github-installation-state.ts";
import {
  githubWebhookUrl,
  recordWebhookState,
} from "./github-webhook-state.ts";
import { publicAddressGeneration } from "./integrated-network.ts";
import { requestOrigin } from "./public-origin.ts";
import type { CommandContext } from "./registry.ts";
import { CommandError } from "./registry.ts";
import { decrypt } from "./sealed-value.ts";

const number = z.number().int().positive();
const target = z.object({
  installation: z.object({ id: number }),
  repository: z.object({ id: number }),
});
const repositoryIds = z.array(z.object({ id: number }));
const lifecycle = z.object({
  action: z.enum(["suspend", "unsuspend", "deleted"]),
  repository: z.never().optional(),
  installation: z.object({ id: number, app_id: number }),
});
const installationSelection = z.object({
  action: z.enum(["added", "removed"]),
  installation: z.object({ id: number, app_id: number }),
  repository_selection: z.enum(["all", "selected"]),
  repositories_added: repositoryIds,
  repositories_removed: repositoryIds,
});
const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const checkSuite = z.object({ check_suite: z.object({ head_sha: sha }) });
const commitStatus = z.object({ sha });
const collaborator = z.object({ member: z.object({ id: number }) });
const push = z.object({ ref: z.string().min(1) });
const pull = z.object({ number });
const issueComment = z.object({
  issue: z.object({ number, pull_request: z.object({}).optional() }),
});
const review = z.object({ pull_request: pull });

type Notice =
  | { event: "installation" }
  | { event: "push"; ref: string }
  | { event: "repository" }
  | { event: "member"; githubMemberId: string }
  | { event: "check_suite" | "status"; headSha: string }
  | {
      event:
        | "pull_request"
        | "pull_request_review"
        | "pull_request_review_comment"
        | "issue_comment";
      pullNumber: number;
    };
type Change =
  | Exclude<Notice, { event: "repository" | "installation" }>
  | { event: "repository" | "installation_unavailable"; repositoryId: string };

function change(
  event: string | undefined,
  payload: unknown,
): Notice | undefined {
  switch (event) {
    case "repository":
      return { event };
    case "member":
      return {
        event,
        githubMemberId: String(collaborator.parse(payload).member.id),
      };
    case "check_suite":
      return { event, headSha: checkSuite.parse(payload).check_suite.head_sha };
    case "status":
      return { event, headSha: commitStatus.parse(payload).sha };
    case "push":
      return { event, ref: push.parse(payload).ref };
    case "pull_request":
      return { event, pullNumber: pull.parse(payload).number };
    case "pull_request_review":
    case "pull_request_review_comment":
      return { event, pullNumber: review.parse(payload).pull_request.number };
    case "issue_comment": {
      const { issue } = issueComment.parse(payload);
      return issue.pull_request
        ? { event, pullNumber: issue.number }
        : undefined;
    }
  }
}

function unauthenticated() {
  return new CommandError(
    "invalid_signature",
    "Invalid webhook signature.",
    401,
  );
}

type Installed = { installationId: string; accountLogin: string };

function projectTarget(
  event: string | undefined,
  payload: unknown,
  app: { appId: string; installationId: string; installations: Installed[] },
) {
  // 03 GH-04: a delivery comes from one of the workspace App's installations.
  const find = (id: number) =>
    app.installations.find((i) => i.installationId === String(id));
  const owner = sql`lower(split_part(${projects.repository}, '/', 1))`;
  // Projects whose repository belongs to the installation's account. The
  // App's first installation also serves repositories no other installation
  // owns, as githubApp falls back to it for them.
  const ownedBy = (installation: Installed) => {
    const own = sql`${owner} = ${installation.accountLogin.toLowerCase()}`;
    if (installation.installationId !== app.installationId) return own;
    const others = app.installations
      .filter((i) => i.installationId !== app.installationId)
      .map((i) => i.accountLogin.toLowerCase());
    return others.length
      ? sql`(${own} or not ${owner} = any(string_to_array(${others.join(",")}, ',')))`
      : sql`true`;
  };
  if (event === "installation") {
    const change = lifecycle.safeParse(payload);
    const installation = change.success && find(change.data.installation.id);
    if (
      !change.success ||
      !installation ||
      String(change.data.installation.app_id) !== app.appId
    )
      return;
    return {
      incoming: { event } as const,
      installation,
      filter: ownedBy(installation),
    };
  }
  if (event === "installation_repositories") {
    const selection = installationSelection.parse(payload);
    const installation = find(selection.installation.id);
    if (!installation || String(selection.installation.app_id) !== app.appId)
      throw unauthenticated();
    const { repositories_added: added, repositories_removed: removed } =
      selection;
    // A selection-mode switch can omit the affected IDs. Reconcile linked projects only.
    const wholeInstallation =
      selection.repository_selection === "all" ||
      (selection.action === "added" ? !added.length : !removed.length);
    const ids = [...added, ...removed].map((r) => r.id);
    return {
      incoming: { event: "repository" } as const,
      installation,
      filter: wholeInstallation
        ? ownedBy(installation)
        : sql`${projects.repositoryId} = any(string_to_array(${ids.join(",")}, ','))`,
    };
  }
  const incoming = change(event, payload);
  if (!incoming) return;
  const parsed = target.parse(payload);
  const installation = find(parsed.installation.id);
  if (!installation) throw unauthenticated();
  return {
    incoming,
    installation,
    filter: eq(projects.repositoryId, String(parsed.repository.id)),
  };
}

async function claimDelivery(
  tx: Transaction,
  workspaceId: string,
  installationId: string,
  deliveryId: string,
) {
  const inserted = await tx
    .insert(githubWebhookDeliveries)
    .values({ workspaceId, installationId, deliveryId })
    .onConflictDoNothing()
    .returning({ id: githubWebhookDeliveries.deliveryId });
  return inserted.length > 0;
}

export function githubWebhookRoute(
  db: Database,
  key: string,
  sync: (
    ctx: CommandContext,
    input: Change & { projectId: string },
  ) => Promise<unknown>,
) {
  const route = new Hono<{ Bindings: HttpBindings }>();
  route.post(
    "/webhook",
    bodyLimit({
      maxSize: 25 * 1024 * 1024,
      onError: () => {
        throw new CommandError(
          "payload_too_large",
          "Webhook payload is too large.",
          413,
        );
      },
    }),
    async (c) => {
      const signature = c.req.header("x-hub-signature-256") ?? "";
      if (!/^sha256=[a-f0-9]{64}$/i.test(signature)) throw unauthenticated();
      const bytes = Buffer.from(await c.req.raw.arrayBuffer());
      const generation = publicAddressGeneration();
      const publicUrl = githubWebhookUrl();
      const origin = requestOrigin(
        new URL(c.req.url),
        c.env?.incoming?.socket.remoteAddress,
        c.req.header("x-forwarded-host"),
      );
      const hookUrl =
        publicUrl === new URL("/github/webhook", origin).href
          ? publicUrl
          : null;
      const failure = await db.transaction(async (tx) => {
        // Keep the singleton workspace's installed App and signing key stable through delivery.
        const [app] = await tx
          .select({
            workspaceId: githubApps.workspaceId,
            appId: githubApps.appId,
            installationId: githubApps.installationId,
            organization: githubApps.organization,
            ciphertext: githubWebhookKeys.ciphertext,
          })
          .from(githubApps)
          .innerJoin(
            githubWebhookKeys,
            and(
              eq(githubApps.workspaceId, githubWebhookKeys.workspaceId),
              eq(githubApps.appId, githubWebhookKeys.appId),
            ),
          )
          .for("share");
        if (
          !app ||
          !timingSafeEqual(
            createHmac(
              "sha256",
              decrypt(app.ciphertext, key, "github-webhook-secret"),
            )
              .update(bytes)
              .digest(),
            Buffer.from(signature.slice("sha256=".length), "hex"),
          )
        )
          throw unauthenticated();
        const deliveryId = z.uuid().parse(c.req.header("x-github-delivery"));
        let payload: unknown;
        try {
          let json = bytes.toString("utf8");
          if (
            c.req
              .header("content-type")
              ?.split(";")[0]
              ?.trim()
              .toLowerCase() === "application/x-www-form-urlencoded"
          ) {
            const values = new URLSearchParams(json).getAll("payload");
            if (values.length !== 1 || !values[0])
              throw new Error("Missing webhook payload");
            json = values[0];
          }
          payload = JSON.parse(json);
        } catch {
          throw new CommandError("invalid_input", "Malformed webhook JSON.");
        }
        const event = c.req.header("x-github-event");
        if (event === "installation" && !hookUrl) return;
        const saved = await tx
          .select({
            installationId: githubInstallations.installationId,
            accountLogin: githubInstallations.accountLogin,
          })
          .from(githubInstallations)
          .where(eq(githubInstallations.workspaceId, app.workspaceId));
        const installations: Installed[] = saved.some(
          (row) => row.installationId === app.installationId,
        )
          ? saved
          : [
              {
                installationId: app.installationId,
                accountLogin: app.organization,
              },
              ...saved,
            ];
        const targetProjects = projectTarget(event, payload, {
          appId: app.appId,
          installationId: app.installationId,
          installations,
        });
        if (targetProjects) {
          const { incoming, installation, filter } = targetProjects;
          const linked = await tx
            .select({
              id: projects.id,
              owner: members.id,
              repositoryId: projects.repositoryId,
            })
            .from(projects)
            .innerJoin(
              projectMembers,
              and(
                eq(projectMembers.projectId, projects.id),
                eq(projectMembers.role, "owner"),
              ),
            )
            .innerJoin(
              members,
              and(
                eq(members.id, projectMembers.userId),
                eq(members.workspaceId, app.workspaceId),
                eq(members.active, true),
              ),
            )
            .where(
              and(
                eq(projects.workspaceId, app.workspaceId),
                filter,
                eq(projects.archived, false),
              ),
            )
            .orderBy(projects.id)
            // Keep ownership routing and archive state stable while allowing a
            // concurrent PR refresh to finish its project foreign-key checks.
            .for("no key update", { of: lockTarget(projects) });
          if (!linked.length && incoming.event !== "installation") return;
          try {
            await tx.transaction(async (work) => {
              if (
                !(await claimDelivery(
                  work,
                  app.workspaceId,
                  installation.installationId,
                  deliveryId,
                ))
              )
                return;
              const available =
                incoming.event !== "installation" ||
                (await installationAvailable(
                  work,
                  app.workspaceId,
                  installation.installationId,
                ));
              if (incoming.event === "installation")
                await work
                  .update(githubInstallations)
                  .set({ suspended: !available })
                  .where(
                    and(
                      eq(githubInstallations.workspaceId, app.workspaceId),
                      eq(
                        githubInstallations.installationId,
                        installation.installationId,
                      ),
                    ),
                  );
              for (const project of linked) {
                const change: Change =
                  incoming.event === "installation" ||
                  incoming.event === "repository"
                    ? {
                        event: available
                          ? "repository"
                          : "installation_unavailable",
                        repositoryId: project.repositoryId,
                      }
                    : incoming;
                await sync(
                  context(work, {
                    workspaceId: app.workspaceId,
                    memberId: project.owner,
                    role: "member",
                  }),
                  { projectId: project.id, ...change },
                );
              }
              if (hookUrl)
                await recordWebhookState(
                  work,
                  app.workspaceId,
                  app.installationId,
                  hookUrl,
                  available,
                  generation,
                );
            });
          } catch (error) {
            // Keep the authenticated failure observation; roll back all project changes and the receipt.
            if (!hookUrl) throw error;
            await recordWebhookState(
              tx,
              app.workspaceId,
              app.installationId,
              hookUrl,
              false,
              generation,
            );
            return { error };
          }
        }
      });
      if (failure) throw failure.error;
      return c.body(null, 204);
    },
  );
  return route;
}
