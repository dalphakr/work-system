import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  linkSync,
  lstatSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import {
  companionRequest,
  companionWrite,
} from "@work-system/protocol/plugin-companions";
import { z } from "zod";
import { fileStamp } from "../file-access.ts";
import { fileSystemFailure } from "../file-operations.ts";
import { LocalError } from "../http.ts";
import { checkSession } from "../lifetime.ts";
import { directory } from "../native-files.ts";
import { hash, safePath } from "../projects.ts";
import { checkCompanionTree, companionPaths } from "./companion-paths.ts";
import {
  forbidden,
  type PluginFileScope,
  resourceRequest,
} from "./file-scope.ts";
import {
  conflict,
  contentEtag,
  type Observation,
  observeFile,
  snapshot,
  workingCopyLock,
} from "./file-transaction.ts";

const identity = {
  viewId: resourceRequest.shape.viewId,
  expectedMemberId: z.string().min(1),
  expectedWorkspaceId: z.string().min(1),
};
const inspect = companionRequest.extend(identity);
const update = companionWrite.extend(identity);
type State = {
  source: string;
  readEtags: ReadonlyMap<string, string>;
  observed: ReadonlyMap<string, { file: Observation }>;
};
type Request = z.output<typeof inspect>;

function requireMetadata(bytes: Buffer) {
  if (bytes.length > 1024 ** 2 || !isUtf8(bytes) || bytes.includes(0))
    throw new LocalError("invalid_input", "Expected a UTF-8 sidecar.");
  const text = bytes.toString("utf8");
  if (
    !/^\s*(?:<\?(?:xml|xpacket)\s[^?]*\?>\s*)*<(?:x:xmpmeta|rdf:RDF)\b/u.test(
      text,
    ) ||
    !/<rdf:RDF(?:\s|>)/u.test(text) ||
    !/<\/rdf:RDF\s*>/u.test(text) ||
    !/<\/(?:x:xmpmeta|rdf:RDF)\s*>\s*(?:<\?xpacket\s[^?]*\?>\s*)?$/u.test(
      text,
    ) ||
    /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<script\b/iu.test(text)
  )
    throw new LocalError("invalid_input", "Expected XMP metadata.");
}

async function authorize(
  scope: PluginFileScope,
  request: Request,
  write: boolean,
) {
  const grant = await scope.authorize(
    request,
    write ? "write" : "read",
    "companions",
  );
  const policy = grant.companions;
  if (
    !policy ||
    grant.memberId !== request.expectedMemberId ||
    grant.workspaceId !== request.expectedWorkspaceId ||
    grant.ref !== null ||
    grant.referenceChecks?.length ||
    grant.resourceUri !== request.uri ||
    (grant.writable &&
      (grant.writeRoot?.uri !== request.uri || grant.writeRoot.kind !== "file"))
  )
    throw forbidden();
  const prefix = /^ws-file:\/\/[A-Za-z0-9_-]+\//.exec(request.uri)?.[0];
  const uri = (path: string) =>
    prefix + path.split("/").map(encodeURIComponent).join("/");
  if (!prefix || uri(grant.filePath) !== request.uri) throw forbidden();
  const checkout = await scope.workingCopy(
    grant.projectId,
    grant.workspaceId,
    policy.repository,
  );
  scope.check(request.viewId);
  return { ...checkout, grant, policy, uri };
}

// Stage outside the target folder in the connected root. Only the inode we
// created may be published or cleaned up. The last checks and publication
// run in one turn while the working-copy writer lock is held.
async function publish(
  root: string,
  path: string,
  bytes: Buffer,
  mode: number | undefined,
  recheck: () => Promise<void>,
) {
  const target = safePath(root, path),
    id = directory(root);
  const temp = join(root, `.ws-edit-${randomUUID()}`);
  const fd = await open(temp, "wx", 0o600);
  try {
    const created = await fd.stat({ bigint: true });
    const own = () => {
      if (directory(root) !== id) throw conflict();
      const info = lstatSync(temp, { bigint: true, throwIfNoEntry: false });
      return info?.ino === created.ino && info.dev === created.dev
        ? info
        : undefined;
    };
    try {
      await fd.writeFile(bytes);
      if (mode !== undefined) await fd.chmod(mode);
      const stamp = fileStamp(await fd.stat({ bigint: true }));
      await recheck();
      const staged = own();
      if (staged?.nlink !== 1n || fileStamp(staged) !== stamp) throw conflict();
      if (mode === undefined) linkSync(temp, target);
      else {
        accessSync(target, constants.R_OK | constants.W_OK);
        renameSync(temp, target);
      }
    } finally {
      if (own()) unlinkSync(temp);
    }
  } finally {
    await fd.close();
  }
}

export async function companions(
  scope: PluginFileScope,
  input: unknown,
  write: boolean,
  state: State | undefined,
) {
  const change = write ? update.parse(input) : undefined;
  const request = change ?? inspect.parse(input);
  if (!state?.readEtags.has(request.uri)) throw forbidden();
  const initial = await authorize(scope, request, write);
  const { root, source, uri, policy, grant } = initial;
  if (state.source !== source) throw conflict();
  const lock = write
    ? await workingCopyLock(scope.projects.dir, root)
    : undefined;
  try {
    const scan = () => companionPaths(root, grant.filePath, policy.sidecarFor);
    const set = scan();
    const { primary, sidecar, destination } = set;
    const target = (path: string) => ({
      ...initial,
      path: safePath(root, path),
      grant: { ...grant, filePath: path, resourceUri: uri(path) },
    });
    const describe = async (path: string) => {
      const address = uri(path);
      const observation = await observeFile(
        target(path),
        state.observed.get(address)?.file ?? { stamp: "", etag: "" },
        scope.signal,
      );
      if (!observation) throw conflict();
      if (write && state.readEtags.get(address) !== observation.etag)
        throw conflict();
      return { uri: address, etag: observation.etag };
    };
    const token = hash(
      JSON.stringify([
        request.viewId,
        request.uri,
        source,
        policy,
        grant.writable,
        set,
      ]),
    );
    if (change && change.token !== token) throw conflict();
    await checkCompanionTree(root, set);
    const image = primary ? await describe(primary.path) : null;
    const data = sidecar
      ? await describe(destination)
      : { uri: uri(destination), etag: null };
    const recheck = async () => {
      const current = await authorize(scope, request, write);
      if (
        current.source !== source ||
        current.grant.writable !== grant.writable ||
        JSON.stringify(current.policy) !== JSON.stringify(policy)
      )
        throw conflict();
      await checkCompanionTree(root, set);
      if (JSON.stringify(scan()) !== JSON.stringify(set)) throw conflict();
      scope.check(request.viewId);
      checkSession();
    };
    if (!change) {
      await recheck();
      return {
        primary: image,
        sidecar: data,
        guarded: !!set.guard,
        token,
        writable: !!image && grant.writable,
      };
    }
    if (!image || data.etag !== change.ifMatch) throw conflict();
    const bytes = Buffer.from(change.blob, "base64");
    if (bytes.toString("base64") !== change.blob)
      throw new LocalError(
        "invalid_input",
        "Expected standard base64 file data.",
      );
    requireMetadata(bytes);
    if (sidecar) {
      const original = await snapshot(target(destination), 1024 ** 2);
      if (original?.etag !== change.ifMatch || original.stamp !== sidecar.stamp)
        throw conflict();
      requireMetadata(original.bytes);
    }
    await publish(root, destination, bytes, sidecar?.mode, recheck);
    return {
      uri: data.uri,
      etag: contentEtag(target(destination), hash(bytes)),
    };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST")
      throw conflict();
    throw fileSystemFailure(error);
  } finally {
    lock?.close();
  }
}
