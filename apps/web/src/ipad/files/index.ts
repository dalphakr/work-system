import { withTabletRepo } from "../git/index.ts";
import {
  address,
  authorize,
  localResult,
  pathSchema,
  readOnly,
  type TabletIdentity,
  type TabletPath,
} from "./access.ts";
import { checkout, read } from "./checkout.ts";
import { execute } from "./commands.ts";
import { batch, save, type Write } from "./edits.ts";

export type { TabletIdentity, TabletPath } from "./access.ts";

export function tabletIdentity(
  projectId: string,
  signal?: AbortSignal,
): Promise<TabletIdentity> {
  return localResult(
    () =>
      withTabletRepo(
        projectId,
        async (repo) => {
          authorize(repo, { projectId }, undefined, false);
          return {
            ...repo.identity,
            checkoutBranch: (await checkout(repo, undefined, signal)).branch,
          };
        },
        signal,
      ),
    signal,
  );
}

export function verifyTabletIdentity(
  identity: TabletIdentity,
  write = false,
  signal?: AbortSignal,
): Promise<void> {
  const expected = { ...identity };
  return localResult(
    () =>
      withTabletRepo(
        expected.projectId,
        async (repo) => {
          authorize(repo, { projectId: expected.projectId }, expected, write);
          if (expected.checkoutBranch !== undefined)
            await checkout(repo, expected.checkoutBranch, signal);
        },
        signal,
      ),
    signal,
  );
}

export function readTabletFile(input: TabletPath, signal?: AbortSignal) {
  return localResult(async () => {
    const args = address.parse(input);
    if (args.fileSource === "remote") throw readOnly();
    const path = pathSchema.parse(input.path);
    const expected = input.identity && { ...input.identity };
    return withTabletRepo(
      args.projectId,
      async (repo) => {
        authorize(repo, args, expected, false);
        return read(
          await checkout(repo, expected?.checkoutBranch ?? args.branch, signal),
          path,
          args.ref,
        );
      },
      signal,
    );
  }, signal);
}

export function writeTabletFiles(
  identity: TabletIdentity,
  files: Write[],
  signal?: AbortSignal,
) {
  return localResult(async () => {
    const expected = { ...identity };
    const copies = batch
      .parse(files)
      .map((op) => ({ ...op, bytes: new Uint8Array(op.bytes) }));
    return withTabletRepo(
      expected.projectId,
      async (repo) => {
        authorize(repo, { projectId: expected.projectId }, expected, true);
        return save(
          await checkout(repo, expected.checkoutBranch, signal),
          copies,
        );
      },
      signal,
    );
  }, signal);
}

export async function tabletFiles(
  name: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  return localResult(async () => {
    const data = structuredClone(input);
    const { projectId } = address.parse(data);
    return withTabletRepo(
      projectId,
      (repo) => execute(repo, name, data, signal),
      signal,
    );
  }, signal);
}
