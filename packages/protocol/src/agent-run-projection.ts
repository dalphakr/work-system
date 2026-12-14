import { z } from "zod";
import type { RunLogItem } from "./agent-runs.ts";
import { publicRunRowItem } from "./run-row-tools.ts";

type Cut = NonNullable<RunLogItem["truncation"]>[number];
type Json = Extract<RunLogItem, { kind: "unknown" }>["detail"];
// Codex's turn/plan/updated, which the local runtime also records for Claude Code's todo tools.
const todoPlan = z.object({
  explanation: z.string().nullish(),
  plan: z.array(z.object({ step: z.string(), status: z.string() })),
});
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export function displayLength(text: string) {
  if (/^[\x20-\x7e]*$/.test(text)) return text.length;
  let count = 0;
  for (const _ of segmenter.segment(text)) count++;
  return count;
}
export class RunDisplayLimits {
  readonly cuts: Cut[];
  constructor(original: Cut[] = []) {
    this.cuts = [...original];
  }
  record(field: string, unit: Cut["unit"], original: number, kept: number) {
    if (original <= kept) return;
    const before = this.cuts.find((c) => c.field === field && c.unit === unit);
    if (before) {
      // A device may already have applied the per-item limit before upload.
      const index = this.cuts.indexOf(before);
      this.cuts[index] = {
        ...before,
        omitted: before.omitted + original - kept,
      };
    } else this.cuts.push({ field, unit, original, omitted: original - kept });
  }
  text(
    value: string,
    limit: number,
    field: string,
    mode: "head" | "tail" | "both" = "head",
  ) {
    if (value.length <= limit) return value;
    const chars = Array.from(segmenter.segment(value), (part) => part.segment);
    if (chars.length <= limit) return value;
    this.record(field, "characters", chars.length, limit);
    if (!limit) return "";
    if (mode === "tail") return chars.slice(-limit).join("");
    if (mode === "both")
      return (
        chars.slice(0, limit / 2).join("") + chars.slice(-limit / 2).join("")
      );
    return chars.slice(0, limit).join("");
  }
  progress(items: string[]) {
    this.record("progress", "entries", items.length, 20);
    return items
      .slice(-20)
      .map((item, i) => this.text(item, 1000, `progress.${i}`));
  }
  fields(value: Json, field: string): Json {
    if (typeof value === "string") return this.text(value, 4000, field);
    if (Array.isArray(value))
      return value.map((v, i) => this.fields(v, `${field}.${i}`));
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [
          k,
          this.fields(v, `${field}.${k}`),
        ]),
      );
    return value;
  }
}
function nativeItemType(detail: unknown) {
  if (!detail || typeof detail !== "object" || !("item" in detail)) return;
  const item = detail.item;
  if (
    item &&
    typeof item === "object" &&
    "type" in item &&
    typeof item.type === "string"
  )
    return item.type;
}

// Older devices sent the whole native item as unknown.detail. Never take a
// path, inline original, or claimed attachment from that unverified payload.
export function maskLegacyRunImage(entry: RunLogItem): RunLogItem {
  if (entry.kind !== "unknown") return entry;
  let kind: "view" | "generation" | undefined;
  let detail: unknown = entry.detail;
  if (entry.method.startsWith("item/imageGeneration/")) kind = "generation";
  if (entry.method.startsWith("item/imageView/")) kind = "view";
  if (
    typeof detail === "string" &&
    /^item\/(started|completed)$/.test(entry.method) &&
    detail.trimStart().startsWith("{")
  ) {
    const raw = detail;
    try {
      detail = JSON.parse(raw);
    } catch {
      // The previous projection kept only the first 4,000 characters. The
      // discriminator may be beyond the cut, including after a long path.
      const marker = /"type"\s*:\s*"[\w-]+"/.exec(raw);
      if (marker) {
        try {
          detail = JSON.parse(
            raw.slice(0, marker.index + marker[0].length) + "}}",
          );
        } catch {
          detail = null;
        }
      }
      if (
        !nativeItemType(detail) &&
        entry.truncation?.some((c) => c.field === "raw")
      ) {
        const { truncation, ...envelope } = entry;
        return { ...envelope, detail: {} };
      }
    }
  }
  const type = nativeItemType(detail);
  if (type === "imageView") kind = "view";
  if (type === "imageGeneration") kind = "generation";
  if (!kind) return entry;
  const { truncation, ...envelope } = entry;
  return { ...envelope, kind: "image", detail: { kind } };
}
export function projectRunLog(input: RunLogItem, patchBudget = 128000) {
  input = publicRunRowItem(maskLegacyRunImage(input));
  const limits = new RunDisplayLimits(input.truncation);
  let patchChars = 0,
    entry = input;
  switch (input.kind) {
    case "message":
    case "reasoning":
    case "notice":
      entry = {
        ...input,
        detail: {
          text: limits.text(
            input.detail.text,
            input.kind === "notice" ? 4000 : 16000,
            "text",
            input.kind === "notice" ? "head" : "both",
          ),
        },
      };
      break;
    case "command": {
      const d = { ...input.detail };
      d.command = limits.text(d.command, 4000, "command");
      if (d.cwd) d.cwd = limits.text(d.cwd, 4000, "cwd");
      if (d.output) {
        const output = d.output,
          lines = output.split(/\r?\n/),
          trailing = output.endsWith("\n");
        if (trailing) lines.pop();
        let offset = 0;
        for (let i = 0; i < lines.length - 200; i++)
          offset = output.indexOf("\n", offset) + 1;
        const tail = output.slice(offset);
        limits.record(
          "output",
          "lines",
          lines.length,
          Math.min(200, lines.length),
        );
        limits.record(
          "output",
          "characters",
          displayLength(output),
          displayLength(tail),
        );
        d.output = limits.text(tail, 16000, "output", "tail");
      }
      entry = { ...input, detail: d };
      break;
    }
    case "file_change": {
      const files = input.detail.files.map((f, i) => {
        if (f.patch === undefined) return f;
        const patch = limits.text(
          f.patch,
          Math.max(0, Math.min(16000, patchBudget - patchChars)),
          `files.${i}.patch`,
        );
        patchChars += displayLength(patch);
        return { ...f, patch };
      });
      entry = { ...input, detail: { files } };
      break;
    }
    case "tool_call": {
      const d = { ...input.detail };
      if (d.argumentsSummary)
        d.argumentsSummary = limits.text(
          d.argumentsSummary,
          8000,
          "argumentsSummary",
        );
      if (d.resultSummary)
        d.resultSummary = limits.text(d.resultSummary, 8000, "resultSummary");
      if (d.progress) d.progress = limits.progress(d.progress);
      entry = { ...input, detail: d };
      break;
    }
    case "subagent": {
      const d = { ...input.detail };
      if (d.prompt) d.prompt = limits.text(d.prompt, 8000, "prompt");
      if (d.result) d.result = limits.text(d.result, 8000, "result");
      if (d.progress) d.progress = limits.progress(d.progress);
      entry = { ...input, detail: d };
      break;
    }
    case "web_search": {
      const detail = { ...input.detail };
      let remaining = 50;
      for (const field of ["sources", "openedPages"] as const) {
        const pages = detail[field];
        if (!pages) continue;
        const kept = pages.slice(0, remaining);
        limits.record(field, "entries", pages.length, kept.length);
        detail[field] = kept.map((page, index) => {
          const path = `${field}.${index}`;
          return {
            url: limits.text(page.url, 2000, `${path}.url`),
            ...(page.title !== undefined && {
              title: limits.text(page.title, 2000, `${path}.title`),
            }),
          };
        });
        remaining -= kept.length;
      }
      entry = { ...input, detail };
      break;
    }
    case "request": {
      const r = input.request;
      entry = {
        ...input,
        request: {
          ...r,
          params: limits.fields(r.params, "params"),
          permissions: limits.fields(r.permissions, "permissions"),
          reason:
            r.reason === null ? null : limits.text(r.reason, 4000, "reason"),
          choices: r.choices.map((c, i) => ({
            ...c,
            label: limits.text(c.label, 4000, `choices.${i}.label`),
            ...(c.description !== undefined
              ? {
                  description: limits.text(
                    c.description,
                    4000,
                    `choices.${i}.description`,
                  ),
                }
              : {}),
            ...(c.value !== undefined
              ? { value: limits.fields(c.value, `choices.${i}.value`) }
              : {}),
          })),
        },
      };
      break;
    }
    case "unknown": {
      // The todo list keeps up to 100 steps of 1,000 characters each (04 3-16).
      const todo =
        input.method === "turn/plan/updated"
          ? todoPlan.safeParse(input.detail).data
          : undefined;
      if (todo) {
        limits.record("plan", "entries", todo.plan.length, 100);
        entry = {
          ...input,
          detail: {
            ...(todo.explanation && {
              explanation: limits.text(todo.explanation, 4000, "explanation"),
            }),
            plan: todo.plan.slice(0, 100).map((s, i) => ({
              step: limits.text(s.step, 1000, `plan.${i}.step`),
              status: limits.text(s.status, 1000, `plan.${i}.status`),
            })),
          },
        };
        break;
      }
      const raw =
        typeof input.detail === "string"
          ? input.detail
          : JSON.stringify(input.detail);
      if (raw.length > 4000 && displayLength(raw) > 4000)
        entry = { ...input, detail: limits.text(raw, 4000, "raw") };
      break;
    }
  }
  return {
    entry: limits.cuts.length ? { ...entry, truncation: limits.cuts } : entry,
    patchChars,
  };
}
