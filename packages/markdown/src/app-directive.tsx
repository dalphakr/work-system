import { Badge } from "@work-system/ui/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { MessageSquareIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  appDirectiveFileTarget,
  directiveLine,
  readAppDirective,
} from "./app-directive-syntax";
import {
  FileChip,
  markdownFileReference,
  useMarkdownFiles,
} from "./file-links";

export {
  type AppDirective,
  readAppDirective,
  readTagAttributes,
} from "./app-directive-syntax";

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;

/**
 * 11 HTML과 앱 지시문: a `code-comment` or `created-thread` directive shows as a
 * reference card when its file or thread can be opened. Any other directive,
 * including the `git-*` ones, keeps its source line and never runs. A host
 * that confirms links itself (the Markdown File, P-313) gets the card through
 * `renderReference` and keeps the source until it confirms the target.
 */
export function AppDirectiveCard({
  raw,
  fallback,
}: {
  raw: string;
  fallback: ReactNode;
}) {
  const context = useMarkdownFiles();
  const directive = readAppDirective(raw);
  if (!directive || !context) return fallback;
  const { title, body, file, start, end, priority } = directive.attributes;

  const fileTarget = appDirectiveFileTarget(raw);
  if (title && body && file && fileTarget) {
    const codeComment = (chip: ReactNode) => (
      <Item
        variant="outline"
        size="sm"
        className="my-2"
        data-app-directive="code-comment"
      >
        {/* In a narrow column the file chip moves under the title. */}
        <ItemContent className="basis-48">
          <ItemTitle>
            {title}
            {priority && /^[0-3]$/u.test(priority) && (
              <Badge variant="secondary">P{priority}</Badge>
            )}
          </ItemTitle>
          <ItemDescription>{body}</ItemDescription>
        </ItemContent>
        <ItemActions>{chip}</ItemActions>
      </Item>
    );
    const line = directiveLine(start);
    const endLine = directiveLine(end);
    // `file` is relative to the repository root, whatever document holds it.
    const reference = markdownFileReference(
      { ...context, documentPath: undefined },
      file.replace(/^\/+/u, ""),
      false,
    );
    if (
      reference &&
      (!context.renderReference || context.onFileAction || context.onOpenFile)
    )
      return !context.files || context.files.includes(reference.path)
        ? codeComment(
            <FileChip
              file={{
                ...reference,
                line: line ?? reference.line,
                endLine:
                  line && endLine && endLine > line ? endLine : undefined,
              }}
            />,
          )
        : fallback;
    return (
      context.renderReference?.({
        kind: "link",
        target: fileTarget,
        markdown: raw.trim(),
        label: `${file.split("/").at(-1)}${line ? `:${line}` : ""}`,
        directive: { card: codeComment, fallback },
      }) ?? fallback
    );
  }

  const thread =
    directive.attributes.threadId ??
    directive.attributes.thread ??
    directive.attributes.id;
  if (
    directive.name !== "created-thread" ||
    !thread ||
    !uuidPattern.test(thread)
  )
    return fallback;
  const target = `thread://${thread}`;
  const createdThread = (link: ReactNode) => (
    <Item
      variant="outline"
      size="sm"
      className="my-2"
      data-app-directive="created-thread"
    >
      <ItemMedia variant="icon">
        <MessageSquareIcon />
      </ItemMedia>
      <ItemContent>
        <ItemDescription>Created thread</ItemDescription>
        <ItemTitle>{link}</ItemTitle>
      </ItemContent>
    </Item>
  );
  if (context.renderConversationLink)
    return createdThread(
      context.renderConversationLink(
        target,
        <a href={target}>{title ?? "Thread"}</a>,
      ),
    );
  return (
    context.renderReference?.({
      kind: "link",
      target,
      markdown: raw.trim(),
      label: title ?? "Thread",
      directive: { card: createdThread, fallback },
    }) ?? fallback
  );
}
