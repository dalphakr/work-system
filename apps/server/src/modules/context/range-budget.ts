import { contentLimit, itemLimit, maxDeliveredIds } from "./budget.ts";
import type { Post } from "./data.ts";
import {
  type Piece,
  postPiece,
  shareStart,
  shareWrapperLength,
} from "./representation.ts";
import { priority } from "./scope.ts";
import type { Frame } from "./share-graph.ts";

// Range evidence comes after the chosen path, concrete changes, constraints
// and immediate work. Older ordinary originals and channel events follow it.
export const rangePriority = 4;

// Reserve before calling the provider. A range replaces its own originals,
// never earlier edits or a different branch's mandatory rows. The estimates
// use the same item caps, source limit and wrapper allowance as the packer.
export function rangeBudget(frame: Frame, limit: number, prefix: Piece[] = []) {
  const shared = Boolean(frame.via);
  let left = contentLimit(limit, ["channel", "events", "preceding", "current"]);
  // Reserve the largest possible verified header before ranking. The
  // final packer charges the exact roles and edges it actually retains.
  if (frame.via && frame.current)
    left -= shareWrapperLength(
      shareStart(
        frame.current.id,
        { discussion: frame.into, card: frame.via },
        true,
      ),
    );
  let count = 0;
  const cost = (p: Piece) =>
    1 +
    (p.content
      ? Math.min(p.text.length, itemLimit(limit, p.priority, shared))
      : p.text.length);
  for (const p of prefix) {
    left -= cost(p);
    count += p.ids.length;
  }
  const reserved = new Map<string, number>();
  for (const { role, rows } of frame.slices) {
    if (role === "recent") continue;
    for (const row of rows) {
      const rank = priority(role, row, frame.direct.has(row.id));
      if (rank > rangePriority) continue;
      const size = cost(
        postPiece(row, role, {
          direct: frame.direct.has(row.id),
          visibleIds: frame.visibleIds,
        }),
      );
      reserved.set(row.id, size);
      left -= size;
      count++;
    }
  }
  const charge = 1 + Math.min(3200, itemLimit(limit, rangePriority, shared));
  return (rows: Post[]) => {
    let available = left;
    let total = count;
    for (const row of rows) {
      const original = reserved.get(row.id);
      if (original) available += original;
      else total++;
    }
    if (available < charge || total > maxDeliveredIds) return false;
    left = available - charge;
    count = total;
    return true;
  };
}
