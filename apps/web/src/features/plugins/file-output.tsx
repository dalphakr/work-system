import { FileOutputDialog } from "@work-system/ui/patterns/plugin/file-output";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { CommandError } from "../../api.ts";
import { localCommand } from "../local/client.ts";
import type { PluginView } from "./gateway.ts";

const maxBytes = 100 * 1024 * 1024;
export function validateOutputName(name: string) {
  const leaf = name.split("/").pop()?.trim();
  if (
    !leaf ||
    leaf === "." ||
    leaf === ".." ||
    /[\\/\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(leaf) ||
    new TextEncoder().encode(leaf).length > 255
  )
    throw new CommandError("invalid_input", "Enter a valid file name.", 400);
  return leaf;
}
async function base64(file: File) {
  if (file.size > maxBytes)
    throw new CommandError(
      "too_large",
      "Project exports cannot exceed 100 MB. Download this file instead.",
      413,
    );
  const bytes = new Uint8Array(await file.arrayBuffer());
  const toBase64 = Reflect.get(bytes, "toBase64");
  if (typeof toBase64 === "function")
    return String(Reflect.apply(toBase64, bytes, []));
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += 24576)
    parts.push(
      btoa(String.fromCharCode(...bytes.subarray(start, start + 24576))),
    );
  return parts.join("");
}

type Request = {
  view: PluginView;
  file: File;
  project: boolean;
  signal: AbortSignal;
  check: () => void;
  verify: () => Promise<void>;
  download?: (blob: Blob, name: string) => void;
};
export async function presentOutput(request: Request) {
  const { view, file, signal, project, download } = request;
  const source = view.hostContext.file;
  if (
    !source ||
    !("projectId" in source) ||
    source.ref ||
    (!project && !download)
  )
    throw new CommandError(
      "forbidden",
      "Open a project file to export a copy.",
      403,
    );
  const name = validateOutputName(file.name);
  const folder = source.path.slice(0, source.path.lastIndexOf("/") + 1);
  const path = project ? folder + name : name;
  request.check();
  signal.throwIfAborted();
  const body = document.createElement("div");
  document.body.append(body);
  const root = createRoot(body);
  const lifetime = new AbortController();
  try {
    return await new Promise<{ accepted: boolean }>((resolve) => {
      const finish = (accepted: boolean) => resolve({ accepted });
      signal.addEventListener("abort", () => finish(false), {
        once: true,
        signal: lifetime.signal,
      });
      const base = {
        projectId: source.projectId,
        expectedMemberId: view.hostContext.member.id,
        expectedWorkspaceId: view.hostContext.workspace.id,
      };
      root.render(
        <FileOutputDialog
          source={source.path}
          destination={path}
          project={project}
          onClose={() => finish(false)}
          onDownload={
            download
              ? (value) => {
                  request.check();
                  signal.throwIfAborted();
                  download(file, validateOutputName(value));
                  finish(true);
                }
              : undefined
          }
          onSave={async (value) => {
            if (!project)
              throw new Error("Open a project on this device first.");
            const dest = value.trim();
            validateOutputName(dest);
            if (dest === source.path)
              throw new Error("Choose a different name to keep the original.");
            const blob = await base64(file);
            signal.throwIfAborted();
            await request.verify();
            request.check();
            signal.throwIfAborted();
            const saved = await localCommand(
              "local.files.export",
              { ...base, sourcePath: source.path, path: dest, blob },
              signal,
            );
            z.object({ path: z.string() }).parse(saved);
            finish(true);
          }}
        />,
      );
    });
  } finally {
    lifetime.abort();
    root.unmount();
    body.remove();
  }
}
