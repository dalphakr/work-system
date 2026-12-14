import { lstat, readdir, realpath } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pluginBridge } from "@work-system/protocol/plugins";
import { z } from "zod";
import { imageInput, inspectAssetImage } from "../document-image.ts";
import { LocalError } from "../http.ts";
import { hash } from "../projects.ts";
import { assetDatabase, atomic, installAssetWrite } from "./asset-journal.ts";
import {
  forbidden,
  type PluginFileScope,
  resourceRequest,
} from "./file-scope.ts";
import {
  absent,
  conflict,
  contentEtag,
  snapshot,
  workingCopyLock,
} from "./file-transaction.ts";

const prepare = resourceRequest
  .extend({
    operationId: z.uuid(),
    revision: z.int().min(0).max(2147483646),
    ifMatch: z.string().min(1).max(512),
    kind: z.enum(["paste", "drop"]),
    images: z.array(imageInput.extend({ data: z.string().min(1) })).min(1),
  })
  .strip()
  .refine((v) =>
    v.kind === "paste"
      ? v.images.length === 1 && !v.images[0]?.originalName
      : v.images.every((i) => i.originalName),
  );
const cancel = resourceRequest.extend({ operationId: z.uuid() }).strip();
const write = pluginBridge["openai/resources/write"];
type Write = z.output<typeof write>;
const stored = z.object({
  frame: z.string(),
  uri: z.string(),
  source: z.string().nullable(),
  base: z.string().nullable(),
  revision: z.number().nullable(),
  paths: z.string().nullable(),
  content: z.string().nullable(),
  state: z.enum(["canceled", "prepared", "committing", "done"]),
  receipt: z.string().nullable(),
  etag: z.string().nullable(),
});
function operation(db: DatabaseSync, id: string) {
  const row = db.prepare("SELECT * FROM operations WHERE id=?").get(id);
  return row ? stored.parse(row) : null;
}
function paths(raw: string | null) {
  return z.array(z.string()).parse(JSON.parse(raw ?? "null"));
}
function discard(db: DatabaseSync, id: string) {
  db.prepare(
    "UPDATE operations SET state='canceled' WHERE id=? AND state='prepared'",
  ).run(id);
  db.prepare(
    "DELETE FROM images WHERE op=? AND EXISTS(SELECT 1 FROM operations WHERE id=? AND state='canceled')",
  ).run(id, id);
}
const canonicalName = (s: string) => s.normalize("NFC").toLowerCase();
async function reserveNames(db: DatabaseSync, folder: string, names: string[]) {
  const used = new Set<string>();
  const info = await lstat(folder).catch((e) => {
    if (absent(e)) return null;
    throw e;
  });
  if (info) {
    if (!info.isDirectory() || (await realpath(folder)) !== folder)
      throw conflict();
    for (const name of await readdir(folder)) used.add(canonicalName(name));
  }
  for (const { name } of db
    .prepare("SELECT name FROM images JOIN operations ON id=op WHERE folder=?")
    .all(folder))
    used.add(canonicalName(z.string().parse(name)));
  return names.map((name) => {
    const ext = extname(name),
      stem = name.slice(0, -ext.length);
    let candidate = name;
    for (let n = 1; used.has(canonicalName(candidate)); n++)
      candidate = `${stem} ${n}${ext}`;
    if (Buffer.byteLength(candidate) > 255)
      throw new LocalError("invalid_input", "Image name is too long.");
    used.add(canonicalName(candidate));
    return `assets/${candidate}`;
  });
}
// Regular File plugins may store literal paths, Wiki embeds or URI-escaped links.
function references(text: string, path: string) {
  const forms = new Set([
    path,
    path.split("/").map(encodeURIComponent).join("/"),
    encodeURI(path),
  ]);
  let count = 0;
  for (const form of forms) {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    count += Array.from(
      text.matchAll(
        new RegExp(
          `(?:^|[\\s(\\[<"\x27=:])${escaped}(?=$|[\\s)\\]>"\x27|#])`,
          "gu",
        ),
      ),
    ).length;
  }
  return count;
}

type Base = { source: string; etag?: string; revision: number };
export async function prepareAssets(
  scope: PluginFileScope,
  input: unknown,
  base: Base | undefined,
) {
  const args = prepare.parse(input),
    frame = hash(args.viewId);
  const digests = args.images.map((i) => {
    if (Buffer.byteLength(i.data, "base64") > 20 * 1024 ** 2)
      throw new LocalError("too_large", "This image is too large.", 413);
    const bytes = Buffer.from(i.data, "base64");
    if (bytes.toString("base64") !== i.data)
      throw new LocalError("invalid_input", "Invalid image data.");
    return [i.originalName ?? null, i.mimeType, hash(bytes)];
  });
  const contentHash = hash(JSON.stringify([args.kind, digests]));
  const db = assetDatabase(scope.projects);
  try {
    const old = operation(db, args.operationId);
    if (
      old &&
      (old.frame !== frame ||
        old.uri !== args.uri ||
        (old.content !== null && old.content !== contentHash))
    )
      throw forbidden();
    const source = old?.source ?? base?.source;
    if (
      !source ||
      (old &&
        (old.state === "canceled" ||
          old.base !== args.ifMatch ||
          old.revision !== args.revision))
    )
      throw conflict();
    const verify = () =>
      scope.verify(args, "write", "saveImage", {
        phase: "prepare",
        operationId: args.operationId,
        revision: args.revision,
        ifMatch: args.ifMatch,
        sourceKey: source,
        contentHash,
      });
    const target = await verify();
    const check = async (current: typeof target) => {
      if (
        current.source !== source ||
        current.path !== target.path ||
        current.grant.resourceUri !== args.uri
      )
        throw conflict();
      if (old?.state === "done") return;
      scope.checkAssets(args, [args.operationId]);
      if (
        base?.etag !== args.ifMatch ||
        args.revision < base.revision ||
        (await snapshot(current))?.etag !== args.ifMatch
      )
        throw conflict();
    };
    await check(target);
    if (old) {
      if (old.state !== "done" && old.state !== "prepared") throw conflict();
      return {
        operationId: args.operationId,
        revision: args.revision,
        paths: paths(old.paths),
      };
    }
    const now = new Date();
    const rate = db
      .prepare(
        "SELECT count(*) AS count FROM operations WHERE frame=? AND content IS NOT NULL AND created>?",
      )
      .get(frame, now.getTime() - 60000);
    if (Number(rate?.count) >= 30)
      throw new LocalError(
        "rate_limited",
        "Too many images. Try again in a minute.",
        429,
      );
    const names: string[] = [];
    for (const image of args.images)
      names.push(
        await inspectAssetImage(
          image,
          now,
          join(scope.projects.dir, "asset-inspection"),
        ),
      );
    const lock = await workingCopyLock(scope.projects.dir, target.root);
    try {
      const folder = join(dirname(target.path), "assets");
      const reserved = await reserveNames(db, folder, names);
      await check(await verify());
      scope.checkAssets(args, [args.operationId]);
      atomic(db, () => {
        db.prepare(
          "INSERT INTO operations(id,frame,uri,source,folder,base,revision,content,paths,state,created) VALUES(?,?,?,?,?,?,?,?,?,'prepared',?)",
        ).run(
          args.operationId,
          frame,
          args.uri,
          source,
          folder,
          args.ifMatch,
          args.revision,
          contentHash,
          JSON.stringify(reserved),
          now.getTime(),
        );
        const add = db.prepare("INSERT INTO images VALUES(?,?,?,?)");
        for (const [i, img] of args.images.entries()) {
          add.run(
            args.operationId,
            i,
            z.string().parse(reserved[i]).slice(7),
            Buffer.from(img.data, "base64"),
          );
        }
      });
      return {
        operationId: args.operationId,
        revision: args.revision,
        paths: reserved,
      };
    } finally {
      lock.close();
    }
  } finally {
    db.close();
  }
}

export async function cancelAssets(scope: PluginFileScope, input: unknown) {
  const args = cancel.parse(input),
    frame = hash(args.viewId),
    db = assetDatabase(scope.projects);
  try {
    const old = operation(db, args.operationId);
    if (old && (old.frame !== frame || old.uri !== args.uri)) throw forbidden();
    // Release local bytes even if the server has already retired this view.
    if (old?.state === "done") return { ok: true };
    if (old) atomic(db, () => discard(db, args.operationId));
    await scope
      .authorize(args, "write", "saveImage", {
        phase: "cancel",
        operationId: args.operationId,
      })
      .catch((error) => {
        if (!old) throw error;
      });
    if (!old)
      db.prepare(
        "INSERT INTO operations(id,frame,uri,state,created) VALUES(?,?,?,'canceled',?)",
      ).run(args.operationId, frame, args.uri, Date.now());
    return { ok: true };
  } finally {
    db.close();
  }
}

export async function writeAssets(
  scope: PluginFileScope,
  viewId: string,
  args: Write,
  prior: number,
) {
  const { assetOperationIds: ids, ifMatch, revision, text, uri } = args;
  if (!ids?.length || !ifMatch || !revision || text === undefined)
    throw conflict();
  const frame = hash(viewId),
    bytes = Buffer.from(text),
    documentHash = hash(bytes);
  const receipt = hash(
    JSON.stringify([[...ids].sort(), ifMatch, revision, documentHash]),
  );
  const db = assetDatabase(scope.projects);
  try {
    const rows = ids.map((id) => {
      const row = operation(db, id);
      if (!row || row.frame !== frame || row.uri !== uri) throw forbidden();
      if (row.base !== ifMatch || row.revision !== revision - 1 || !row.source)
        throw conflict();
      return row;
    });
    const source = rows[0]?.source;
    if (!source || rows.some((r) => r.source !== source)) throw conflict();
    const verify = async () => {
      const target = await scope.verify({ viewId, uri }, "write", "saveImage", {
        phase: "commit",
        operationIds: ids,
        ifMatch,
        revision,
        sourceKey: source,
        documentHash,
      });
      if (target.source !== source || target.grant.resourceUri !== uri)
        throw conflict();
      return target;
    };
    if (rows.some((r) => r.state === "done")) {
      if (
        !rows.every(
          (r) =>
            r.state === "done" &&
            r.receipt === receipt &&
            r.etag === rows[0]?.etag,
        )
      )
        throw conflict();
      const target = await verify();
      return { target, etag: z.string().parse(rows[0]?.etag), revision };
    }
    if (rows.some((r) => r.state !== "prepared")) throw conflict();
    try {
      if (prior >= revision) throw conflict();
      const target = await verify();
      const lock = await workingCopyLock(scope.projects.dir, target.root);
      try {
        const file = await snapshot(target);
        if (!file || file.etag !== ifMatch) throw conflict();
        const relative = rows.flatMap((r) => paths(r.paths)),
          before = file.bytes.toString("utf8");
        if (
          relative.some(
            (path) => references(text, path) <= references(before, path),
          )
        )
          throw conflict();
        const recheck = async () => {
          const current = await verify();
          if (
            current.path !== target.path ||
            (await snapshot(current))?.etag !== ifMatch
          )
            throw conflict();
          scope.checkAssets({ viewId, uri }, ids);
        };
        const etag = contentEtag(target, documentHash);
        await installAssetWrite(
          db,
          target,
          ids,
          bytes,
          file.mode,
          relative.map((p) => p.slice(7)),
          receipt,
          etag,
          recheck,
        );
        return { target, etag, revision };
      } finally {
        lock.close();
      }
    } catch (error) {
      // A refusal that a retry cannot change gives up the prepared images.
      // A timeout, lost session or server failure keeps them for the same retry.
      if (
        error instanceof LocalError &&
        error.status >= 400 &&
        error.status < 500 &&
        ![401, 408, 429].includes(error.status)
      )
        atomic(db, () => {
          for (const id of ids) discard(db, id);
        });
      throw error;
    }
  } finally {
    db.close();
  }
}
