import { CommandError } from "./registry.ts";

const forbiddenSecretFields: Record<string, readonly string[]> = {
  "aiModel.create": ["apiKey", "api_key", "grant", "loginId", "login_id"],
  "aiModel.connect": ["apiKey", "api_key", "grant"],
  "aiModel.update": ["apiKey", "api_key", "grant"],
};

// Preview and dispatch must reject forbidden delegated variants and secret
// inputs (04 9-8) before schema validation or deriving an action effect.
export function checkDataPullAgentInput(name: string, input: unknown) {
  if (!input || typeof input !== "object") return;
  const record = input as Record<string, unknown>;
  if (
    name === "thread.create" &&
    ("pull_request" in record || "review" in record)
  )
    throw new CommandError(
      "forbidden",
      "Create a pull request or review as a Private reply first with pullRequest_createFromThread or review_createFromThread, then publish it with thread_publish.",
      403,
    );
  const secrets = forbiddenSecretFields[name];
  if (
    secrets?.some(
      (field) => Object.hasOwn(record, field) && record[field] !== undefined,
    )
  )
    throw new CommandError(
      "forbidden",
      "Agents cannot supply model credentials or server login IDs.",
      403,
    );
  if (
    name === "aiModel.create" &&
    record.scope === "workspace" &&
    record.method === "subscription"
  )
    throw new CommandError(
      "forbidden",
      "Workspace subscription models require a member session.",
      403,
    );
}
