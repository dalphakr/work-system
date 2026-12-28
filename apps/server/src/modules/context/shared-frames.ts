import {
  type Piece,
  shareStart,
  shareWrapperLength,
} from "./representation.ts";

type Block = {
  present?: boolean;
  material?: boolean;
  destination?: { discussion?: string; card: string };
  forwards?: boolean;
};

// A header alone is not evidence of a discussion. Link a frame only when
// material from it and its verified receiving card both survive selection.
function opening(id: string, block: Block) {
  return block.present
    ? shareStart(
        id,
        block.material ? block.destination : undefined,
        block.forwards,
      )
    : undefined;
}

export class SharedFrames {
  private readonly blocks = new Map<string, Block>();

  // Pieces are admitted in priority order, independently of render order.
  // An edge can become visible from either end. Price changes to both tags
  // together, committing neither unless the candidate itself fits.
  reserve(p: Piece) {
    if (!p.shared && !p.forwards) return;
    const pending = new Map<string, Block>();
    const edit = (id: string) => {
      let block = pending.get(id);
      if (!block) {
        block = { ...this.blocks.get(id) };
        pending.set(id, block);
      }
      return block;
    };
    if (p.shared) {
      const block = edit(p.shared);
      block.present = true;
      if (
        !block.material &&
        p.kind !== "channel" &&
        p.excerptKind !== "removed"
      ) {
        block.material = true;
        if (block.destination?.discussion)
          edit(block.destination.discussion).forwards = true;
      }
    }
    if (p.forwards && p.ids[0] && p.shared !== p.forwards) {
      const source = edit(p.forwards);
      source.destination = { discussion: p.shared, card: p.ids[0] };
      if (source.material && p.shared) edit(p.shared).forwards = true;
    }
    let cost = 0;
    for (const [id, block] of pending) {
      const prior = this.blocks.get(id);
      cost +=
        shareWrapperLength(opening(id, block)) -
        (prior ? shareWrapperLength(opening(id, prior)) : 0);
    }
    return {
      cost,
      accept: () => {
        for (const [id, block] of pending) this.blocks.set(id, block);
      },
    };
  }

  apply(pieces: Piece[]) {
    for (const p of pieces) {
      if (!p.shared) continue;
      const block = this.blocks.get(p.shared);
      if (block) p.sharedOpening = opening(p.shared, block);
    }
  }
}

// Full viewer reads and the packer's initial capacity estimate use the same
// edge computation. Neither inspects user-authored markup or channel names.
export function completeFrames(pieces: Piece[]) {
  const frames = new SharedFrames();
  let cost = 0;
  for (const p of pieces) {
    const item = frames.reserve(p);
    if (!item) continue;
    cost += item.cost;
    item.accept();
  }
  return { frames, cost };
}
