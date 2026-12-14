import { MarkdownFileProvider, useMarkdownFiles } from "@work-system/markdown";
import type { ReactNode } from "react";
import { useFrameToastManager } from "../frame-toast";
import { createFileMentionContext } from "./context";
import { renderIsolatedFrame } from "./isolated-frame";

export function FileMentionsProvider({
  children,
  ...options
}: Parameters<typeof createFileMentionContext>[0] & { children: ReactNode }) {
  const parent = useMarkdownFiles();
  const notices = useFrameToastManager();
  return (
    <MarkdownFileProvider
      value={{
        ...createFileMentionContext({
          ...options,
          onMissingWikiFile:
            options.onMissingWikiFile ??
            (notices
              ? (name) => {
                  notices.add({ title: `No file named "${name}"` });
                }
              : undefined),
          resolveMemberMention:
            options.resolveMemberMention ?? parent?.resolveMemberMention,
          resolveConversationLink:
            options.resolveConversationLink ?? parent?.resolveConversationLink,
        }),
        renderIsolatedFrame,
      }}
    >
      {children}
    </MarkdownFileProvider>
  );
}
