// 04 3-6: consecutive read, search and list commands fold into one row.
// Codex classifies a command by parsing its text the same way (read, search,
// listFiles), so the work log reads the stored command text. A command that
// does anything else, or that this parser can't read, keeps its own row.
export type CommandAction = "read" | "search" | "list";

const shellWrapper =
  /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(?:'([^']*)'|"((?:[^"\\]|\\.)*)")\s*$/s;
// Filters that only shape the output of the command before them.
const filters = new Set(["head", "tail", "wc", "sort", "uniq", "nl", "cut"]);
const readers = new Set([
  "cat",
  "head",
  "tail",
  "nl",
  "less",
  "more",
  "bat",
  "wc",
]);
const listers = new Set(["ls", "tree", "fd", "eza", "exa"]);
const searchers = new Set(["rg", "grep", "egrep", "fgrep", "ag", "ack"]);

function words(segment: string) {
  return segment.trim().split(/\s+/).filter(Boolean);
}

function segmentAction(segment: string): CommandAction | undefined {
  const [name, ...args] = words(segment);
  if (!name) return undefined;
  if (searchers.has(name)) return args.includes("--files") ? "list" : "search";
  if (listers.has(name)) return "list";
  if (name === "find")
    return args.some((arg) => /^-(?:exec|execdir|ok|delete|fprint)/.test(arg))
      ? undefined
      : "list";
  if (readers.has(name)) return "read";
  if (name === "sed")
    return args[0] === "-n" && !args.some((arg) => arg.startsWith("-i"))
      ? "read"
      : undefined;
  if (name === "git") {
    if (args[0] === "grep") return "search";
    if (args[0] === "ls-files") return "list";
    if (args[0] === "show" || args[0] === "cat-file") return "read";
  }
  return undefined;
}

export function commandAction(command: string): CommandAction | undefined {
  const wrapped = shellWrapper.exec(command.trim());
  let inner = wrapped ? (wrapped[1] ?? wrapped[2] ?? "") : command;
  // Codex runs in the working folder and often starts with a cd.
  inner = inner.replace(/^\s*cd\s+\S+\s*&&/, "");
  if (/[;&<>`]|\$\(/.test(inner)) return undefined;
  const [first, ...rest] = inner.split("|");
  if (first === undefined) return undefined;
  const filtersOnly = rest.every((segment) => {
    const [name, flag] = words(segment);
    return filters.has(name ?? "") || (name === "sed" && flag === "-n");
  });
  if (!filtersOnly) return undefined;
  return segmentAction(first);
}
