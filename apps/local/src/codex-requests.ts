import { isDeepStrictEqual as equal } from "node:util";
import { z } from "zod";
import type { Fields } from "./codex.ts";
import { humanDecisions, permissionProfile } from "./codex-approval.ts";
import { LocalError } from "./http.ts";
import { publicFormAnswer } from "./run-privacy.ts";

const invalid = () =>
  new LocalError(
    "invalid_response",
    "This response is not offered by the harness.",
    400,
  );
const fields = z.record(z.string(), z.unknown());
const choice = z.union([z.string(), fields]);
const networkRule = z.strictObject({
  host: z.string(),
  action: z.enum(["allow", "deny"]),
});
const rpcError = {
  code: -32601,
  message: "No supported result for this request.",
};
type Reply =
  | { result: Fields; log: Fields }
  | { error: typeof rpcError; log: Fields };
type Card = {
  kind: string;
  choices: unknown[];
  respond: (result: Fields) => Reply;
  blocking: boolean;
};
const accepted = (result: Fields, log = result): Reply => ({ result, log });
const sameChoice = (choices: unknown[], value: unknown) =>
  choices.some((x) => equal(x, value));
const question = z.object({
  id: z.string(),
  header: z.string(),
  question: z.string(),
  isSecret: z.boolean(),
  isOther: z.boolean(),
  options: z
    .array(z.object({ label: z.string(), description: z.string() }))
    .nullable(),
});

function offeredDecisions(method: string, p: Fields) {
  const listed = Array.isArray(p.availableDecisions)
    ? z.array(choice).parse(p.availableDecisions)
    : undefined;
  if (p.kind === "humanCommand")
    return (listed ?? humanDecisions).filter(
      (d) => typeof d === "string" && humanDecisions.includes(d),
    );
  if (listed) return listed;
  const decisions: unknown[] = ["accept", "acceptForSession"];
  if (method === "item/commandExecution/requestApproval") {
    if (p.proposedExecpolicyAmendment)
      decisions.push({
        acceptWithExecpolicyAmendment: {
          execpolicy_amendment: z
            .array(z.string())
            .parse(p.proposedExecpolicyAmendment),
        },
      });
    for (const rule of z
      .array(networkRule)
      .nullish()
      .parse(p.proposedNetworkPolicyAmendments) ?? [])
      decisions.push({
        applyNetworkPolicyAmendment: { network_policy_amendment: rule },
      });
  }
  return [...decisions, "decline", "cancel"];
}

function approval(choices: unknown[], kind: string): Card {
  return {
    kind,
    choices,
    blocking: true,
    respond(input) {
      const { decision } = z.strictObject({ decision: choice }).parse(input);
      if (!sameChoice(choices, decision)) throw invalid();
      return accepted({ decision });
    },
  };
}

function permissions(p: Fields): Card {
  const requested = permissionProfile.parse(p.permissions);
  return {
    kind: "permissions",
    choices: ["turn", "session"],
    blocking: true,
    respond(input) {
      const result = z
        .strictObject({
          permissions: permissionProfile,
          scope: z.enum(["turn", "session"]),
          strictAutoReview: z.boolean().optional(),
        })
        .parse(input);
      const grant = result.permissions;
      if (
        grant.network?.enabled === true &&
        requested.network?.enabled !== true
      )
        throw invalid();
      if (grant.fileSystem) {
        const fs = requested.fileSystem;
        if (!fs) throw invalid();
        for (const key of ["read", "write", "entries"] as const) {
          const allowed: readonly unknown[] = fs[key] ?? [];
          if (grant.fileSystem[key]?.some((v) => !sameChoice([...allowed], v)))
            throw invalid();
        }
        if (
          fs.entries?.some(
            (v) =>
              v.access === "deny" &&
              !sameChoice(grant.fileSystem?.entries ?? [], v),
          )
        )
          throw invalid();
        if (
          fs.globScanMaxDepth != null &&
          (grant.fileSystem.globScanMaxDepth ?? Infinity) > fs.globScanMaxDepth
        )
          throw invalid();
      }
      return accepted(result);
    },
  };
}

function userInput(p: Fields): Card {
  const questions = z.array(question).min(1).parse(p.questions);
  if (new Set(questions.map((q) => q.id)).size !== questions.length)
    throw invalid();
  return {
    kind: "question",
    choices: [],
    blocking: p.isBlocking !== false,
    respond(input) {
      const { answers } = z
        .strictObject({
          answers: z.record(
            z.string(),
            z.strictObject({ answers: z.array(z.string()).min(1) }),
          ),
        })
        .parse(input);
      if (Object.keys(answers).length !== questions.length) throw invalid();
      const visible: Record<
        string,
        { answers: string[] } | { answered: true }
      > = Object.create(null);
      for (const q of questions) {
        const value = Object.hasOwn(answers, q.id) ? answers[q.id] : undefined;
        if (
          !value ||
          (!q.isOther &&
            q.options?.length &&
            value.answers.some((a) => !q.options?.some((o) => o.label === a)))
        )
          throw invalid();
        visible[q.id] = q.isSecret ? { answered: true } : value;
      }
      return accepted({ answers }, { answers: visible });
    },
  };
}

export function requestCard(method: string, p: Fields): Card {
  if (method === "item/permissions/requestApproval") return permissions(p);
  if (
    method === "item/commandExecution/requestApproval" ||
    method === "item/fileChange/requestApproval"
  ) {
    const decisions = offeredDecisions(method, p);
    // A request with no decision Work System can offer, such as a managed
    // checkpoint listing only session-wide approval, is unsupported (04 5-3, 5-9).
    if (!decisions.length) return unsupported();
    return approval(
      decisions,
      method.includes("commandExecution") ? "command" : "file_change",
    );
  }
  if (method === "item/tool/requestUserInput") return userInput(p);
  if (method === "mcpServer/elicitation/request") {
    const mode = z
      .enum([
        "form",
        "openai/form",
        "openaiForm",
        "url",
        "openai/userVerification",
      ])
      .parse(p.mode);
    // Work System does not negotiate device verification, so it never returns a
    // proof. The card shows the request and offers only decline or cancel (04 5-8).
    const verification = mode === "openai/userVerification";
    return {
      kind: "elicitation",
      choices: verification
        ? ["decline", "cancel"]
        : ["accept", "decline", "cancel"],
      blocking: true,
      respond(input) {
        const r = z
          .strictObject({
            action: z.enum(["accept", "decline", "cancel"]),
            content: z.json().nullable(),
            _meta: z.json().nullable().default(null),
          })
          .parse(input);
        if (verification && r.action === "accept") throw invalid();
        if ((r.action !== "accept" || mode === "url") && r.content !== null)
          throw invalid();
        if (
          r.action === "accept" &&
          mode !== "url" &&
          !fields.safeParse(r.content).success
        )
          throw invalid();
        if (r.action === "accept" && mode !== "url") {
          const schema = fields.parse(p.requestedSchema);
          const content = fields.parse(r.content);
          try {
            if (!z.fromJSONSchema(schema).safeParse(content).success)
              throw invalid();
          } catch {
            throw invalid();
          }
          return accepted(r, {
            action: r.action,
            content: publicFormAnswer(schema, content),
          });
        }
        return accepted(r, { action: r.action });
      },
    };
  }
  if (method === "item/tool/call")
    return {
      kind: "dynamic_tool",
      choices: [],
      blocking: true,
      respond(input) {
        const item = z.discriminatedUnion("type", [
          z.strictObject({ type: z.literal("inputText"), text: z.string() }),
          z.strictObject({
            type: z.literal("inputImage"),
            imageUrl: z.string(),
          }),
          z.strictObject({
            type: z.literal("inputAudio"),
            audioUrl: z.string(),
          }),
        ]);
        const result = z
          .strictObject({ success: z.boolean(), contentItems: z.array(item) })
          .parse(input);
        return accepted(result);
      },
    };
  if (method === "execCommandApproval" || method === "applyPatchApproval") {
    const choices: unknown[] = ["approved", "approved_for_session", "abort"];
    if (p.proposedExecpolicyAmendment)
      choices.push({
        approved_execpolicy_amendment: {
          proposed_execpolicy_amendment: z
            .array(z.string())
            .parse(p.proposedExecpolicyAmendment),
        },
      });
    return {
      kind: "legacy_approval",
      choices: [...choices, { denied: { rejection: "" } }],
      blocking: true,
      respond(input) {
        const { decision } = z.strictObject({ decision: choice }).parse(input);
        if (
          !sameChoice(choices, decision) &&
          !z
            .strictObject({ denied: z.strictObject({ rejection: z.string() }) })
            .safeParse(decision).success
        )
          throw invalid();
        return accepted({ decision });
      },
    };
  }
  const choices = z.array(choice).optional().parse(p.availableDecisions) ?? [];
  if (choices.length) return approval(choices, "unknown");
  return unsupported();
}

function unsupported(): Card {
  return {
    kind: "unknown",
    choices: [],
    blocking: true,
    respond(input) {
      z.strictObject({ unsupported: z.literal(true) }).parse(input);
      return { error: rpcError, log: { unsupported: true } };
    },
  };
}
