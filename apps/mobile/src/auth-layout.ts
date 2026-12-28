import { getDomain, parse } from "tldts";
import { localHost } from "./address";

// The caller supplies the bound origin, never an invitation or reset URL.
// The last part is indivisible when abbreviating, including a non-default port.
export function addressParts(origin: string) {
  const { protocol, hostname, host } = new URL(origin);
  if (protocol !== "https:") return [`${protocol}//${host}`];
  const domain = getDomain(hostname, { allowPrivateDomains: true });
  if (
    !domain ||
    hostname.endsWith(".") ||
    !hostname.endsWith(`.${domain}`) ||
    localHost(hostname) ||
    hostname.endsWith(".localhost")
  )
    return [host];

  // A private network can have an unknown suffix. Don't trust the default
  // last-label fallback in that case, even if it resembles a public name.
  const suffix = parse(hostname, {
    allowPrivateDomains: true,
    detectSpecialUse: true,
  });
  if (!suffix.isIcann && !suffix.isPrivate && !suffix.isSpecialUse)
    return [host];

  const start = hostname.length - domain.length;
  const labels = hostname.slice(0, start - 1).split(".");
  return [...labels.map((label) => `${label}.`), host.slice(start)];
}

// null requests wrapping the original parts, not clipping the last candidate.
export function fitAddress(
  parts: string[],
  room: number,
  width: (text: string) => number,
) {
  for (let first = 0; first < parts.length; first++) {
    const candidate = (first ? "…" : "") + parts.slice(first).join("");
    if (width(candidate) <= room) return candidate;
  }
  return null;
}

type Bounds = Pick<DOMRect, "top" | "bottom">;

// Both shells resize the web view for the keyboard and its accessory.
// For sign-in keep the submit action in reach even on short viewports.
export function authScrollDelta(
  view: Bounds,
  field: Bounds,
  submit: Bounds,
  signIn: boolean,
) {
  const top = view.top + 12;
  const bottom = view.bottom - 12;
  if (!signIn && field.bottom - field.top > bottom - top) return 0;
  const end =
    signIn || submit.bottom - field.top <= bottom - top
      ? submit.bottom
      : field.bottom;
  if (end > bottom) return Math.ceil(end - bottom);
  if (field.top < top)
    return Math.max(Math.ceil(end - bottom), Math.floor(field.top - top));
  return 0;
}

const inviteFade = 24;
const joinClearance = 12;

export function compactInvite(
  view: Bounds,
  name: Bounds,
  password: Bounds,
  submit: Bounds,
) {
  // Reconstruct the uncompressed height so resizing the form cannot
  // alternate between the two gap sizes on a short phone.
  const normalHeight =
    name.bottom -
    name.top +
    20 +
    (password.bottom - password.top) +
    24 +
    (submit.bottom - submit.top);
  return normalHeight > view.bottom - view.top - inviteFade - joinClearance;
}

// Keep the first complete invitation field through Join between the
// 24pt fade and the keyboard. Never scroll past the active field to fit Join.
export function invitePosition(
  view: Bounds,
  fields: readonly Bounds[],
  active: Bounds,
  submit: Bounds,
  scrollTop: number,
) {
  const top = view.top + inviteFade;
  const bottom = view.bottom - joinClearance;
  if (submit.bottom + scrollTop <= bottom) return 0;
  const first = fields.find(
    (field) =>
      field.top <= active.top && submit.bottom - field.top <= bottom - top,
  );
  const start = first ?? active;
  return Math.max(0, Math.round(scrollTop + start.top - top));
}

// The iPhone scrollport starts below the status bar. Measure from the
// unscrolled form so Next and Previous settle at the same position as a tap.
export function signInPosition(
  view: Bounds,
  field: Bounds,
  submit: Bounds,
  lines: readonly Bounds[],
  scrollTop: number,
) {
  const minimum = Math.max(
    0,
    Math.ceil(submit.bottom + scrollTop - view.bottom + 12),
  );
  let offset = minimum;
  if (minimum) {
    const fade = 24;
    for (const line of lines) {
      const edge = view.top + offset - scrollTop;
      if (line.bottom <= edge || line.top >= edge + fade) continue;
      if (field.top - line.bottom < fade) break;
      offset = Math.ceil(line.bottom + scrollTop - view.top);
    }
  }
  return { offset, extra: offset - minimum };
}
