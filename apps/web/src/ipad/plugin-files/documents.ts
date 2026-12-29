import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { mime } from "@work-system/protocol/plugin-file-mime";
import {
  pluginBridge,
  pluginCommands,
  pluginFileRevision,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { callCommand } from "../../api.ts";
import { LocalCommandError } from "../../features/local/client.ts";
import { createUuid } from "../../uuid.ts";
import { repositoryChanged } from "../events.ts";
import { base64, errorCode, invalid, missing, text } from "../files/access.ts";
import { type Checkout, preview, read } from "../files/checkout.ts";
import { save } from "../files/edits.ts";
import { assetCommit, fromBase64 } from "./assets.ts";
import {
  active,
  conflict,
  draftKey,
  type FileBinding,
  forbidden,
  inCheckout,
  retireReferences,
  serverViewId,
  type View,
  verify,
} from "./scope.ts";

const revision = pluginFileRevision.shape.revision;
const draftVersion = z.strictObject({ ifMatch: z.string().min(1), revision });
const draftData = draftVersion.extend({ text: z.string() });
const draftRead = z.strictObject({ includeResource: z.boolean().optional() });
const edit = pluginFileRevision
  .extend({ digest: z.hash("sha256").optional() })
  .strict();

const folder = "/plugin-drafts";
function draftPath(file: FileBinding) {
  return `${folder}/${draftKey(file)}.json`;
}
async function getDraft(c: Checkout, file: FileBinding) {
  try {
    const raw = await c.repo.fs.promises.readFile(draftPath(file));
    return draftData.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)),
    );
  } catch (e) {
    if (errorCode(e) === "ENOENT") return null;
    throw e;
  }
}

export async function draft(
  view: View,
  file: FileBinding,
  name: string,
  input: unknown,
  signal?: AbortSignal,
) {
  const keep = name === "local.plugin.keepDraft";
  const next = keep ? draftData.parse(input) : undefined;
  const expected = next ?? draftVersion.parse(input);
  return inCheckout(
    view,
    file,
    true,
    signal,
    async (c) => {
      await verify(view, file, "write", signal, undefined, c);
      const prior = await getDraft(c, file);
      const fs = c.repo.fs.promises;
      await verify(view, file, "write", signal, undefined, c);
      if (next) {
        if (
          view.etag !== next.ifMatch ||
          next.revision < view.revision ||
          (prior &&
            (prior.revision > next.revision ||
              (prior.revision === next.revision &&
                (prior.text !== next.text || prior.ifMatch !== next.ifMatch))))
        )
          throw conflict();
        try {
          await fs.mkdir(folder);
        } catch (e) {
          if (errorCode(e) !== "EEXIST") throw e;
        }
        active(view, signal);
        // RepositoryDisk writes atomically. Never save to the newly selected
        // branch when the old editor switches to keep-original mode.
        await fs.writeFile(draftPath(file), text.encode(JSON.stringify(next)));
        return { kept: true, revision: next.revision };
      }
      if (prior) {
        if (
          prior.ifMatch !== expected.ifMatch ||
          prior.revision !== expected.revision
        )
          throw conflict();
        await fs.unlink(draftPath(file));
      }
      return { discarded: true };
    },
    keep,
  );
}

export function resource(
  view: View,
  file: FileBinding,
  recovery: boolean,
  input: unknown,
  signal?: AbortSignal,
) {
  const include = recovery ? draftRead.parse(input).includeResource : true;
  return inCheckout(view, file, recovery, signal, async (c) => {
    const check = async () => {
      const grant = await verify(view, file, "read", signal, undefined, c);
      if (
        recovery &&
        (!grant.writable ||
          grant.writeRoot?.kind !== "file" ||
          grant.writeRoot.uri !== file.uri)
      )
        throw forbidden();
    };
    await check();
    const draft = recovery ? await getDraft(c, file) : undefined;
    if (!include) {
      await check();
      return { draft };
    }
    const item = await read(c, file.path, file.ref).catch((e) => {
      if (draft && errorCode(e) === "not_found") return null;
      throw e;
    });
    await check();
    if (!item && draft) {
      view.observed = null;
      view.etag = draft.ifMatch;
      await retireReferences(view);
      return { contents: [], draft, deleted: true };
    }
    if (!item) throw missing();
    if (file === view.file) {
      if (view.etag !== item.etag) view.edit = undefined;
      view.etag = item.etag;
      await retireReferences(view, item.etag);
      view.observed = item.etag;
      view.stamp = undefined;
    }
    // PDF offsets are byte offsets, even when an entire file decodes as
    // UTF-8. Preserve the binary resource contract for every PDF reader.
    const mimeType = mime(file.path);
    const body =
      mimeType === "application/pdf"
        ? { blob: base64(item.bytes) }
        : content(item.bytes);
    const version = file === view.file ? view.revision : 0;
    return {
      sourceVerified: true,
      ...(recovery && { draft }),
      contents: [
        {
          uri: file.uri,
          mimeType,
          ...body,
          _meta: { etag: item.etag, revision: version, editVersion: version },
        },
      ],
    };
  });
}

function content(bytes: Uint8Array) {
  if (!bytes.includes(0)) {
    try {
      return {
        text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes,
        ),
      };
    } catch {}
  }
  return { blob: base64(bytes) };
}

export async function status(
  view: View,
  file: FileBinding,
  signal?: AbortSignal,
) {
  try {
    return await inCheckout(view, file, false, signal, async (c) => {
      const grant = await verify(view, file, "read", signal, undefined, c);
      if (view.observed === undefined)
        throw new LocalCommandError(
          "source_uninitialized",
          "Read the file first.",
        );
      const writable = grant.writable && file.writable && c.repo.writable;
      const info = await preview(c, file.path, file.ref, undefined, true).catch(
        (e) => {
          if (errorCode(e) === "not_found") return null;
          throw e;
        },
      );
      if (!info) {
        view.observed = null;
        await retireReferences(view);
        view.stamp = undefined;
        return { sameSource: true, state: "deleted", writable };
      }
      if (!view.observed || info.snapshot.stamp !== view.stamp) {
        const item = await read(c, file.path, file.ref);
        view.observed = item.etag;
        await retireReferences(view, item.etag);
        view.stamp = info.snapshot.stamp;
      }
      return {
        sameSource: true,
        state: "present",
        etag: view.observed,
        writable,
      };
    });
  } catch (e) {
    if (
      [
        "source_changed",
        "wrong_repository",
        "not_connected",
        "repository_mismatch",
      ].includes(String(errorCode(e)))
    ) {
      await retireReferences(view);
      return { sameSource: false, state: "sourceChanged" };
    }
    throw e;
  }
}

export function note(
  view: View,
  file: FileBinding,
  input: unknown,
  signal?: AbortSignal,
) {
  const args = edit.parse(input);
  return inCheckout(view, file, true, signal, async (c) => {
    const grant = await verify(view, file, "read", signal, undefined, c);
    if (!grant.writable) throw forbidden();
    if (
      view.etag !== args.etag ||
      args.revision < view.revision ||
      (view.edit &&
        (view.edit.revision > args.revision ||
          (view.edit.revision === args.revision &&
            args.digest !== view.edit.digest)))
    )
      throw conflict();
    if (args.digest) {
      if (args.revision === view.revision) throw conflict();
      view.edit = { revision: args.revision, digest: args.digest };
    } else {
      view.edit = undefined;
      view.revision = args.revision;
    }
    return { revision: args.revision };
  });
}

const write = pluginBridge["openai/resources/write"].strict();
const sqlite = text.encode("SQLite format 3\0");
const database = (bytes: Uint8Array) =>
  sqlite.every((byte, i) => bytes[i] === byte);
export function writeDocument(
  view: View,
  file: FileBinding,
  input: unknown,
  signal?: AbortSignal,
) {
  const args = write.parse(input);
  if (args.uri !== file.uri || args.ifMatch === undefined) throw invalid();
  const ifMatch = args.ifMatch;
  const bytes =
    args.text === undefined ? fromBase64(args.blob) : text.encode(args.text);
  const contentHash = bytesToHex(sha256(bytes));
  return inCheckout(view, file, true, signal, async (c) => {
    const revision = args.revision ?? view.revision + 1;
    const assets =
      args.assetOperationIds && assetCommit(view, file, args, contentHash);
    if (assets?.receipt) {
      await verify(view, file, "write", signal, { asset: assets.proof }, c);
      return assets.receipt;
    }
    if (
      !view.etag ||
      (ifMatch !== view.etag && ifMatch !== view.observed) ||
      revision <= view.revision ||
      (view.edit?.revision === revision && view.edit.digest !== contentHash)
    )
      throw conflict();
    const pending = { revision, ifMatch, contentHash };
    const received = { writeId: createUuid(), sourceKey: file.source, pending };
    let receivedBy: string | undefined;
    const check = async () => {
      await verify(
        view,
        file,
        "write",
        signal,
        assets ? { asset: assets.proof } : { save: received },
        c,
      );
      if (!assets && (!view.editor || view.editor.online))
        receivedBy = serverViewId(view);
    };
    try {
      await check();
      const prior =
        ifMatch === null
          ? null
          : await read(c, file.path).catch((e) => {
              if (errorCode(e) === "not_found") throw conflict();
              throw e;
            });
      if ((prior?.etag ?? null) !== ifMatch) throw conflict();
      if (database(bytes) || (prior && database(prior.bytes)))
        throw forbidden();
      const additions = assets?.files(prior?.bytes) ?? [];
      await check();
      const [result] = await save(c, [
        { path: file.path, bytes, ifMatch },
        ...additions,
      ]);
      if (!result || result.path !== file.path) throw conflict();
      const ack = { etag: result.etag, revision };
      view.etag = view.observed = ack.etag;
      view.revision = revision;
      view.stamp = undefined;
      if (view.edit && view.edit.revision <= revision) view.edit = undefined;
      assets?.record(ack);
      repositoryChanged(file.identity.projectId);
      await retireReferences(view, ack.etag);
      return ack;
    } finally {
      // A lost retirement response must never cause a second disk mutation.
      if (receivedBy && !view.editor?.blocked)
        await callCommand(pluginCommands.finishWrite, {
          viewId: receivedBy,
          writeId: received.writeId,
        }).catch(() => {});
    }
  });
}
