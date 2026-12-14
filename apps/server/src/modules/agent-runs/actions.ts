import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  agentRuns,
  agentActionCalls as calls,
  agentActionConfirmations as confirmations,
} from "@work-system/db/schema/agent-runs";
import { projectIssues } from "@work-system/db/schema/projects";
import {
  type ActionGroup,
  actionApprovals,
  actionCallId,
  actionEffect,
  actionInput,
  type approvalBasis,
  agentRunCommands as c,
  confirmReason,
  delegatedActionGroup,
  delegatedActionName,
  isLocalRepoTool,
  localAttachmentUpload,
  localAttachmentUploadName,
  localRepoInputs,
  mayTakeTwoSteps,
  takesTwoSteps,
} from "@work-system/protocol/agent-runs";
import {
  applyDeletionsConfirmed,
  dataApplyDeletions,
} from "@work-system/protocol/data-apply";
import { pluginCommands, runToolArgs } from "@work-system/protocol/plugins";
import { issueIdentifier } from "@work-system/protocol/projects";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { checkDataPullAgentInput } from "../../data-pull-agent.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { deriveSecretKey } from "../../secret-key.ts";
import { currentRequest } from "../account/request.ts";
import { requireThread } from "../conversations/access.ts";
import { requireProject } from "../projects/access.ts";
import { authorizePull } from "../projects/pulls.ts";
import { matchesDevice } from "./device.ts";

const deny = () =>
  new CommandError(
    "forbidden",
    "This run cannot perform the requested action.",
    403,
  );
const missing = () => new CommandError("not_found", "Action not found.", 404);
const conflict = () =>
  new CommandError(
    "conflict",
    "The proposed action changed. Preview a new call.",
    409,
  );
const unapproved = () =>
  new CommandError(
    "approval_required",
    "This action requires approval from the originating member.",
    409,
  );
const actionOff = () =>
  new CommandError(
    "forbidden",
    "This Agent's setting turns off this kind of Work System action.",
    403,
    { reason: "agent_action_off" },
  );

function checkDelegatedVariant(name: string, raw: unknown) {
  checkDataPullAgentInput(name, raw);
}

function inputDigest(input: z.output<typeof actionInput>) {
  return createHash("sha256")
    .update(
      JSON.stringify(input, (_key, value: unknown) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) =>
                a < b ? -1 : a > b ? 1 : 0,
              ),
            )
          : value,
      ),
    )
    .digest("hex");
}

// 04 9-15: a two-step action's confirm_token is bound to the run, the command,
// the input without the token and reason, and the effect the first call
// returned. It is signed rather than stored, because the first call fails and
// its transaction rolls back. The second call records it as used.
type Confirmation = { tokenId: string; issuedAt: number; reason: string };
type Confirmable = {
  input: z.output<typeof actionInput>;
  effect: Record<string, unknown>;
  twoSteps?: boolean;
};
function confirmationMac(
  runId: string,
  command: string,
  proposal: Confirmable & { inputHash: string },
  tokenId: string,
  issuedAt: number,
) {
  // A token signed before HKDF keys fails here and the Agent gets a new one.
  return createHmac(
    "sha256",
    deriveSecretKey(currentRequest().secret, "agent-confirm-token"),
  )
    .update(
      JSON.stringify([
        "agent-confirm",
        runId,
        command,
        proposal.inputHash,
        inputDigest(actionEffect.parse(proposal.effect)),
        tokenId,
        issuedAt,
      ]),
    )
    .digest("base64url");
}
function confirmationRequired(
  runId: string,
  command: string,
  proposal: Confirmable & { inputHash: string },
) {
  const tokenId = randomBytes(16).toString("base64url");
  const issuedAt = Date.now();
  const mac = confirmationMac(runId, command, proposal, tokenId, issuedAt);
  return new CommandError(
    "confirmation_required",
    "This action can't be undone. Check the effect, then call again with the confirm_token and a reason that names the owner's request.",
    409,
    {
      confirm_token: `${tokenId}.${issuedAt}.${mac}`,
      effect: actionEffect.parse(proposal.effect),
    },
  );
}
// Takes the token and reason out of a two-step tool's input. Other tools keep
// them, so the command's input check rejects them as unexpected fields.
function splitConfirmation(name: string, raw: z.output<typeof actionInput>) {
  if (!mayTakeTwoSteps(name)) return { input: raw };
  const { confirm_token: token, reason, ...input } = raw;
  return { input, token, reason };
}
// Checks the second call of a two-step action. Returns undefined when the
// action takes one call. Doesn't use the token.
async function confirm(
  ctx: CommandContext,
  runId: string,
  command: string,
  proposal: Confirmable & { inputHash: string },
  supplied: { token?: unknown; reason?: unknown },
): Promise<Confirmation | undefined> {
  if (!(proposal.twoSteps ?? takesTwoSteps(command, proposal.input)))
    return undefined;
  // A first call may fill the optional token field with an empty value.
  if (
    supplied.token === undefined ||
    supplied.token === null ||
    supplied.token === ""
  )
    throw confirmationRequired(runId, command, proposal);
  const reason = confirmReason.safeParse(supplied.reason);
  if (!reason.success)
    throw new CommandError(
      "invalid_input",
      "Give a reason that names the owner's request.",
    );
  // A token is exactly "{tokenId}.{issuedAt}.{mac}" as confirmationRequired
  // writes it.
  const parts =
    typeof supplied.token === "string"
      ? /^([\w-]+)\.(\d+)\.([\w-]+)$/.exec(supplied.token)
      : null;
  const [, tokenId, issued, mac] = parts ?? [];
  const issuedAt = Number(issued);
  const valid =
    tokenId &&
    mac &&
    Number.isSafeInteger(issuedAt) &&
    safeEqual(
      mac,
      confirmationMac(runId, command, proposal, tokenId, issuedAt),
    );
  if (!valid) throw confirmationRequired(runId, command, proposal);
  const [used] = await ctx.db
    .select({ tokenId: confirmations.tokenId })
    .from(confirmations)
    .where(
      and(eq(confirmations.runId, runId), eq(confirmations.tokenId, tokenId)),
    );
  if (used) throw confirmationRequired(runId, command, proposal);
  return { tokenId, issuedAt, reason: reason.data };
}
function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
// Marks the token as used. The caller holds the run lock and runs the action
// in the same transaction, so a failed action leaves the token usable.
async function useConfirmation(
  ctx: CommandContext,
  runId: string,
  callId: string | undefined,
  command: string,
  proposal: Confirmable & { inputHash: string },
  confirmation: Confirmation,
) {
  await ctx.db.insert(confirmations).values({
    runId,
    tokenId: confirmation.tokenId,
    callId,
    command,
    inputHash: proposal.inputHash,
    effect: proposal.effect,
    reason: confirmation.reason,
    issuedAt: new Date(confirmation.issuedAt).toISOString(),
    usedAt: new Date().toISOString(),
  });
}
const runPolicy = z.looseObject({
  permissionMode: z.string().optional(),
  actionApprovals: actionApprovals.optional(),
});
// A device attesting local work must still own an active delegated run.
export async function requireActiveDelegatedRun(ctx: CommandContext) {
  if (!ctx.actor.agentId || !ctx.actor.runId) throw deny();
  await lockRun(ctx, ctx.actor.runId);
  return { runId: ctx.actor.runId, agentId: ctx.actor.agentId };
}
type RunPolicy = Awaited<ReturnType<typeof lockRun>>;
async function lockRun(ctx: CommandContext, runId: string, deviceKey?: string) {
  if (
    deviceKey
      ? ctx.actor.agentId
      : !ctx.actor.agentId || ctx.actor.runId !== runId
  )
    throw deny();
  const ownerRun = and(
    eq(agentRuns.id, runId),
    eq(agentRuns.workspaceId, ctx.actor.workspaceId),
    eq(agentRuns.ownerId, ctx.actor.memberId),
  );
  const [bound] = await ctx.db
    .select({ answerId: agentRuns.answerId })
    .from(agentRuns)
    .where(ownerRun);
  if (!bound) throw missing();
  // Take the answer lock before the journal, as publication and run writers do.
  await requireThread(ctx, bound.answerId, "author");
  const [run] = await ctx.db
    .select()
    .from(agentRuns)
    .where(ownerRun)
    .for("update");
  if (!run) throw missing();
  if (
    (deviceKey && !matchesDevice(run.deviceHash, deviceKey)) ||
    !["running", "waiting_approval", "waiting_input"].includes(run.state)
  )
    throw deny();
  // The run's registered permission mode and group settings decide visible
  // changes (04 9-13, 9-14).
  const policy = runPolicy.safeParse(run.promptSettings).data;
  return {
    fullAccess: policy?.permissionMode === "full-access",
    approvals: policy?.actionApprovals ?? {},
  };
}
function key(runId: string, callId: string) {
  return and(eq(calls.runId, runId), eq(calls.callId, callId));
}
function groupOf(command: string, input: unknown) {
  const name = delegatedActionName.safeParse(command);
  return name.success
    ? delegatedActionGroup(name.data, actionInput.parse(input))
    : undefined;
}
// "Allow for this run" and "Always allow" let later calls of the same group in
// the run go without a card (04 9-5, 9-14). Returns the widest scope that
// covers the group. The caller holds the run lock.
async function allowedForRun(
  ctx: CommandContext,
  runId: string,
  group: ActionGroup | undefined,
) {
  if (!group) return undefined;
  const allowed = await ctx.db
    .select({
      command: calls.command,
      input: calls.input,
      effect: calls.effect,
      scope: calls.scope,
    })
    .from(calls)
    .where(
      and(
        eq(calls.runId, runId),
        eq(calls.decision, "allow"),
        inArray(calls.scope, ["run", "always"]),
      ),
    );
  const scopes = allowed
    .filter((row) => {
      const effectGroup =
        row.command === "thread.publish" &&
        typeof row.effect === "object" &&
        row.effect &&
        "group" in row.effect &&
        (row.effect.group === "posts" || row.effect.group === "issues_prs")
          ? row.effect.group
          : undefined;
      return (effectGroup ?? groupOf(row.command, row.input)) === group;
    })
    .map((row) => row.scope);
  if (scopes.includes("always")) return "always";
  if (scopes.includes("run")) return "run";
  return undefined;
}
type Basis = z.output<typeof approvalBasis>;
function basisOfScope(scope: "run" | "always"): Basis {
  return scope === "run" ? "allowed-for-run" : "always-allowed";
}
function proposalSchema(registry: Registry, name: string) {
  if (isLocalRepoTool(name)) return localRepoInputs[name];
  if (name === localAttachmentUploadName) return localAttachmentUpload;
  const command = registry.commands.get(name);
  if (!command || !registry.agentActions.has(name)) throw deny();
  return name === pluginCommands.callRunTool.name
    ? runToolArgs
    : command.definition.input;
}
// Parses a proposed input as the command takes it. Rejects fields the command
// doesn't take.
function parseProposal(registry: Registry, name: string, raw: unknown) {
  const schema = proposalSchema(registry, name);
  const supplied = actionInput.parse(raw);
  const input = actionInput.parse(schema.parse(supplied));
  if (Object.keys(supplied).some((field) => !Object.hasOwn(input, field))) {
    throw new CommandError(
      "invalid_input",
      "Unexpected field in the proposed action.",
    );
  }
  return input;
}
// The device runs local folder and Git tools, so the server only rules on them
// (04 9-14): the owner must see the project, and each change asks for approval.
// The effect is the call itself.
async function localRepoProposal(
  registry: Registry,
  ctx: CommandContext,
  name: string,
  input: z.output<typeof actionInput>,
) {
  // The device receives repository and branch identifiers from the project and merged PR.
  if (name === "local.repo.cleanupMerged") {
    const { pullId } = localRepoInputs[name].parse(input);
    const { pull, project } = await authorizePull(ctx, pullId);
    if (pull.state !== "merged" || pull.headBranch === project.defaultBranch)
      throw new CommandError(
        "conflict",
        "Only a merged Issue branch can be cleaned up.",
        409,
      );
    const [issue] = await ctx.db
      .select({ number: projectIssues.number })
      .from(projectIssues)
      .where(
        and(
          eq(projectIssues.threadId, pull.issueId),
          eq(projectIssues.projectId, project.id),
        ),
      );
    if (!issue) throw missing();
    const target = {
      projectId: project.id,
      branch: pull.headBranch,
      headSha: pull.headSha,
      issueKey: issueIdentifier(project.identifier, issue.number),
    };
    return { requiresApproval: true, effect: { command: name, input: target } };
  }
  if (name === "local.repo.link") {
    const fields = localRepoInputs[name].parse(input);
    const project = await requireProject(ctx, fields.projectId);
    return {
      requiresApproval: true,
      effect: {
        command: name,
        input: {
          ...fields,
          name: project.name,
          repository: project.repository,
          defaultBranch: project.defaultBranch,
        },
      },
    };
  }
  const { projectId } = z.object({ projectId: z.uuid() }).parse(input);
  const visible = registry.visibility.get("project");
  if (!visible || !(await visible(ctx.db, ctx.actor, projectId)))
    throw new CommandError("not_found", "Project not found.", 404);
  return { requiresApproval: true, effect: { command: name, input } };
}
async function inspect(
  registry: Registry,
  ctx: CommandContext,
  name: string,
  raw: unknown,
  mode: "preview" | "replay",
  policy: RunPolicy,
) {
  const handler = registry.agentActions.get(name);
  const outsideUpload = name === localAttachmentUploadName;
  if (!handler && !isLocalRepoTool(name) && !outsideUpload) throw deny();
  const input = parseProposal(registry, name, raw);
  // The device read the file outside its folders and uploads it after the
  // owner allows it (04 9-11). The effect names the file it read.
  const proposed = handler
    ? await handler(input, ctx, mode)
    : outsideUpload
      ? { requiresApproval: true, effect: { command: name, input } }
      : await localRepoProposal(registry, ctx, name, input);
  const effect = actionEffect.parse(proposed.effect);
  const group =
    ("group" in proposed ? proposed.group : undefined) ?? groupOf(name, input);
  const setting =
    proposed.requiresApproval && group ? policy.approvals[group] : undefined;
  if (setting === "never") throw actionOff();
  const deletions = dataApplyDeletions(name, effect);
  // Full access and "Always allow" run the change without the card. Full
  // access shows as not needed (04 completion 45).
  const basis: Basis | undefined =
    !proposed.requiresApproval || (policy.fullAccess && !deletions)
      ? "not-needed"
      : setting === "always_allow" && !deletions
        ? "always-allowed"
        : undefined;
  const waived = proposed.requiresApproval && basis !== undefined;
  const twoSteps = "twoSteps" in proposed ? proposed.twoSteps : undefined;
  return {
    input,
    inputHash: inputDigest(input),
    requiresApproval: proposed.requiresApproval && !waived,
    waived,
    basis,
    group,
    effect,
    twoSteps,
  };
}
type Proposed = Omit<
  Awaited<ReturnType<typeof inspect>>,
  "waived" | "basis" | "group" | "twoSteps"
>;
type Receipt = typeof calls.$inferSelect;
// A resent proposal answers as the first one did (V-12): with the reason it
// went without a card, or with the card. A card still open is skipped once
// "Allow for this run" or "Always allow" covers its group (04 9-5).
async function answeredApproval(
  ctx: CommandContext,
  row: Receipt,
  group: ActionGroup | undefined,
  basis: Basis | undefined,
) {
  if (row.approvalBasis)
    return { requiresApproval: false, approval: row.approvalBasis };
  // Recorded before the basis was kept.
  if (!row.requiresApproval)
    return { requiresApproval: false, approval: basis ?? "not-needed" };
  if (row.decision) return { requiresApproval: true, approval: undefined };
  const allowed = !dataApplyDeletions(
    row.command,
    actionEffect.parse(row.effect),
  )
    ? await allowedForRun(ctx, row.runId, group)
    : undefined;
  return {
    requiresApproval: !allowed,
    approval: allowed && basisOfScope(allowed),
  };
}
function sameCall(
  row: Receipt,
  name: string,
  agentId: string,
  inputHash: string,
) {
  if (
    row.command !== name ||
    row.agentId !== agentId ||
    row.inputHash !== inputHash
  )
    throw conflict();
}
function sameEffect(row: Receipt, proposal: Proposed) {
  if (
    row.requiresApproval !== proposal.requiresApproval ||
    !isDeepStrictEqual(row.effect, proposal.effect)
  )
    throw conflict();
}

export function registerActionApproval(registry: Registry) {
  registry.register(
    c.previewAction,
    async ({ runId, callId, command, input, includeApproval }, ctx) => {
      checkDelegatedVariant(command, input);
      const policy = await lockRun(ctx, runId);
      const agentId = ctx.actor.agentId;
      if (!agentId) throw deny();
      const [row] = await ctx.db.select().from(calls).where(key(runId, callId));
      const supplied = splitConfirmation(command, input);
      const {
        waived: _,
        basis,
        group: resolvedGroup,
        twoSteps,
        ...proposal
      } = await inspect(
        registry,
        ctx,
        command,
        supplied.input,
        row?.appliedAt ? "replay" : "preview",
        policy,
      );
      // The preview of a two-step action's first call returns the effect and a
      // token (04 9-15). It never uses the token. The device issues and checks
      // the tokens of the tools it answers.
      if (!row?.appliedAt && !isLocalRepoTool(command))
        await confirm(ctx, runId, command, { ...proposal, twoSteps }, supplied);
      const group =
        resolvedGroup ?? delegatedActionGroup(command, proposal.input);
      if (row) {
        sameCall(row, command, agentId, proposal.inputHash);
        if (!row.appliedAt) sameEffect(row, proposal);
        const answered = await answeredApproval(ctx, row, group, basis);
        return {
          inputHash: row.inputHash,
          requiresApproval: answered.requiresApproval,
          effect: actionEffect.parse(row.effect),
          group,
          ...(includeApproval && { approval: answered.approval }),
        };
      }
      const allowed =
        proposal.requiresApproval &&
        !dataApplyDeletions(command, proposal.effect)
          ? await allowedForRun(ctx, runId, group)
          : undefined;
      const approval = !proposal.requiresApproval
        ? (basis ?? "not-needed")
        : allowed && basisOfScope(allowed);
      await ctx.db.insert(calls).values({
        runId,
        callId,
        agentId,
        command,
        ...proposal,
        approvalBasis: approval ?? null,
      });
      return {
        inputHash: proposal.inputHash,
        requiresApproval: proposal.requiresApproval && !allowed,
        effect: proposal.effect,
        group,
        ...(includeApproval && { approval }),
      };
    },
  );
  registry.register(
    c.approveAction,
    async (
      {
        runId,
        deviceKey,
        callId,
        command,
        inputHash,
        decision,
        scope,
        deletionNames,
      },
      ctx,
    ) => {
      const policy = await lockRun(ctx, runId, deviceKey);
      const where = key(runId, callId);
      const [row] = await ctx.db.select().from(calls).where(where);
      if (!row) throw missing();
      const reach = decision === "allow" ? (scope ?? "call") : null;
      if (
        row.command !== command ||
        row.inputHash !== inputHash ||
        !row.requiresApproval ||
        // An applied call without a decision ran without a card.
        (row.appliedAt && !row.decision) ||
        (row.decision &&
          (row.decision !== decision ||
            (reach && (row.scope ?? "call") !== reach)))
      )
        throw conflict();
      if (decision === "allow") {
        const agentCtx = {
          ...ctx,
          actor: { ...ctx.actor, agentId: row.agentId, runId },
        };
        const proposal = await inspect(
          registry,
          agentCtx,
          command,
          row.input,
          row.appliedAt ? "replay" : "preview",
          policy,
        );
        if (!row.appliedAt) sameEffect(row, proposal);
        const deletions = dataApplyDeletions(command, proposal.effect);
        if (
          (deletions && reach !== "call") ||
          !applyDeletionsConfirmed(deletions ?? [], deletionNames)
        )
          throw new CommandError(
            "invalid_input",
            "Type each name to confirm its deletion.",
            400,
          );
      }
      if (!row.decision)
        await ctx.db
          .update(calls)
          .set({
            decision,
            scope: reach,
            decidedBy: ctx.actor.memberId,
            decidedAt: new Date().toISOString(),
          })
          .where(where);
      return { decision };
    },
  );
}

export async function executeDelegatedAction(
  registry: Registry,
  ctx: CommandContext,
  name: string,
  raw: unknown,
  dispatch?: { id: string; reserve: boolean },
) {
  checkDelegatedVariant(name, raw);
  const { runId, agentId } = ctx.actor;
  if (!agentId) throw unapproved();
  const command = registry.commands.get(name);
  if (!command) throw missing();
  // A credential without a run has no approvals or confirmations. It still
  // makes the Private changes that need neither (04 9-4).
  if (!runId) {
    const { callId: _callId, ...fields } = actionInput.parse(raw);
    const proposal = await inspect(
      registry,
      ctx,
      name,
      splitConfirmation(name, fields).input,
      "preview",
      { fullAccess: false, approvals: {} },
    );
    if (
      proposal.requiresApproval ||
      (proposal.twoSteps ?? takesTwoSteps(name, proposal.input))
    )
      throw unapproved();
    return command.run(proposal.input, ctx);
  }
  const policy = await lockRun(ctx, runId);
  const { callId: rawId, ...fields } = actionInput.parse(raw);
  const supplied = splitConfirmation(name, fields);
  const callId = actionCallId.safeParse(rawId);
  const where = callId.success ? key(runId, callId.data) : undefined;
  const [row] = where ? await ctx.db.select().from(calls).where(where) : [];
  const {
    waived,
    basis,
    group: resolvedGroup,
    twoSteps,
    ...proposal
  } = await inspect(
    registry,
    ctx,
    name,
    supplied.input,
    row?.appliedAt ? "replay" : "preview",
    policy,
  );
  if (row) {
    sameCall(row, name, agentId, proposal.inputHash);
    if (row.appliedAt) return row.result;
    if (row.decision === "deny")
      throw new CommandError(
        "approval_denied",
        "The member denied this action.",
        403,
      );
    sameEffect(row, proposal);
  }
  // 04 9-14: a two-step action is confirmed before the approval check.
  const confirmation = await confirm(
    ctx,
    runId,
    name,
    { ...proposal, twoSteps },
    supplied,
  );
  if (!callId.success || !where) {
    if (proposal.requiresApproval) throw unapproved();
    if (dispatch || waived)
      throw new CommandError(
        "invalid_input",
        "Provide the originating call ID.",
      );
    // A Private change needs no receipt. Older runtimes call it without an ID.
    if (confirmation)
      await useConfirmation(
        ctx,
        runId,
        undefined,
        name,
        proposal,
        confirmation,
      );
    return command.run(proposal.input, ctx);
  }
  const runAllowed =
    proposal.requiresApproval &&
    row?.decision !== "allow" &&
    !dataApplyDeletions(name, proposal.effect) &&
    (await allowedForRun(
      ctx,
      runId,
      resolvedGroup ?? groupOf(name, proposal.input),
    ));
  if (proposal.requiresApproval && row?.decision !== "allow" && !runAllowed)
    throw unapproved();
  if (!row)
    await ctx.db.insert(calls).values({
      runId,
      agentId,
      callId: callId.data,
      command: name,
      ...proposal,
      approvalBasis: !proposal.requiresApproval
        ? (basis ?? "not-needed")
        : runAllowed
          ? basisOfScope(runAllowed)
          : null,
    });
  if (name === pluginCommands.callRunTool.name) {
    if (!dispatch) throw deny();
    if (dispatch.reserve) {
      if (row?.dispatchId)
        throw new CommandError(
          "call_outcome_unknown",
          "This call has already been dispatched. Its result is not available.",
          409,
        );
      await ctx.db.update(calls).set({ dispatchId: dispatch.id }).where(where);
      return;
    }
    if (row?.dispatchId !== dispatch.id) throw deny();
  }
  if (confirmation)
    await useConfirmation(
      ctx,
      runId,
      callId.data,
      name,
      proposal,
      confirmation,
    );
  const args = dispatch
    ? { ...proposal.input, callId: callId.data }
    : proposal.input;
  const result = await command.run(args, {
    ...ctx,
    approvedAction:
      (dispatch && !proposal.requiresApproval) ||
      row?.decision === "allow" ||
      waived ||
      runAllowed
        ? { command: name, callId: callId.data, effect: proposal.effect }
        : undefined,
  });
  await ctx.db
    .update(calls)
    .set({ appliedAt: new Date().toISOString(), result })
    .where(where);
  return result;
}
