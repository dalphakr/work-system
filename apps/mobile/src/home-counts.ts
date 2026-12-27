import type { Session, Workspace } from "./api";

export type HomeCounts = {
  workspace: number;
  projects: (number | null)[];
};

const prefix = "ws-mobile:home-rows:1:";
type Registration = Pick<Workspace, "origin" | "lifetime" | "platform">;
type Owner = {
  signal: AbortSignal;
  key?: string;
  counts?: HomeCounts;
};
let owner: Owner | undefined;

function readCounts(raw: string | null): HomeCounts | undefined {
  if (!raw) return;
  const value: unknown = JSON.parse(raw);
  if (
    !value ||
    typeof value !== "object" ||
    !("workspace" in value) ||
    typeof value.workspace !== "number" ||
    !Number.isSafeInteger(value.workspace) ||
    value.workspace < 0 ||
    !("projects" in value) ||
    !Array.isArray(value.projects)
  )
    return;
  // Never expand a corrupt stored number into an unbounded DOM allocation.
  let rows = value.workspace + value.projects.length;
  for (const count of value.projects) {
    if (count === null) continue;
    if (!Number.isSafeInteger(count) || count < 1) return;
    rows += count;
  }
  if (rows > 10000) return;
  return { workspace: value.workspace, projects: value.projects };
}

function removeOtherCounts(keep?: string) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix) && key !== keep) localStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable. A different registration cannot read the old slot.
  }
}

export function clearHomeCounts() {
  owner = undefined;
  removeOtherCounts();
}

// Only a verified registration may restore a shape. The storage key scopes
// counts without persisting an origin, member ID or workspace ID in clear text.
export async function activateHomeCounts(
  api: Registration,
  me: {
    member: Pick<Session["member"], "id">;
    workspace: Pick<Session["workspace"], "id">;
  },
) {
  const { signal } = api.lifetime;
  if (api.platform !== "android" || signal.aborted) return;
  const current: Owner = { signal };
  owner = current;
  signal.addEventListener(
    "abort",
    () => {
      if (owner === current) clearHomeCounts();
    },
    { once: true },
  );
  try {
    const scope = JSON.stringify([api.origin, me.workspace.id, me.member.id]);
    const hash = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(scope),
    );
    if (owner !== current) return;
    current.key =
      prefix +
      Array.from(new Uint8Array(hash), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    removeOtherCounts(current.key);
    current.counts = readCounts(localStorage.getItem(current.key));
  } catch {
    if (owner === current) removeOtherCounts();
  }
}

export function homeCounts(api: Registration) {
  return owner?.signal === api.lifetime.signal ? owner.counts : undefined;
}

export function rememberHomeCounts(api: Registration, counts: HomeCounts) {
  if (!owner || owner.signal !== api.lifetime.signal) return;
  owner.counts = counts;
  if (!owner.key) return;
  try {
    const value = JSON.stringify(counts);
    if (localStorage.getItem(owner.key) !== value)
      localStorage.setItem(owner.key, value);
  } catch {
    // Keep the in-session shape even when persistence is disabled.
  }
}

const workspaceWidths = [64, 118, 56, 92, 76, 104];
const childWidths = [52, 64, 86, 70];

export function placeholderRows(counts?: HomeCounts) {
  const workspace = Array.from(
    { length: counts?.workspace ?? 3 },
    (_, index) => ({
      position: index,
      width: workspaceWidths[index % workspaceWidths.length],
      child: false,
    }),
  );
  const projects = [];
  for (const children of counts?.projects ?? []) {
    projects.push({ position: projects.length, width: 92, child: false });
    for (let i = 0; i < (children ?? 0); i++) {
      projects.push({
        position: projects.length,
        width: childWidths[i % childWidths.length],
        child: true,
      });
    }
  }
  return { workspace, projects };
}
