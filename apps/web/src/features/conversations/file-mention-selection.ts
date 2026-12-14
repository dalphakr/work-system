import {
  type SelectedFileMention,
  selectedFileMention,
} from "@work-system/protocol/conversations";
import { useCallback, useState } from "react";
import { z } from "zod";
import {
  readStorageJson,
  removeStorage,
  type StorageTarget,
  writeStorage,
} from "../../storage.ts";

const snapshot = z.object({
  body: z.string(),
  mentions: z.array(selectedFileMention),
});

function readSelection(key: string, body: string, storage: StorageTarget) {
  const saved = snapshot.safeParse(readStorageJson(key, storage)).data;
  if (saved?.body === body) return saved;
}

export function useFileMentionSelection(
  body: string,
  initial?: SelectedFileMention[],
  draftKey?: string,
  storage: StorageTarget = "local",
) {
  const key = draftKey && `${draftKey}:file-mentions`;
  const [saved, setSaved] = useState(() =>
    initial
      ? { body, mentions: initial }
      : key
        ? readSelection(key, body, storage)
        : undefined,
  );
  const change = useCallback(
    (markdown: string, mentions: SelectedFileMention[]) => {
      const next = { body: markdown, mentions };
      setSaved(next);
      if (!key) return;
      if (mentions.length) writeStorage(key, JSON.stringify(next), storage);
      else removeStorage(key, storage);
    },
    [key, storage],
  );
  return { files: saved?.body === body ? saved.mentions : undefined, change };
}
