import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  type SelectedFileMention,
  selectedFileMention,
} from "@work-system/protocol/conversations";
import {
  type FileAddress,
  type FileAnchor,
  textAnchor,
} from "@work-system/protocol/file-comments";
import { z } from "zod";
import { readStorage } from "../../storage.ts";
import {
  conversationDraftKey,
  type conversationDraftStorage,
} from "../account/shell-storage.ts";

const snapshot = z.object({
  body: z.string(),
  privatePost: z.boolean(),
  anchor: textAnchor.nullable(),
  mentions: z.array(selectedFileMention),
});

export type FileCommentDraft = {
  body: string;
  privatePost: boolean;
  anchor: FileAnchor | null;
  mentions: SelectedFileMention[];
};

export function fileCommentDraftKey(
  session: Parameters<typeof conversationDraftKey>[0],
  displayed: FileAddress,
  resolved: FileAddress,
  source: { folder: string; revision: string } | { defaultBranch: string },
) {
  return conversationDraftKey(
    session,
    JSON.stringify([
      "file-comment",
      displayed.projectId,
      displayed.path,
      resolved.path,
      "folder" in source ? "local" : "remote",
      bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(source)))),
    ]),
  );
}

type DraftStorage = ReturnType<typeof conversationDraftStorage>;

export function readFileCommentDraft(key: string, storage: DraftStorage) {
  const raw = readStorage(key, storage);
  let draft: z.infer<typeof snapshot> | undefined;
  if (raw !== null) {
    try {
      draft = snapshot.safeParse(JSON.parse(raw)).data;
    } catch {
      // An unreadable snapshot is treated like an empty draft.
    }
  }
  return { raw, draft };
}

export function saveFileCommentDraft(
  key: string,
  storage: DraftStorage,
  previous: string | null,
  draft: FileCommentDraft,
) {
  const data = snapshot.safeParse(draft).data;
  if (!data || readStorage(key, storage) !== previous) return;
  const raw = data.body.trim() || data.anchor ? JSON.stringify(data) : null;
  if (raw === previous || storage.saveMessage(key, raw ?? "", null))
    return { raw };
}
