import { planAddress } from "../features/account/open-address.ts";
import { parseFileLink } from "../file-route.ts";
import { browserLocation } from "../location-url.ts";
import { readStorageJson, writeStorage } from "../storage.ts";
import {
  parseWorkspace,
  type Registrations,
  type Saved,
} from "./registrations.ts";

const recentKey = "work-system:ipad:recent-registrations";
const accountPath = /^\/(invite|reset)\/[^/]+\/?$/;
const absolute = /^https?:\/\/[^/?#]/i;
const invalid = () => new Error("Invalid workspace link.");

// Only registration IDs affect ordering. Trust and account details always
// come from the latest native snapshot, never from a previous URL or storage.
function recent() {
  const stored = readStorageJson(recentKey);
  return Array.isArray(stored)
    ? stored.filter((v): v is string => typeof v === "string")
    : [];
}

export function rememberRegistration(snapshot: Registrations) {
  const ids = new Set(snapshot.registrations.map((row) => row.id));
  const previous = recent();
  const order = previous.filter((id) => ids.has(id) && id !== snapshot.active);
  if (ids.has(snapshot.active)) order.unshift(snapshot.active);
  if (
    order.length !== previous.length ||
    order.some((id, i) => previous[i] !== id)
  )
    writeStorage(recentKey, JSON.stringify(order));
}

function registrations(snapshot: Registrations) {
  const order = recent();
  const rank = new Map(order.map((id, i) => [id, order.length - i]));
  return snapshot.registrations.map((row) => ({
    ...row,
    current: row.id === snapshot.active,
    lastUsedAt: row.lastUsedAt ?? rank.get(row.id) ?? 0,
  }));
}

function unsafe(value: string) {
  return (
    value.includes("\\") ||
    Array.from(value).some((char) => {
      const n = char.charCodeAt(0);
      return n < 32 || n === 127;
    })
  );
}

// Never give an arbitrary URL to the loopback origin. Keep the existing
// desktop route parsers responsible for file positions and data queries.
function workspaceURL(value: string, typed: boolean) {
  if (unsafe(value)) throw invalid();
  let text = value.trim();
  const wrapped = typed && /^worksystem:/i.test(text);
  if (wrapped) {
    const link = new URL(text);
    if (
      !/^worksystem:\/\/open\/?\?/i.test(text) ||
      link.hash ||
      link.searchParams.size !== 1
    )
      throw invalid();
    text = link.searchParams.get("url") ?? "";
  }
  if (typed && !wrapped && !absolute.test(text)) {
    if (
      text.includes("://") ||
      (!text.startsWith("[") && /^[^/?#]*:(?!\d+(?:[/?#]|$))/.test(text))
    )
      throw invalid();
    text = `https://${text}`;
  }
  if (
    !absolute.test(text) ||
    unsafe(text) ||
    /^https?:\/\/[^/?#]*@/i.test(text)
  )
    throw invalid();
  const url = new URL(text);
  if (
    url.username ||
    url.password ||
    url.port === "0" ||
    url.pathname.startsWith("//")
  )
    throw invalid();
  const segments = url.pathname.split("/").map(decodeURIComponent);
  if (segments.some(unsafe)) throw invalid();
  const path = url.pathname;
  if (accountPath.test(path) || (path === "/" && !url.hash)) {
    if (segments.some((part) => part.includes("/"))) throw invalid();
    return { url: parseWorkspace(url.href), wrapped };
  }
  if (path === "/") {
    if (
      !/^#\/[a-zA-Z][\w-]*(?:\/[^/]*)?$/.test(url.hash) ||
      !browserLocation(url)
    )
      throw invalid();
  } else if (path.startsWith("/projects/")) {
    const match =
      /^\/projects\/[^/]+\/(files|comments|compare|local-changes)\/.+/.exec(
        path,
      );
    if (!match || segments.some((part) => part.includes("/"))) throw invalid();
    const file = parseFileLink(url);
    if (
      file &&
      Array.from(url.searchParams.keys()).some(
        (key) => key !== "ref" && key !== "pullId",
      )
    )
      throw invalid();
    if (
      match[1] === "compare" &&
      !["base", "head"].every((k) => url.searchParams.has(k))
    )
      throw invalid();
  } else if (/^\/threads\/[^/]+\/?$/.test(path) && !url.hash) {
    // The desktop shell uses a fragment for ordinary conversation threads.
    const id = path.split("/")[2];
    if (!id || decodeURIComponent(id).includes("/")) throw invalid();
    url.pathname = "/";
    url.hash = `/thread/${id}`;
  } else if (
    !/^\/(?:data|threads|attachments|apps)\//.test(path) ||
    url.hash ||
    !browserLocation(url)
  ) {
    throw invalid();
  }
  return { url, wrapped };
}

export type AddressSource = "typed" | "link";

export function planTabletAddress(
  value: string,
  source: AddressSource,
  snapshot: Registrations,
) {
  try {
    const { url, wrapped } = workspaceURL(value, source === "typed");
    const route = url.pathname + url.search + url.hash;
    // Entering a bare server in Add intentionally starts a fresh login,
    // including when another member is already registered on that server.
    const mode =
      source === "typed" && !wrapped && route === "/" ? "typed" : "link";
    const rows = registrations(snapshot);
    const plan = planAddress(url.href, mode, rows);
    return { plan, rows, url, route };
  } catch {
    // URL parser exceptions can include the entire invite or reset token.
    throw invalid();
  }
}

export async function resolveTabletAddress(
  value: string,
  source: AddressSource,
  snapshot: Registrations,
  verify: (row: Saved, origin: string) => Promise<boolean>,
) {
  const { plan, rows, url, route } = planTabletAddress(value, source, snapshot);
  if (plan.kind === "select") return plan;
  if (plan.kind === "add") {
    // Ask the existing native verifier for anonymous origin proof. It never
    // receives a location, a query, a fragment or an account-link token.
    if (url.protocol === "https:") {
      const candidates = rows
        .filter((row) => row.hasServerIdentity)
        .sort(
          (a, b) =>
            Number(b.current) - Number(a.current) ||
            b.lastUsedAt - a.lastUsedAt,
        );
      for (const row of candidates) {
        if (await verify(row, url.origin)) {
          return { kind: "select" as const, registration: row, path: route };
        }
      }
    }
    if (source === "link") return plan;
  }
  return {
    kind: "connect" as const,
    server: url.origin,
    path: route,
    confirm:
      url.protocol === "http:" ||
      (accountPath.test(url.pathname) &&
        !rows.some((row) => row.origin === url.origin)),
  };
}

export function visitWorkspace(path: string) {
  const local = new URL(path, window.location.origin);
  if (
    local.origin !== window.location.origin ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    unsafe(path)
  )
    throw invalid();
  // A fragment-only assignment keeps the old account's JavaScript alive.
  // Clear an account-link referrer and force a new document on the local host.
  if (accountPath.test(window.location.pathname))
    window.history.replaceState(null, "", "/");
  if (
    local.pathname === window.location.pathname &&
    local.search === window.location.search
  ) {
    window.history.replaceState(null, "", path);
    window.location.reload();
  } else {
    window.location.replace(path);
  }
}
