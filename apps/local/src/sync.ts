import { commandErrorResponse } from "@work-system/protocol/command";
import { pluginCommands } from "@work-system/protocol/plugins";
import { z } from "zod";
import { forgetDataRead } from "./data-read-access.ts";
import { LocalError, refusedInput } from "./http.ts";
import type { ActionAccess } from "./issue-actions.ts";
import { type DeviceCache, disconnected } from "./plugins/device-cache.ts";
import type { PrivateStore } from "./private-store.ts";
import { modelToolName } from "./run-widgets.ts";

export class PrivateSync {
  deviceCache?: DeviceCache;
  onWorkspaceName?: (name: string) => void;
  queue?: {
    isActive: (threadId: string) => boolean;
    start: (
      t: import("./private-store.ts").PrivateThread,
      r: import("./private-store.ts").Run,
    ) => void;
  };
  timer?: ReturnType<typeof setTimeout>;
  closed = false;
  busy = false;
  db: PrivateStore;
  origin: string;
  ownerId: string;
  cookie: string;
  workspace?: string;
  constructor(
    db: PrivateStore,
    origin: string,
    ownerId: string,
    cookie: string,
    workspace?: string,
  ) {
    this.db = db;
    this.origin = origin;
    this.ownerId = ownerId;
    this.cookie = cookie;
    this.workspace = workspace;
    this.db.onChange = () => this.schedule(0);
    this.schedule(0);
  }
  schedule(delay: number) {
    if (this.closed || this.busy) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), delay);
    this.timer.unref();
  }
  async post(
    name: string,
    body: unknown,
    signal = AbortSignal.timeout(5000),
    cookie = this.cookie,
  ) {
    return this.request(name, body, { Cookie: cookie }, signal);
  }
  private async request(
    name: string,
    body: unknown,
    auth: Record<string, string>,
    signal: AbortSignal,
  ) {
    const response = await fetch(
      new URL(`/api/commands/${name}`, this.origin),
      {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", ...auth },
        body: JSON.stringify(body),
        signal,
      },
    );
    if (!response.ok) {
      if (
        !this.closed &&
        this.workspace &&
        auth.Cookie &&
        (response.status === 401 ||
          (name === "me.get" && [403, 404].includes(response.status)))
      )
        forgetDataRead(this.db.db, this.ownerId, this.workspace);

      const failure = commandErrorResponse.safeParse(
        await response.json().catch(() => null),
      );
      const details = failure.data?.error.details;
      throw new LocalError(
        failure.data?.error.code ?? "sync_failed",
        failure.data?.error.message ?? "Sync unavailable.",
        response.status,
        details?.reason,
        details?.confirm_token
          ? { confirm_token: details.confirm_token, effect: details.effect }
          : undefined,
        // Agent tool errors keep which inputs were refused and why (02 invalid_input).
        details?.inputIssues || details?.validationErrors
          ? {
              ...(details.inputIssues && { issues: details.inputIssues }),
              ...(details.validationErrors && {
                validationErrors: details.validationErrors,
              }),
            }
          : undefined,
      );
    }
    const result: unknown = await response.json();
    if (!this.closed && name === "me.get" && auth.Cookie && this.workspace) {
      const me = z
        .object({
          member: z.object({ id: z.string() }),
          workspace: z.object({ id: z.string() }),
        })
        .safeParse(result);
      if (
        !me.success ||
        me.data.member.id !== this.ownerId ||
        me.data.workspace.id !== this.workspace
      )
        forgetDataRead(this.db.db, this.ownerId, this.workspace);
    }
    return result;
  }
  async toolOffer(
    devNames: ReadonlySet<string>,
    deviceTools?: Pick<
      import("./plugins/device-tools.ts").DeviceTools,
      "allowedReleases"
    >,
  ) {
    if (this.closed || !this.workspace) return;
    try {
      const me = z
        .object({
          member: z.object({ id: z.string() }),
          workspace: z.object({ id: z.string(), name: z.string().optional() }),
        })
        .parse(await this.post("me.get", {}));
      if (this.closed) return;
      if (me.member.id !== this.ownerId || me.workspace.id !== this.workspace) {
        this.deviceCache?.forget();
        return;
      }
      if (me.workspace.name) this.onWorkspaceName?.(me.workspace.name);
      const allowed = await deviceTools?.allowedReleases();
      const device = this.db.sessions.delivery.catalogDevice();
      const cmd = pluginCommands.toolCatalog;
      // A server from before annotations rejects the flag, so ask it again
      // for the catalog it has always returned.
      const catalog = cmd.output.parse(
        await this.post(cmd.name, { ...device, annotations: true }).catch(
          (error: unknown) => {
            if (error instanceof LocalError && error.code === "invalid_input")
              return this.post(cmd.name, device);
            throw error;
          },
        ),
      );
      if (this.closed) return;
      const tools = catalog.tools.filter((t) => !devNames.has(t.pluginName));
      const offered = tools.filter(
        (t) => t.runOn === "server" || allowed?.get(t.pluginId) === t.releaseId,
      );
      const names = new Set<string>(),
        ambiguous = new Set<string>();
      for (const tool of offered) {
        const name = modelToolName(tool);
        if (names.has(name)) ambiguous.add(name);
        names.add(name);
      }
      const offer = {
        proof: { ...device, toolCatalogId: catalog.toolCatalogId },
        tools: offered.filter((t) => !ambiguous.has(modelToolName(t))),
      };
      this.deviceCache?.catalog(offer);
      return offer;
    } catch (error) {
      if (this.closed) return;
      if (disconnected(error)) return this.deviceCache?.last(devNames);
      this.deviceCache?.forget();
      return;
    }
  }
  readonly actions: ActionAccess = {
    delegate: async (run, thread, signal) => {
      const ready = () =>
        this.db.rootSynced(thread) &&
        this.db.parentSyncState(run.parentThreadId) === "synced";
      if (!ready()) await this.flush();
      signal.throwIfAborted();
      if (this.closed || !ready())
        throw new LocalError(
          "sync_pending",
          "Sync the original AI thread before changing an Issue.",
          503,
        );
      await this.db.delivery.bind(
        run.answerId,
        (n, p) => this.post(n, p, signal),
        () => this.closed || signal.aborted,
      );
      signal.throwIfAborted();
      if (run.postCreatedAt) {
        await this.flush();
        signal.throwIfAborted();
        await this.db.retries.bind(
          run.id,
          (n, p) => this.post(n, p, signal),
          () => this.closed || signal.aborted,
        );
        signal.throwIfAborted();
      }
      const deviceKey = this.db.delivery.deviceKey(run.id);
      const delegation = this.db.delivery.widgets.delegation(run.id);
      return z.object({ token: z.string().min(1) }).parse(
        await this.post(
          "auth.delegate",
          {
            agentId: thread.connectionId,
            deviceKey,
            run: {
              id: run.id,
              threadId: thread.id,
              ...(run.parentThreadId && { parentThreadId: run.parentThreadId }),
              answerId: run.answerId,
              tools: delegation?.tools ?? [],
              catalog: delegation?.catalog,
            },
          },
          signal,
        ),
      ).token;
    },
    call: (token, name, body, signal) =>
      this.request(
        name,
        body,
        { Authorization: `Bearer ${token}` },
        // A server plugin's tool runs as long as it reports progress or waits
        // for the member's input, and the server ends it otherwise (07 PX-05, PB-09).
        name === pluginCommands.callRunTool.name
          ? signal
          : AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      ),
    human: (name, body, signal) =>
      this.post(
        name,
        body,
        AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      ),
  };
  private flushing?: Promise<void>;
  flush() {
    this.flushing ??= this.flushOnce().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }
  private async flushOnce() {
    if (this.closed || this.busy) return;
    this.busy = true;
    let delay = 1000;
    try {
      const changes = this.db.pending();
      if (
        changes.length ||
        (this.queue && this.db.queue.ready()) ||
        this.db.delivery.ready().length ||
        this.db.retries.ready().length ||
        this.db.sessions.delivery.ready()
      ) {
        const me = z
          .object({
            member: z.object({ id: z.string() }),
            workspace: z
              .object({ id: z.string(), name: z.string().optional() })
              .optional(),
          })
          .parse(await this.post("me.get", {}));
        if (
          me.member.id !== this.ownerId ||
          (this.workspace && me.workspace?.id !== this.workspace)
        )
          throw new Error("Account changed.");
        if (me.workspace?.name) this.onWorkspaceName?.(me.workspace.name);
        const withOriginals = async (name: string, input: unknown) => {
          const body =
            name === "aiThread.sendPrompt" || name === "agentRun.editQueued"
              ? z.object({ prompt: z.string() }).parse(input).prompt
              : z.object({ body: z.string() }).safeParse(input).data?.body;
          if (body)
            await this.db.attachments.uploadBody(
              body,
              (n, p) => this.post(n, p),
              this.ownerId,
              me.workspace?.id,
              () => this.closed,
            );
          if (this.closed) throw Error("Session closed.");
          return this.post(name, input);
        };
        for (const change of changes) {
          if (this.closed) return;
          try {
            // A side manifest can reference a completed item in a still-running parent's log.
            // Publish that exact revision before the child root or any of its dependent rows.
            if (change.side) {
              const boundary = this.db.thread(change.id).side;
              if (
                boundary?.runId &&
                !this.db.delivery.historyReady(
                  boundary.parentAiThreadId,
                  boundary.runId,
                  boundary.activeRunId,
                  boundary.eventCursor,
                )
              )
                break;
            }
            if (this.db.delivery.managed(change.id)) {
              await this.db.delivery.bind(
                change.id,
                (n, p) => this.post(n, p),
                () => this.closed,
              );
              if (!this.closed) this.db.acknowledge(change.id, change.revision);
              continue;
            }
            const ack = z
              .object({
                id: z.uuid(),
                revision: z.number().int(),
                body: z.string().optional(),
              })
              .parse(
                await withOriginals("thread.syncPrivate", {
                  ...change,
                  expectedMemberId: this.ownerId,
                }).catch((error: unknown) => {
                  // Servers before 04 13-8 refuse the edit time. They keep
                  // the device text, as they did before.
                  if (
                    !(
                      error instanceof LocalError &&
                      error.status === 400 &&
                      error.code === "invalid_input" &&
                      refusedInput(error).includes('"changedAt"')
                    )
                  )
                    throw error;
                  const { changedAt: _, ...legacy } = change;
                  return withOriginals("thread.syncPrivate", {
                    ...legacy,
                    expectedMemberId: this.ownerId,
                  });
                }),
              );
            if (ack.id !== change.id || ack.revision < change.revision)
              throw new Error("Invalid acknowledgment.");
            if (!this.closed)
              this.db.acknowledge(change.id, change.revision, ack.body);
          } catch (e) {
            if (
              change.side &&
              e instanceof LocalError &&
              e.code === "history_pending"
            )
              break;
            if (
              !this.closed &&
              e instanceof LocalError &&
              [403, 404, 409, 422].includes(e.status) &&
              !["unknown_command", "command_not_found"].includes(e.code)
            ) {
              this.db.reject(change.id, change.revision, e.message);
              if (change.kind === "answer")
                this.db.delivery.rejectBind(change.id, e.message);
              continue;
            }
            throw e;
          }
        }
        if (!this.closed) {
          try {
            if (
              await this.db.sessions.delivery.flush(
                (n, p) => this.post(n, p),
                () => this.closed,
              )
            )
              delay = 0;
          } catch {
            if (this.closed) return;
            delay = 5000;
          }
          for (const runId of this.db.delivery.ready()) {
            if (this.closed) return;
            try {
              if (
                await this.db.delivery.flush(
                  runId,
                  withOriginals,
                  () => this.closed,
                  (token, name, input) =>
                    this.actions.call(
                      token,
                      name,
                      input,
                      AbortSignal.timeout(10000),
                    ),
                )
              )
                delay = 0;
            } catch (e) {
              if (this.closed) return;
              if (
                e instanceof LocalError &&
                [400, 403, 404, 409, 422].includes(e.status) &&
                !["unknown_command", "command_not_found"].includes(e.code)
              ) {
                this.db.delivery.reject(runId, e.message);
                continue;
              }
              if (e instanceof z.ZodError) {
                this.db.delivery.reject(
                  runId,
                  "This run exceeds the server contract.",
                );
                continue;
              }
              delay = 5000;
            }
          }
          if (this.closed) return;
          for (const id of this.db.retries.ready()) {
            if (this.closed) return;
            try {
              await this.db.retries.bind(
                id,
                (n, p) => this.post(n, p),
                () => this.closed,
              );
              delay = 0;
            } catch (e) {
              if (this.closed) return;
              if (
                e instanceof LocalError &&
                [400, 403, 404, 409, 422].includes(e.status) &&
                !["unknown_command", "command_not_found"].includes(e.code)
              )
                this.db.delivery.reject(id, e.message);
              else delay = 5000;
            }
          }
          if (!this.closed && this.queue && this.db.queue.ready())
            await this.db.queue.flush(
              withOriginals,
              () => this.closed,
              this.queue.isActive,
              this.queue.start,
            );
        }
      }
    } catch {
      delay = 5000;
    } finally {
      this.busy = false;
      this.schedule(delay);
    }
  }
  async finishSessions() {
    const cookie = this.cookie;
    this.close();
    if (!this.db.sessions.delivery.ready()) return;
    const signal = AbortSignal.timeout(3000);
    const post = (name: string, input: unknown) =>
      this.post(name, input, signal, cookie);
    try {
      const me = z
        .object({ member: z.object({ id: z.string() }) })
        .parse(await post("me.get", {}));
      if (me.member.id !== this.ownerId) return;
      while (!signal.aborted && this.db.sessions.delivery.ready()) {
        if (
          !(await this.db.sessions.delivery.flush(post, () => signal.aborted))
        )
          break;
      }
    } catch {
      // The same receipts remain in the outbox for the next authenticated start.
    }
  }
  close() {
    this.closed = true;
    this.db.onChange = undefined;
    clearTimeout(this.timer);
    this.cookie = "";
  }
}
