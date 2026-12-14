import { z } from "zod";
import { CommandError } from "../../api.ts";
import {
  type BlockScope,
  type FileBlockContext,
  readBlocks,
  rememberBlocks,
} from "../markdown/block-transfer.ts";

const operation = z.enum(["copy", "drag"]);
const text = z.string().min(1).max(1048576);
export const blockWrite = z.strictObject({
  format: z.literal("markdownBlocks"),
  operation,
  text,
});
const input = z.object({
  action: z.enum(["write", "read"]),
  id: z.uuid(),
  operation,
  text,
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
});
type Proof = z.output<typeof input>;

// Only the native capture script can supply a binding for this opaque frame.
// The RPC may arrive through the proxy before its matching window message.
export function fileBlockInput(
  scope: BlockScope,
  place: FileBlockContext,
  active: () => boolean,
  deliver: (input: { text: string; x?: number; y?: number }) => Promise<void>,
  failed: (operation: Proof["operation"], error: unknown) => void,
  signal: AbortSignal,
) {
  const proofs: Array<{ proof: Proof; at: number }> = [];
  const waiters = new Set<() => void>();
  let reads = Promise.resolve();
  function observe(data: unknown) {
    const proof = input.safeParse(data).data;
    if (!proof) return;
    if (proof.action === "read") {
      reads = reads
        .then(async () => {
          const text = active()
            ? await readBlocks(
                scope,
                place,
                proof.operation,
                proof.id,
                proof.text,
              ).catch((error: unknown) => {
                // The guest already took the paste or drop, so say why nothing landed.
                if (!signal.aborted) failed(proof.operation, error);
                return "";
              })
            : "";
          if (!signal.aborted)
            await deliver({
              text: active() ? text : "",
              x: proof.x,
              y: proof.y,
            });
        })
        // A failed delivery means the guest frame is gone; nothing is left to tell.
        .catch(() => {});
      return;
    }
    if (!active()) return;
    while (
      proofs.length &&
      (proofs.length >= 8 || performance.now() - (proofs[0]?.at ?? 0) > 1500)
    )
      proofs.shift();
    proofs.push({ proof, at: performance.now() });
    for (const wake of [...waiters]) wake();
  }
  async function confirm(request: z.output<typeof blockWrite>) {
    const take = () => {
      const index = proofs.findIndex(
        ({ proof, at }) =>
          performance.now() - at <= 1500 &&
          proof.operation === request.operation &&
          proof.text === request.text,
      );
      return index < 0 ? undefined : proofs.splice(index, 1)[0]?.proof;
    };
    let proof = take();
    if (!proof)
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          waiters.delete(check);
          resolve();
        };
        const check = () => {
          proof = take();
          if (proof) finish();
        };
        const timer = setTimeout(finish, 200);
        waiters.add(check);
      });
    if (!proof || !active())
      throw new CommandError(
        "forbidden",
        "Copy or drag the blocks from this view.",
        403,
      );
    rememberBlocks(scope, place, request.operation, proof.id, request.text);
  }
  return { observe, confirm };
}
