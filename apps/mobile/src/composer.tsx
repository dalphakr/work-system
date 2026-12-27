import { useQueryClient } from "@tanstack/react-query";
import { fileMentionTokens } from "@work-system/markdown/file-mentions";
import {
  conversationCommands as c,
  type SelectedFileMention,
} from "@work-system/protocol/conversations";
import {
  AtSignIcon,
  BoldIcon,
  CameraIcon,
  CheckIcon,
  CodeIcon,
  FolderClosedIcon,
  ImageIcon,
  ItalicIcon,
  LinkIcon,
  ListChecksIcon,
  ListIcon,
  ListOrderedIcon,
  ListTodoIcon,
  PaperclipIcon,
  PlusIcon,
  QuoteIcon,
  SendHorizontalIcon,
  SquareCodeIcon,
  StrikethroughIcon,
  TypeIcon,
} from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type Channel, refreshChat, type Thread } from "./api";
import { Deliveries, useDelivery } from "./composer-delivery";
import {
  editorMark,
  paintEditor,
  readEditor,
  selectEditor,
} from "./composer-editor";
import { ComposerIssueFields } from "./composer-issue";
import { revealTool, useComposerLayout } from "./composer-layout";
import { Mentions } from "./composer-mentions";
import { FilePicker, IssueSettings, LinkPrompt } from "./composer-options";
import {
  type Caret,
  escapeText,
  linePrefix,
  messageBody,
  messageRouting,
  toggleInline,
  togglePrefix,
  tokens,
  triggerAt,
  visibleText,
} from "./composer-text";
import { UploadStrip, useUploads } from "./composer-uploads";
import type { Discussion } from "./discussion";
import { hasStorageError, watchStorage } from "./draft-storage";
import {
  type Draft,
  draft,
  draftKey,
  loadDraft,
  reconcileFiles,
  saveDraft,
} from "./drafts";
import { useAppleContext } from "./ios";
import { appleUI, observe, pickFiles, randomId } from "./native";
import { isDirect, nameOf } from "./navigation";
import { Group, IconButton, Problem, Row } from "./ui";
import { useApp, useProjects, useTask } from "./workspace";
import "./composer.css";

export { IssueSettings };
export type Sent = (thread: Thread) => void;
type Props = {
  channel?: Channel | null;
  parent?: Thread;
  edit?: Thread;
  focus?: boolean;
  onSent: Sent;
  cancel?: () => void;
  quote?: string;
  discussion?: Discussion;
  canPost?: boolean;
  visibleIds?: readonly string[];
  onPending?: () => void;
  underPullRequest?: boolean;
};

const options = [
  { name: "Bold", text: "**", end: "**", icon: BoldIcon },
  { name: "Italic", text: "_", end: "_", icon: ItalicIcon },
  { name: "Code", text: "\x60", end: "\x60", icon: CodeIcon },
  { name: "Link", text: "", icon: LinkIcon },
  { name: "Strikethrough", text: "~~", end: "~~", icon: StrikethroughIcon },
  { name: "Bulleted list", text: "- ", icon: ListIcon },
  { name: "Numbered list", text: "1. ", icon: ListOrderedIcon },
  { name: "Quote", text: "> ", icon: QuoteIcon },
  {
    name: "Code block",
    text: "\x60\x60\x60\n",
    end: "\n\x60\x60\x60",
    icon: SquareCodeIcon,
  },
  { name: "Checklist", text: "- [ ] ", icon: ListChecksIcon },
  { name: "Heading", text: "## ", icon: TypeIcon },
];

export function Composer(props: Props) {
  const { api, me, route } = useApp();
  const { channel, parent, edit } = props;
  const discussion =
    props.discussion ??
    (!parent && !edit && route.kind === "discussion"
      ? route.discussion
      : undefined);
  if (
    api.lifetime.signal.aborted ||
    props.canPost === false ||
    channel?.archived ||
    (!channel?.canPost && !(discussion && !channel && props.canPost)) ||
    (parent &&
      (parent.deletedAt ||
        parent.isPrivate ||
        parent.channelId !== channel?.id)) ||
    (edit &&
      (edit.channelId !== channel?.id ||
        edit.authorId !== me.member.id ||
        edit.authorAgent ||
        edit.githubAuthor ||
        edit.authorCloudAgent ||
        edit.deletedAt ||
        edit.isPrivate ||
        edit.type !== "thread"))
  )
    return null;
  const target =
    discussion && !parent ? JSON.stringify(discussion) : channel?.id;
  if (!target) return null;
  const place = draftKey(api.origin, me, target, parent?.id);
  return (
    <WritingArea
      key={place + (edit?.id ?? "")}
      {...props}
      discussion={discussion}
      place={place}
    />
  );
}

function WritingArea({
  channel,
  parent,
  edit,
  focus,
  onSent,
  cancel,
  quote,
  place,
  discussion,
  visibleIds,
  onPending,
  underPullRequest,
}: Props & { place: string }) {
  const ui = useApp(),
    cache = useQueryClient(),
    task = useTask();
  const { api, me } = ui;
  const projects = useProjects();
  const origin = api.origin;
  const original = useRef(edit);
  const [current, set] = useState<Draft>(() =>
    edit
      ? draft.parse({ body: edit.body, mentions: edit.file_mentions })
      : loadDraft(place),
  );
  const shadow = useRef(current);
  const [writing, setWriting] = useState(!!focus || !!edit);
  const [toolbar, toggleToolbar] = useState(false);
  const [inline, setInline] = useState("");
  const [block, setBlock] = useState("");
  const [saveProblem, setSaveProblem] = useState(false);
  const writeFailed = useSyncExternalStore(
    watchStorage,
    () => !edit && hasStorageError(place),
  );
  const [composing, ime] = useState(false);
  const marked = useRef(false);
  const nextStyle = useRef<
    { at: number; before: string; prefix: string; suffix: string } | undefined
  >(undefined);
  const input = useRef<HTMLDivElement>(null),
    chooser = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  const caret = useRef<Caret>({
    start: current.body.length,
    end: current.body.length,
  });
  const queryEnd = useRef(0);
  const [query, suggest] = useState<string>();
  const trigger = writing && !composing ? query : undefined;
  const held = useRef(false);
  const delivery = useDelivery(
    edit ? place + edit.id : place,
    parent ? undefined : discussion,
    onSent,
    visibleIds,
  );
  const uploads = useUploads(edit ? undefined : place, (file) =>
    update({ files: [...shadow.current.files, file] }),
  );
  const direct = channel && isDirect(channel);
  const project = projects.data?.projects.find(
    (p) => p.id === channel?.projectId,
  );
  const destination = channel
    ? direct
      ? nameOf(channel, me.member.id)
      : `# ${channel.name}`
    : "";
  const label = edit
    ? "Edit message"
    : parent
      ? "Reply…"
      : discussion
        ? "Comment…"
        : `Message ${project ? `${project.name} > ` : ""}${destination}`;
  const savedIssue = useRef<Draft["issue"]>(undefined);
  const hasIssue = !!current.issue;
  const canIssue =
    !!channel?.projectId &&
    channel.type === "project" &&
    !edit &&
    !discussion &&
    !underPullRequest &&
    parent?.type !== "pr" &&
    parent?.parentLocationKind !== "pull-request" &&
    !parent?.dataReviewDiscussion;
  const canMirror =
    !!parent &&
    !edit &&
    !parent.dataReviewDiscussion &&
    !discussion &&
    !!channel &&
    ["workspace", "project", "dm", "group_dm", "self"].includes(channel.type);
  const busy = !!edit && task.pending;
  const showMirror =
    canMirror &&
    !hasIssue &&
    (current.mirror ||
      !!current.body.trim() ||
      !!current.files.length ||
      !!uploads.jobs.length);
  const expanded =
    writing ||
    showMirror ||
    toolbar ||
    !!current.body ||
    !!current.files.length ||
    !!uploads.jobs.length ||
    !!edit ||
    hasIssue;
  function active() {
    return live.current && !api.lifetime.signal.aborted;
  }
  function update(patch: Partial<Draft>) {
    if (!active()) return;
    const next = { ...shadow.current, ...patch, id: undefined };
    shadow.current = next;
    set(next);
    if (!edit) setSaveProblem(!saveDraft(place, next));
  }
  function remember(range: Caret, body = shadow.current.body) {
    caret.current = range;
    if (!marked.current && !held.current) {
      const pending = nextStyle.current;
      if (pending && (range.start !== pending.at || range.end !== pending.at))
        nextStyle.current = undefined;
      const style = editorMark(input.current);
      setInline(nextStyle.current?.prefix ?? style);
      setBlock(linePrefix(body, range.start));
      const text = triggerAt(body, range, style);
      if (text) queryEnd.current = range.end;
      suggest(text);
    }
  }
  function resume() {
    const el = input.current;
    if (!el || !active()) return;
    const saved = caret.current;
    el.focus({ preventScroll: true });
    selectEditor(el, saved);
    remember(saved);
    setWriting(true);
  }
  function change(
    body: string,
    range: Caret,
    redraw = false,
    added?: Pick<SelectedFileMention, "projectId" | "path"> & { at: number },
  ) {
    const old = shadow.current;
    if (body.length > 100000 && !marked.current) {
      ui.toast("This message is too long.");
      if (input.current)
        paintEditor(input.current, old.body, origin, caret.current);
      return;
    }
    if (body !== old.body) {
      const mentions = reconcileFiles(
        old.body,
        body,
        old.mentions,
        origin,
      ).slice();
      if (added) {
        const ordinal = fileMentionTokens(body, origin).findIndex(
          (v) => v.start === added.at && v.path === added.path,
        );
        if (ordinal >= 0)
          mentions.push({
            projectId: added.projectId,
            path: added.path,
            ordinal,
          });
      }
      update({ body, mentions });
      if (task.error) task.reset();
    }
    if (redraw && input.current && !marked.current)
      paintEditor(input.current, body, origin, range);
    remember(range, body);
  }
  function sync() {
    const el = input.current;
    if (!el || busy || !active()) return;
    const { body, caret: selection } = readEditor(el);
    const end = body.length;
    const mark = nextStyle.current;
    if (mark && !marked.current && body !== mark.before) {
      nextStyle.current = undefined;
      const { at, before, prefix, suffix } = mark;
      const right = at + body.length - before.length;
      if (
        right > at &&
        body.slice(0, at) === before.slice(0, at) &&
        body.slice(right) === before.slice(at)
      ) {
        const value =
          body.slice(0, at) +
          prefix +
          body.slice(at, right) +
          suffix +
          body.slice(right);
        const pos = right + prefix.length;
        change(value, { start: pos, end: pos }, true);
        return;
      }
    }
    change(body, selection ?? { start: end, end });
  }
  function replace(
    text: string,
    from = caret.current.start,
    to = caret.current.end,
    after = from + text.length,
    file?: Pick<SelectedFileMention, "projectId" | "path">,
  ) {
    if (!active() || busy) return;
    if (marked.current) {
      input.current?.blur();
      if (marked.current) return;
    }
    const old = shadow.current.body;
    const body = old.slice(0, from) + text + old.slice(to);
    change(
      body,
      { start: after, end: after },
      true,
      file && { ...file, at: from },
    );
    resume();
  }
  function insert(
    text: string,
    token?: string,
    file?: Pick<SelectedFileMention, "projectId" | "path">,
  ) {
    if (marked.current) {
      input.current?.blur();
      if (marked.current) return;
    }
    const { start, end } = caret.current;
    let from = start;
    if (token) {
      const latest = triggerAt(
        shadow.current.body,
        caret.current,
        editorMark(input.current),
      );
      if (!latest || latest[0] !== token[0]) return;
      from -= latest.length;
    }
    replace(text, from, end, from + text.length, file);
  }
  function snapshot() {
    const el = input.current;
    if (!el || document.activeElement !== el || held.current) return;
    const { body, caret: selection } = readEditor(el);
    // A document selection event can precede the corresponding input.
    // Its offsets must never be applied to a different draft revision.
    if (selection && body === shadow.current.body) remember(selection);
  }
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    live.current = true;
    paintEditor(el, shadow.current.body, origin);
    function selection() {
      if (!marked.current) snapshot();
    }
    document.addEventListener("selectionchange", selection);
    return () => {
      live.current = false;
      document.removeEventListener("selectionchange", selection);
    };
  }, [origin]);
  useLayoutEffect(() => {
    if (focus || original.current) resume();
  }, [focus]);
  const quoted = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (quote && quoted.current !== quote) {
      quoted.current = quote;
      insert(`${quote.replace(/^/gm, "> ")}\n\n`);
    }
  }, [quote]);

  function send() {
    if (!active() || busy || marked.current) return;
    if (uploads.warnIfPending()) return;
    const value = shadow.current;
    if (!value.body.trim() && (!value.files.length || value.issue)) return;
    if (value.issue && !canIssue) {
      ui.toast("You can’t create an issue here.");
      return;
    }
    const body = messageBody(value, origin);
    if (body.length > 100000) {
      ui.toast("This message is too long.");
      return;
    }
    if (edit) {
      const initial = original.current;
      if (!initial) return;
      task.run(async () => {
        const { thread: latest } = await api.call(c.getThread, {
          threadId: initial.id,
        });
        if (!active()) return;
        if (
          latest.deletedAt ||
          latest.authorId !== me.member.id ||
          latest.isPrivate ||
          latest.authorAgent ||
          latest.authorCloudAgent ||
          latest.githubAuthor ||
          latest.type !== "thread"
        )
          throw new Error("You can’t edit this message.");
        if (
          latest.body !== body &&
          (latest.body !== initial.body || latest.editedAt !== initial.editedAt)
        )
          throw new Error(
            "This message changed. Copy your changes and reopen it to edit the latest version.",
          );
        const result =
          latest.body === body
            ? latest
            : await api.call(c.editThread, {
                threadId: initial.id,
                body,
                file_mentions: value.mentions,
              });
        void refreshChat(cache);
        if (!active()) return;
        ui.toast("Changes saved");
        onSent(result);
      });
      return;
    }
    nextStyle.current = undefined;
    savedIssue.current = undefined;
    const blank = draft.parse({});
    shadow.current = blank;
    set(blank);
    setSaveProblem(
      !delivery.submit({
        id: value.id ?? randomId(),
        body,
        channelId: discussion && !parent ? undefined : channel?.id,
        parentThreadId: parent?.id,
        expectedMemberId: me.member.id,
        expectedWorkspaceId: me.workspace.id,
        visibility: "public",
        ...messageRouting(value, canMirror),
      }),
    );
    toggleToolbar(false);
    if (input.current) paintEditor(input.current, "", origin);
    remember({ start: 0, end: 0 }, "");
    resume();
    onPending?.();
  }

  const latestUI = useRef(ui);
  latestUI.current = ui;
  function show(title: string, children: ReactNode, large = false) {
    const el = input.current;
    if (!el || !active()) return;
    const refocus = writing;
    const before = el.closest("dialog");
    ui.show(title, children, { large, nested: !!before });
    if (refocus) {
      queueMicrotask(() => {
        const modal = document.querySelector("dialog[open]");
        if (modal && modal !== before)
          modal.addEventListener("close", () => resume(), { once: true });
      });
    }
  }
  function close() {
    if (!active()) return;
    latestUI.current.back();
    queueMicrotask(resume);
  }
  function showFiles(token?: string) {
    show(
      "Link a project file",
      <FilePicker
        projectId={channel?.projectId ?? undefined}
        term={token?.slice(2)}
        select={(project, path) => {
          const url =
            "/projects/" +
            encodeURIComponent(project.identifier) +
            "/files/" +
            path
              .split("/")
              .map((v) =>
                encodeURIComponent(v)
                  .replaceAll("(", "%28")
                  .replaceAll(")", "%29"),
              )
              .join("/");
          insert(
            "[" +
              escapeText(path.split("/").at(-1) ?? path) +
              "](" +
              url +
              ") ",
            token,
            { projectId: project.id, path },
          );
          close();
        }}
      />,
      true,
    );
  }
  function add(files: File[]) {
    if (!active() || busy) return;
    const value = shadow.current;
    uploads.add(
      files,
      value.files.length +
        tokens(value.body, origin).filter((v) => v.kind === "attachment")
          .length,
    );
    resume();
  }
  function choose(source: Parameters<typeof pickFiles>[1]) {
    const file = chooser.current;
    if (!file || !active()) return;
    file.multiple = source !== "camera";
    pickFiles(file, source);
    if (
      document.querySelector("dialog[open]") &&
      (!file.closest("dialog") || file.closest("[hidden].m-sheet-body"))
    )
      close();
  }
  const choices = [
    {
      title: "Photo library",
      image: "photo",
      icon: ImageIcon,
      run: () => choose("photos"),
    },
    {
      title: "Take photo",
      image: "camera",
      icon: CameraIcon,
      run: () => choose("camera"),
    },
    {
      title: "Choose files",
      image: "paperclip",
      icon: PaperclipIcon,
      run: () => choose("files"),
    },
    {
      title: "Link a project file",
      image: "folder",
      icon: FolderClosedIcon,
      run: () => showFiles(),
    },
  ];
  const menu = useAppleContext("Attach", [choices]);
  function toggleIssue() {
    // The checkbox belongs to this reply. Issue mode suspends the choice
    // until the author switches back or submits a new, independent attempt.
    const previous = shadow.current.issue;
    if (previous) savedIssue.current = previous;
    update({
      issue: previous
        ? undefined
        : (savedIssue.current ?? {
            status: "todo",
            priority: "none",
            dueDate: null,
          }),
    });
    if (!marked.current) resume();
  }
  function issue() {
    show(
      "Issue details",
      <IssueSettings
        initial={current.issue}
        projectId={channel?.projectId ?? undefined}
        apply={(value) => {
          savedIssue.current = value;
          update({ issue: value });
          close();
        }}
      />,
    );
  }
  function format(option: (typeof options)[number], token?: string) {
    if (busy || !active() || marked.current) return;
    const { start, end } = caret.current;
    const from = token ? start - token.length : start;
    const body = shadow.current.body;
    const selected = body.slice(start, end);
    if (option.name === "Link") {
      show(
        "Link",
        <LinkPrompt
          text={visibleText(selected, origin)}
          insert={(label, url) => {
            replace(
              "[" +
                escapeText(label) +
                "](" +
                url.replaceAll("(", "%28").replaceAll(")", "%29") +
                ")",
              from,
              end,
            );
            close();
          }}
        />,
      );
      return;
    }
    const mark = option.text,
      suffix = option.end ?? "";
    if (!suffix) {
      nextStyle.current = undefined;
      const updated = togglePrefix(
        token ? body.slice(0, from) + body.slice(end) : body,
        { start: from, end: token ? from : end },
        mark,
      );
      change(updated.body, updated.caret, true);
      resume();
      return;
    }
    if (option.name === "Code block") {
      nextStyle.current = undefined;
      const prefix = from && body[from - 1] !== "\n" ? `\n${mark}` : mark;
      const extra = end < body.length && body[end] !== "\n" ? "\n" : "";
      replace(
        prefix + selected + suffix + extra,
        from,
        end,
        from + prefix.length + selected.length,
      );
      return;
    }
    if (start === end) {
      if (inline === mark && body.slice(end, end + suffix.length) === suffix) {
        const at = end + suffix.length;
        remember({ start: at, end: at });
        resume();
        return;
      }
      if (token) replace("", from, end);
      nextStyle.current =
        nextStyle.current?.prefix === mark
          ? undefined
          : { at: from, before: shadow.current.body, prefix: mark, suffix };
      resume();
      return;
    }
    nextStyle.current = undefined;
    const updated = toggleInline(body, { start, end }, mark);
    change(updated.body, updated.caret, true);
    resume();
  }
  const disabled =
    busy || (!current.body.trim() && (!current.files.length || hasIssue));
  const mirror = canMirror && !hasIssue && current.mirror;
  function confirm() {
    if (marked.current) {
      input.current?.blur();
      if (marked.current) return;
    }
    send();
  }
  const dock = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = dock.current;
    if (!appleUI || !root) return;
    return observe((event) => {
      if (event.event === "insets" && typeof event.keyboard === "number")
        root.toggleAttribute("data-accessory", event.keyboard > 0);
    });
  }, []);
  useComposerLayout(
    dock,
    input,
    expanded,
    toolbar,
    hasIssue,
    trigger?.[0],
    !current.body && !composing ? label : undefined,
  );
  useLayoutEffect(() => {
    if (!toolbar) return;
    const mark = inline || block;
    if (!mark) return;
    const tool = dock.current?.querySelector<HTMLElement>(
      '.m-format button[aria-pressed="true"]',
    );
    if (tool && document.activeElement === input.current) revealTool(tool);
  }, [toolbar, inline, block]);
  function acceptSuggestion() {
    const button = dock.current?.querySelector<HTMLButtonElement>(
      ".m-suggestions button[data-current]:not(:disabled), .m-suggestions:not(:has([data-current])) .m-row:not(:disabled)",
    );
    if (!button) return false;
    button.click();
    return true;
  }
  useLayoutEffect(() => {
    const editor = input.current;
    if (!editor) return;
    function beforeInput(event: InputEvent) {
      if (!editor || event.isComposing || marked.current || !event.cancelable)
        return;
      delete editor.dataset.arrived;
      const type = event.inputType;
      if (type === "insertParagraph" || type === "insertLineBreak") {
        event.preventDefault();
        snapshot();
        if (!acceptSuggestion()) insert("\n");
      } else if (
        type === "deleteContentBackward" ||
        type === "deleteContentForward"
      ) {
        snapshot();
        const { start, end } = caret.current;
        if (start !== end) return;
        const prior = type === "deleteContentBackward";
        const t = tokens(shadow.current.body, origin).find(
          (v) => (prior ? v.end : v.start) === start,
        );
        if (t) {
          event.preventDefault();
          replace("", t.start, t.end);
        }
      }
    }
    const file = chooser.current;
    file?.addEventListener("cancel", resume);
    editor.addEventListener("beforeinput", beforeInput);
    return () => {
      file?.removeEventListener("cancel", resume);
      editor.removeEventListener("beforeinput", beforeInput);
    };
  });
  function navigateSuggestions(step: number) {
    const list = dock.current?.querySelector<HTMLElement>(".m-suggestions");
    if (!list) return false;
    const rows = Array.from(
      list.querySelectorAll<HTMLButtonElement>(".m-row:not(:disabled)"),
    );
    if (!rows.length) return false;
    const index = rows.findIndex((row) => row.hasAttribute("data-current"));
    const next = rows[(Math.max(index, 0) + step + rows.length) % rows.length];
    if (!next) return false;
    rows[index]?.removeAttribute("data-current");
    next.setAttribute("data-current", "chosen");
    const bounds = list.getBoundingClientRect();
    const row = next.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
    if (row.bottom > bounds.bottom)
      list.scrollTop += row.bottom - bounds.bottom;
    return true;
  }
  function release() {
    held.current = false;
    if (
      active() &&
      writing &&
      document.activeElement !== input.current &&
      !document.querySelector("dialog[open]")
    )
      resume();
  }
  return (
    <>
      {!edit && (
        <Deliveries
          items={delivery.items}
          place={place}
          retry={delivery.retry}
        />
      )}
      <section
        ref={dock}
        aria-label={label}
        className="m-compose"
        data-expanded={expanded || undefined}
        data-issue={hasIssue || undefined}
        onPointerDownCapture={(e) => {
          if (!(e.target instanceof Element) || !e.isPrimary || e.button !== 0)
            return;
          if (
            e.target.matches(
              ".m-compose, .m-compose-card, .m-compose-main, .m-compose-tools, .m-compose-actions",
            ) &&
            !marked.current
          ) {
            e.preventDefault();
            const end = shadow.current.body.length;
            caret.current = { start: end, end };
            resume();
            return;
          }
          if (e.target.closest("button")) {
            if (!e.target.closest(".m-suggestions")) snapshot();
            held.current = true;
            e.preventDefault();
          }
        }}
        onMouseDownCapture={(e) => {
          if (e.target instanceof Element && e.target.closest("button"))
            e.preventDefault();
        }}
        onPointerCancel={() => {
          if (held.current) release();
        }}
        onPointerUp={() => {
          if (held.current) release();
        }}
        onBlur={(e) => {
          const root = e.currentTarget;
          if (held.current || marked.current || root.contains(e.relatedTarget))
            return;
          // A WebView can dispatch focusout with no next target while
          // retaining the editing host. Never steal focus to reopen a list.
          queueMicrotask(() => {
            if (
              root.isConnected &&
              !held.current &&
              !marked.current &&
              !root.contains(root.ownerDocument.activeElement) &&
              !root.ownerDocument.querySelector("dialog[open]")
            )
              setWriting(false);
          });
        }}
      >
        <input
          type="file"
          ref={chooser}
          hidden
          multiple
          onChange={(e) => {
            add(Array.from(e.currentTarget.files ?? []));
            e.currentTarget.value = "";
          }}
        />
        {(saveProblem || writeFailed) && (
          <small>Draft kept for this session only.</small>
        )}
        <Problem error={task.error} retry={send} />
        {trigger?.startsWith("@") && channel && (
          <Mentions
            channel={channel}
            parent={parent?.id ?? edit?.parentThreadId ?? undefined}
            term={trigger.slice(1)}
            insert={(v) => {
              const selected = queryEnd.current;
              const start = selected - trigger.length;
              if (
                marked.current ||
                caret.current.start !== selected ||
                caret.current.end !== selected ||
                shadow.current.body.slice(start, selected) !== trigger
              )
                return;
              held.current = false;
              replace(v, start, selected);
            }}
          />
        )}
        {trigger?.startsWith("/") && (
          <div className="m-suggestions">
            {options
              .filter((v) =>
                v.name.toLowerCase().includes(trigger.slice(1).toLowerCase()),
              )
              .map((v) => (
                <Row
                  key={v.name}
                  icon={v.icon}
                  label={v.name}
                  onClick={() => format(v, trigger)}
                />
              ))}
          </div>
        )}
        {trigger?.startsWith("[[") && (
          <div className="m-suggestions">
            <Row
              label="Link a project file"
              icon={FolderClosedIcon}
              onClick={() => showFiles(trigger)}
            />
          </div>
        )}
        <div className="m-compose-card">
          {edit && (
            <div className="m-compose-info">
              Editing message
              <button type="button" disabled={busy} onClick={cancel}>
                Cancel
              </button>
            </div>
          )}
          <UploadStrip
            files={current.files}
            jobs={uploads.jobs}
            attention={uploads.attention}
            retry={uploads.start}
            disabled={busy}
            remove={(id) => {
              uploads.cancel(id);
              update({
                files: shadow.current.files.filter((v) => v.id !== id),
              });
              resume();
            }}
          />
          <div className="m-compose-main">
            {/* biome-ignore lint/a11y/useSemanticElements: Rich text includes atomic non-editable mentions and file chips. */}
            <div
              ref={input}
              className="m-writing"
              role="textbox"
              aria-label={label}
              aria-multiline="true"
              aria-readonly={busy}
              aria-placeholder={label}
              tabIndex={0}
              contentEditable={!busy}
              suppressContentEditableWarning
              data-placeholder={!current.body && !composing ? label : undefined}
              data-short-placeholder={
                !edit && !parent && !discussion && project
                  ? `Message ${destination}`
                  : undefined
              }
              onFocus={(e) => {
                if (document.documentElement.dataset.input === "keyboard") {
                  e.currentTarget.dataset.arrived = "";
                  selectEditor(e.currentTarget, caret.current);
                }
                setWriting(true);
              }}
              onScroll={(e) =>
                e.currentTarget.toggleAttribute(
                  "data-scroll",
                  e.currentTarget.scrollTop > 2,
                )
              }
              onCompositionStart={(e) => {
                delete e.currentTarget.dataset.arrived;
                marked.current = true;
                ime(true);
              }}
              onCompositionEnd={() => {
                marked.current = false;
                ime(false);
                sync();
              }}
              onInput={(e) => {
                delete e.currentTarget.dataset.arrived;
                sync();
              }}
              onKeyDown={(e) => {
                if (
                  marked.current ||
                  e.nativeEvent.isComposing ||
                  e.keyCode === 229
                ) {
                  if (e.key === "Enter") e.preventDefault();
                  return;
                }
                if (
                  trigger &&
                  !e.altKey &&
                  !e.metaKey &&
                  !e.ctrlKey &&
                  !e.shiftKey
                ) {
                  if (
                    (e.key === "ArrowDown" && navigateSuggestions(1)) ||
                    (e.key === "ArrowUp" && navigateSuggestions(-1)) ||
                    (e.key === "Tab" &&
                      trigger.startsWith("@") &&
                      acceptSuggestion())
                  ) {
                    e.preventDefault();
                    return;
                  }
                }
                if ((e.metaKey || e.ctrlKey) && !e.altKey) {
                  const shortcut: Record<string, string> = {
                    b: "Bold",
                    i: "Italic",
                    k: "Link",
                  };
                  const option = options.find(
                    (v) => v.name === shortcut[e.key.toLowerCase()],
                  );
                  if (option) {
                    e.preventDefault();
                    snapshot();
                    format(option);
                    return;
                  }
                }
                if (e.key === "Escape") {
                  suggest(undefined);
                  return;
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  snapshot();
                  if (e.metaKey || e.ctrlKey) send();
                  else if (e.shiftKey || !acceptSuggestion()) insert("\n");
                }
              }}
              onPaste={(e) => {
                e.preventDefault();
                snapshot();
                if (e.clipboardData.files.length)
                  add(Array.from(e.clipboardData.files));
                else
                  insert(
                    e.clipboardData
                      .getData("text/plain")
                      .replaceAll("\r\n", "\n"),
                  );
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files.length)
                  add(Array.from(e.dataTransfer.files));
                else insert(e.dataTransfer.getData("text/plain"));
              }}
            />
          </div>
          <div className="m-compose-actions">
            {current.issue && (
              <ComposerIssueFields
                value={current.issue}
                update={(patch) => {
                  const { issue } = shadow.current;
                  if (issue) update({ issue: { ...issue, ...patch } });
                }}
                details={issue}
                showPriority={(body) => show("Priority", body)}
              />
            )}
            {showMirror && (
              /* biome-ignore lint/a11y/useSemanticElements: Preserve the editing host and software keyboard when toggling this row. */
              <button
                className="m-mirror"
                role="checkbox"
                type="button"
                aria-checked={mirror}
                onClick={() => {
                  update({ mirror: !shadow.current.mirror });
                  resume();
                }}
              >
                <span aria-hidden>
                  {mirror && <CheckIcon size={14} strokeWidth={3} />}
                </span>
                <span>Also send to {destination}</span>
              </button>
            )}
            <div className="m-compose-tools">
              <IconButton
                className="m-compose-attach"
                data-apple-trigger={menu.token}
                label="Attach"
                icon={PlusIcon}
                disabled={busy}
                onClick={(e) => {
                  if (menu.token) menu.present(e.currentTarget);
                  else
                    show(
                      "Attach",
                      <Group>
                        {choices.map((v) => (
                          <Row
                            key={v.title}
                            icon={v.icon}
                            label={v.title}
                            onClick={v.run}
                          />
                        ))}
                      </Group>,
                    );
                }}
              />
              {expanded && (
                <>
                  <IconButton
                    icon={TypeIcon}
                    label="Formatting"
                    disabled={busy}
                    aria-pressed={toolbar}
                    aria-expanded={toolbar}
                    onClick={() => {
                      toggleToolbar(!toolbar);
                      resume();
                    }}
                  />
                  {toolbar ? (
                    <>
                      <span aria-hidden className="m-format-divider" />
                      <div
                        className="m-format"
                        role="toolbar"
                        aria-label="Formatting tools"
                      >
                        {options.map((v) => (
                          <IconButton
                            key={v.name}
                            label={v.name}
                            icon={v.icon}
                            disabled={busy}
                            aria-pressed={
                              v.name === "Code block" || v.name === "Link"
                                ? undefined
                                : (v.end ? inline : block) === v.text
                            }
                            onFocus={(event) => revealTool(event.currentTarget)}
                            onClick={(event) => {
                              revealTool(event.currentTarget);
                              format(v);
                            }}
                          />
                        ))}
                      </div>
                    </>
                  ) : (
                    <>
                      <IconButton
                        icon={AtSignIcon}
                        className="m-compose-mention"
                        label="Mention someone"
                        disabled={busy || !channel}
                        onClick={() => {
                          const start = caret.current.start;
                          insert(
                            `${
                              start &&
                              !/\s/.test(shadow.current.body[start - 1] ?? "")
                                ? " "
                                : ""
                            }@`,
                          );
                        }}
                      />
                      {canIssue && (
                        <button
                          type="button"
                          className="m-type"
                          aria-pressed={hasIssue}
                          aria-description={
                            parent
                              ? "Creates a sub-issue of this thread"
                              : project
                                ? `Creates an issue in ${project.name}`
                                : undefined
                          }
                          aria-label="Issue"
                          onClick={toggleIssue}
                        >
                          <ListTodoIcon aria-hidden size={16} strokeWidth={2} />
                          <span>Issue</span>
                        </button>
                      )}
                    </>
                  )}
                  <IconButton
                    className="m-send"
                    icon={edit ? CheckIcon : SendHorizontalIcon}
                    label={
                      edit
                        ? "Save"
                        : hasIssue
                          ? "Send as issue"
                          : mirror
                            ? `Send to thread and ${destination}`
                            : "Send"
                    }
                    disabled={disabled && !uploads.jobs.length}
                    aria-disabled={disabled || !!uploads.jobs.length}
                    aria-description={uploads.blockedWhy}
                    title={uploads.blockedWhy}
                    onClick={confirm}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
