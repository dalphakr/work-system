import { Buffer } from "buffer/index.js";
import type { HttpClient } from "isomorphic-git";
import { LocalCommandError } from "../../features/local/client.ts";
import { tabletRequestSignal } from "../session-requests.ts";

// isomorphic-git's browser entry point uses the Buffer API. Keep this polyfill
// confined to the lazy iPad module, never a window belonging to a guest.
if (!("Buffer" in globalThis))
  Object.defineProperty(globalThis, "Buffer", { value: Buffer });

export interface TabletIdentity {
  workspaceId: string;
  memberId: string;
  projectId: string;
  repository: string;
  origin: string;
  /** Original registration, preserved by native code only on a verified move. */
  storageOrigin?: string;
  defaultBranch: string;
}
export interface RepositoryAccess {
  identity: TabletIdentity;
  lease: string;
  folderPath?: string | null;
  writable: boolean;
  author: { name: string; email: string };
}
type NativeReply<T> =
  | { value: T }
  | { error: { code: string; message: string } };
type NativeStat = {
  size: number;
  ctimeMs: number;
  mtimeMs: number;
  mode: number;
  uid: number;
  gid: number;
  ino: number;
  type: "file" | "directory";
};

export async function tabletRequest<T>(
  route: string,
  request: object,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/__ipad/" + route, {
    method: "POST",
    body: JSON.stringify(request),
    headers: { "Content-Type": "application/json" },
    redirect: "error",
    credentials: "same-origin",
    signal: tabletRequestSignal(signal),
  });
  const data = (await response.json()) as NativeReply<T>;
  if ("error" in data)
    throw new LocalCommandError(data.error.code, data.error.message);
  if (!response.ok || !("value" in data))
    throw new LocalCommandError(
      "unavailable",
      "The iPad couldn't access this project.",
    );
  return data.value;
}

function invalid(code: string): never {
  throw Object.assign(new Error("Can't access that file in this project."), {
    code,
  });
}
type Encoding =
  | string
  | { encoding?: string | null; mode?: number; flag?: string };
const format = (o?: Encoding) => (typeof o === "string" ? o : o?.encoding);
function name(path: string) {
  if (
    typeof path !== "string" ||
    path[0] !== "/" ||
    path.includes("\\") ||
    /[\0]/.test(path)
  )
    return invalid("EINVAL");
  const parts = path.split("/").slice(1);
  while (parts.at(-1) === "" || parts.at(-1) === ".") parts.pop();
  if (parts.some((x) => x === "" || x === ".." || x === "."))
    return invalid("EINVAL");
  return "/" + parts.join("/");
}

export function tabletDisk(lease: string, signal?: AbortSignal) {
  function call<T>(op: string, path: string, args: object = {}) {
    return tabletRequest<T>(
      "disk",
      { lease, op, path: name(path), ...args },
      signal,
    );
  }
  async function inspect(op: string, path: string) {
    const s = await call<NativeStat>(op, path);
    return {
      ...s,
      ctime: new Date(s.ctimeMs),
      mtime: new Date(s.mtimeMs),
      dev: 0,
      nlink: 1,
      isFile: () => s.type === "file",
      isDirectory: () => s.type === "directory",
      isSymbolicLink: () => false,
    };
  }
  async function readFile(path: string): Promise<Uint8Array>;
  async function readFile(
    path: string,
    options: Encoding,
  ): Promise<string | Uint8Array>;
  async function readFile(
    path: string,
    options?: Encoding,
  ): Promise<Uint8Array | string> {
    const bytes = Buffer.from(await call<string>("readFile", path), "base64");
    const encoding = format(options);
    if (!encoding) return bytes;
    if (encoding !== "utf8" && encoding !== "utf-8") return invalid("EINVAL");
    return bytes.toString("utf8");
  }
  return {
    promises: {
      readFile,
      async writeFile(
        path: string,
        bytes: string | Uint8Array,
        options?: Encoding,
      ) {
        const data =
          typeof bytes === "string"
            ? Buffer.from(bytes, "utf8")
            : Buffer.from(bytes);
        await call("writeFile", path, {
          data: data.toString("base64"),
          ...(typeof options === "object" && {
            mode: options.mode,
            exclusive: options.flag === "wx",
          }),
        });
      },
      async readRange(path: string, offset: number, length: number) {
        return Buffer.from(
          await call<string>("readRange", path, { offset, length }),
          "base64",
        );
      },
      stat: (path: string) => inspect("stat", path),
      lstat: (path: string) => inspect("lstat", path),
      readdir: (path: string) => call<string[]>("readdir", path),
      mkdir: (path: string) => call<null>("mkdir", path),
      rmdir: (path: string) => call<null>("rmdir", path),
      unlink: (path: string) => call<null>("unlink", path),
      chmod: (path: string, mode: number) =>
        call<null>("chmod", path, { mode }),
      rename: (path: string, to: string, exclusive = false) =>
        call<null>("rename", path, { to: name(to), exclusive }),
      async readlink(): Promise<never> {
        return invalid("EINVAL");
      },
      async symlink(): Promise<never> {
        return invalid("ENOTSUP");
      },
    },
  };
}

export function remoteUrl(id: TabletIdentity) {
  return "https://github.com/" + id.repository + ".git";
}
async function* chunks(response: Response) {
  if (!response.body) return;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Native code resolves the repository from the current lease and supplies
// GitHub credentials. Neither URLs nor authentication headers can be forwarded.
export function tabletGitHttp(
  access: RepositoryAccess,
  signal?: AbortSignal,
): HttpClient {
  const repo = remoteUrl(access.identity);
  return {
    async request({ url, method = "GET", body, signal: gitSignal }) {
      const service = ["git-upload-pack", "git-receive-pack"].find(
        (key) =>
          (method === "GET" && url === repo + "/info/refs?service=" + key) ||
          (method === "POST" && url === repo + "/" + key),
      );
      if (!service || (!access.writable && service === "git-receive-pack"))
        throw new LocalCommandError("forbidden", "Git access denied.");
      const parts: Uint8Array[] = [];
      if (body) for await (const part of body) parts.push(part);
      const response = await fetch("/__ipad/git", {
        method: "POST",
        signal: tabletRequestSignal(signal ?? gitSignal),
        credentials: "same-origin",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lease: access.lease,
          service,
          method,
          ...(parts.length && {
            data: Buffer.concat(parts).toString("base64"),
          }),
        }),
      });
      if (
        !response.ok &&
        response.headers.get("content-type")?.startsWith("application/json")
      ) {
        const failure = (await response.json()) as {
          error?: { code: string; message: string };
        };
        if (failure.error)
          throw new LocalCommandError(
            failure.error.code,
            failure.error.message,
          );
      }
      return {
        url,
        method,
        statusCode: response.status,
        statusMessage: response.statusText,
        headers: Object.fromEntries(response.headers.entries()),
        body: chunks(response),
      };
    },
  };
}
