import { fileMentionTokens } from "@work-system/markdown/file-mentions";
import { accountCommands } from "@work-system/protocol/account";
import {
  conversationCommands as c,
  type SelectedFileMention,
} from "@work-system/protocol/conversations";
import { projectCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import {
  AtSignIcon,
  AudioLinesIcon,
  BoldIcon,
  CameraIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CodeIcon,
  FileTextIcon,
  FolderClosedIcon,
  FolderIcon,
  Heading2Icon,
  ImagesIcon,
  ItalicIcon,
  LinkIcon,
  ListChecksIcon,
  ListIcon,
  ListOrderedIcon,
  ListTodoIcon,
  LockKeyholeIcon,
  MicIcon,
  PencilIcon,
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
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type Channel, type Thread, unavailable } from "./api";
import { Deliveries, useDelivery } from "./composer-delivery";
import {
  editorMark,
  paintEditor,
  readEditor,
  selectEditor,
} from "./composer-editor";
import { finishFileTap } from "./composer-file-lines";
import { ComposerIssueFields } from "./composer-issue";
import {
  formatSlots,
  revealSuggestion,
  revealTool,
  useComposerLayout,
} from "./composer-layout";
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
import { inPickerOrder } from "./composer-uploads-state";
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
import { withFailureTitle } from "./failure-text";
import { MenuRow } from "./foundation-list";
import { useAppleContext } from "./ios";
import { conversationSafeText } from "./links";
import { type MessageEdits, useEditSave } from "./message-edit";
import { canEdit } from "./message-menu";
import { appleUI, hasCamera, pickFiles, randomId } from "./native";
import { isDirect, nameOf } from "./navigation";
import { restrictDraft, visibleTo } from "./private-threads";
import { firstTableComment } from "./reader-text";
import { canTranscribe } from "./transcription";
import { CaptureStrip, LivePanel } from "./transcription-live";
import { useCapturePhase, useClient } from "./transcription-session";
import { Setup, VoiceClip } from "./transcription-setup";
import { setupTap } from "./transcription-setup-state";
import { Avatar, IconButton, Row, State } from "./ui";
import { useApp, useProjects, useRead } from "./workspace";
import "./composer.css";
import "./private-threads.css";

export { IssueSettings };
export type Sent = (thread: Thread) => void;
type Props = {
  channel?: Channel | null;
  parent?: Thread;
  edit?: Thread;
  edits?: MessageEdits;
  focus?: boolean;
  onSent: Sent;
  cancel?: () => void;
  quote?: string;
  discussion?: Discussion;
  firstSource?: string;
  mentionSource?: string | null;
  canPost?: boolean;
  visiblePosts?: readonly Thread[];
  previousReplyAt?: string;
  onPending?: (privatePost: boolean) => void;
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
  { name: "Heading", text: "## ", icon: Heading2Icon },
];

// Only show whole formatting targets. A swipe or the last control pages the
// strip without moving the caret, the conversation or the send button.
function FormattingRow({ id, children }: { id: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState({ width: 0, overflow: false, end: false });
  useLayoutEffect(() => {
    const strip = ref.current;
    const row = strip?.parentElement;
    if (!strip || !row) return;
    function measure() {
      if (!row || !strip || !row.clientWidth) return;
      const style = getComputedStyle(row);
      const hit = parseFloat(style.getPropertyValue("--m-hit"));
      const room = row.clientWidth - parseFloat(style.paddingLeft);
      const shown = formatSlots(room, hit, strip.childElementCount);
      const width = shown * hit;
      const overflow = shown < strip.childElementCount;
      const end = strip.scrollLeft + width >= strip.scrollWidth - 2;
      setPage((last) =>
        last.width === width && last.overflow === overflow && last.end === end
          ? last
          : { width, overflow, end },
      );
    }
    const size = new ResizeObserver(measure);
    size.observe(row);
    size.observe(strip);
    strip.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      size.disconnect();
      strip.removeEventListener("scroll", measure);
    };
  }, []);
  return (
    <div className="m-format-row" id={id}>
      <div
        ref={ref}
        className="m-format"
        role="toolbar"
        aria-label="Formatting tools"
        style={{ width: page.width || undefined }}
      >
        {children}
      </div>
      {page.overflow && (
        <IconButton
          className="m-format-next"
          icon={page.end ? ChevronLeftIcon : ChevronRightIcon}
          label={
            page.end
              ? "Back to first formatting tools"
              : "More formatting tools"
          }
          onClick={() => {
            const strip = ref.current;
            if (!strip) return;
            strip.scrollTo({
              left: page.end ? 0 : strip.scrollLeft + strip.clientWidth,
              behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
                ? "instant"
                : "smooth",
            });
          }}
        />
      )}
    </div>
  );
}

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
        !visibleTo(parent, me.member.id) ||
        parent.channelId !== channel?.id)) ||
    (edit && (edit.channelId !== channel?.id || !canEdit(edit, me.member.id)))
  )
    return null;
  const target =
    discussion && !parent ? JSON.stringify(discussion) : channel?.id;
  if (!target) return null;
  const place = draftKey(api.origin, me, target, parent?.id);
  if (edit)
    return props.cancel ? (
      <EditSession
        key={edit.id}
        channel={channel}
        edit={edit}
        onSent={props.onSent}
        cancel={props.cancel}
      />
    ) : null;
  const { edits } = props;
  return (
    <>
      <NewMessage
        key={place}
        {...props}
        discussion={discussion}
        place={place}
      />
      {edits?.drafts.map((post) => (
        <EditSession
          key={post.id}
          channel={channel}
          edit={post}
          edits={edits}
          onSent={() => edits.finish(post, true)}
          cancel={() => edits.finish(post, false)}
        />
      ))}
      {edits && (
        <span className="m-edit-announcement" role="status" aria-atomic="true">
          {edits.saved && "Changes saved"}
        </span>
      )}
    </>
  );
}

// Keep the draft, caret and upload controllers alive across mode switches.
// Only the selected session mounts a card, keyboard listeners or toolbar.
function useDraftSession(
  place: string | undefined,
  edit?: Thread,
  inherited = false,
) {
  const { api } = useApp();
  const [current, set] = useState<Draft>(() =>
    place
      ? restrictDraft(loadDraft(place), inherited)
      : draft.parse({ body: edit?.body, mentions: edit?.file_mentions }),
  );
  const shadow = useRef(current);
  const savedIssue = useRef<Draft["issue"]>(undefined);
  const caret = useRef<Caret>({
    start: current.body.length,
    end: current.body.length,
  });
  const [saveProblem, setSaveProblem] = useState(false);
  const uploads = useUploads(place, (file, preceding) =>
    update({ files: inPickerOrder(shadow.current.files, file, preceding) }),
  );
  function update(patch: Partial<Draft>) {
    if (api.lifetime.signal.aborted) return;
    const next = restrictDraft(
      { ...shadow.current, ...patch, id: undefined },
      inherited,
    );
    shadow.current = next;
    set(next);
    if (place) setSaveProblem(!saveDraft(place, next));
  }
  return {
    current,
    set,
    shadow,
    savedIssue,
    caret,
    saveProblem,
    setSaveProblem,
    uploads,
    update,
  };
}

function NewMessage(props: Props & { place: string }) {
  const { place, parent, discussion, onSent, visiblePosts, edits } = props;
  const session = useDraftSession(place, undefined, !!parent?.isPrivate);
  const inherited = useRef(!!parent?.isPrivate);
  useLayoutEffect(() => {
    const wasPrivate = inherited.current;
    inherited.current = !!parent?.isPrivate;
    if (!wasPrivate || inherited.current) return;
    const value = session.shadow.current;
    // A real draft keeps the inherited audience even when the parent
    // changes. A newly empty composer can resume the public default.
    if (
      !value.body &&
      !value.files.length &&
      !value.issue &&
      !session.uploads.jobs.length
    )
      session.update({ isPrivate: false, mirror: false });
  }, [parent?.isPrivate, session]);
  const delivery = useDelivery(
    place,
    parent ? undefined : discussion,
    onSent,
    visiblePosts,
  );
  const writeFailed = useSyncExternalStore(watchStorage, () =>
    hasStorageError(place),
  );
  // A Reply deep link focuses once. Restoring the suspended draft must
  // not reopen the keyboard after saving or cancelling an edit.
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (edits?.editing) opened.current = true;
  }, [edits?.editing]);
  return (
    <>
      <Deliveries
        items={delivery.items}
        place={place}
        retry={delivery.retry}
        previousReplyAt={props.previousReplyAt}
        visiblePosts={visiblePosts}
      />
      {!edits?.editing && (
        <WritingArea
          {...props}
          focus={!opened.current && props.focus}
          session={session}
          delivery={delivery}
          writeFailed={writeFailed}
        />
      )}
    </>
  );
}

function EditSession(
  props: Pick<Props, "channel" | "edits" | "onSent"> & {
    edit: Thread;
    cancel: () => void;
  },
) {
  const { edit, edits, onSent, cancel } = props;
  // A child feed entry belongs to its source channel, including for the
  // mention picker and posting grant. Never use the parent channel's grant.
  const child = edit.channelId !== props.channel?.id;
  const source = useRead(c.getChannel, { channelId: edit.channelId }, child);
  const channel = child ? source.data : props.channel;
  const denied =
    (child && unavailable(source.error)) ||
    (channel && (channel.archived || !channel.canPost));
  useLayoutEffect(() => {
    if (denied) cancel();
  }, [denied, cancel]);
  const session = useDraftSession(undefined, edit);
  const task = useEditSave(edit, onSent, cancel);
  if (denied || task.revoked || (edits && edit.id !== edits.editing))
    return null;
  if (!channel) return <State query={source} />;
  if (!edits && !task.detail.data) return <State query={task.detail} />;
  return (
    <WritingArea {...props} channel={channel} session={session} task={task} />
  );
}

// Before a channel exists, only a reader-authorized parent can scope the
// channel directory. Never use its posting grant or its Agent permissions.
function FirstMentions({
  target,
  source,
  term,
  insert,
}: {
  target: Discussion;
  source?: string | null;
  term: string;
  insert: (text: string) => void;
}) {
  const people = useRead(c.mentionable, { channelId: source ?? "" }, !!source);
  const file = target.kind === "file";
  const project = useRead(
    projectCommands.get,
    { projectId: file ? target.file.projectId : "" },
    !source && file,
    "files",
  );
  const db = useRead(
    rdbCommands.get,
    { rdbId: file ? "" : target.data.rdb },
    !source && !file,
    "data",
  );
  const scope = file ? project : db;
  const directory = useRead(
    accountCommands.listMembers,
    { status: "active" },
    !source && scope.isSuccess && (file || scope.data.visibility === "public"),
    "members",
  );
  const privateDb = !file && db.isSuccess && db.data.visibility === "private";
  // A private table may not have a discussion channel until the first send.
  // Its member list is scoped by the database, not the workspace directory.
  const roster = useRead(
    rdbCommands.listMembers,
    { rdbId: file ? "" : target.data.rdb },
    !source && privateDb,
    "data",
  );
  const query = source
    ? people
    : !scope.isSuccess
      ? scope
      : privateDb
        ? roster
        : directory;
  const candidates = source
    ? people.data
    : privateDb
      ? roster.data?.members
      : directory.data?.members.filter(
          (person) =>
            person.active &&
            (!file ||
              project.data?.visibility === "public" ||
              project.data?.members.some((m) => m.userId === person.id)),
        );
  const needle = term.normalize().toLocaleLowerCase();
  const personLabel = (person: { name: string; email?: string | null }) =>
    person.email ? `${person.name}, ${person.email}` : person.name;
  const matches = candidates?.filter((person) =>
    personLabel(person).normalize().toLocaleLowerCase().includes(needle),
  );
  return (
    <section className="m-suggestions m-mentions" aria-label="Mentions">
      <State query={query}>
        {matches?.length ? (
          <div className="m-mention-people">
            {matches.length > 1 && <h3>People</h3>}
            {matches.map((person) => (
              <Row
                key={person.id}
                label={person.name}
                aria-label={personLabel(person)}
                prefix={<Avatar name={person.name} size={40} />}
                onClick={() =>
                  insert(
                    `[@${escapeText(person.name)}](member://${person.id}) `,
                  )
                }
              />
            ))}
          </div>
        ) : (
          <p>No matches</p>
        )}
      </State>
    </section>
  );
}

function WritingArea({
  channel,
  parent,
  edit,
  focus,
  cancel,
  quote,
  discussion,
  firstSource,
  mentionSource,
  onPending,
  underPullRequest,
  session,
  delivery,
  writeFailed,
  task,
}: Props & {
  session: ReturnType<typeof useDraftSession>;
  delivery?: ReturnType<typeof useDelivery>;
  writeFailed?: boolean;
  task?: ReturnType<typeof useEditSave>;
}) {
  const ui = useApp();
  const { api, me } = ui;
  const projects = useProjects();
  const origin = api.origin;
  const {
    current,
    set,
    shadow,
    savedIssue,
    caret,
    saveProblem,
    setSaveProblem,
    uploads,
    update,
  } = session;
  const [writing, setWriting] = useState(!!focus || !!edit);
  const formatId = useId();
  const heldId = useId();
  const blockedId = useId();
  const [toolbar, toggleToolbar] = useState(false);
  const [inline, setInline] = useState("");
  const [block, setBlock] = useState("");
  const [composing, ime] = useState(false);
  const marked = useRef(false);
  const nextStyle = useRef<
    { at: number; before: string; prefix: string; suffix: string } | undefined
  >(undefined);
  const input = useRef<HTMLDivElement>(null),
    chooser = useRef<HTMLInputElement>(null);
  const transcriptionButton = useRef<HTMLButtonElement>(null);
  const live = useRef(true);
  const queryEnd = useRef(0);
  const [query, suggest] = useState<string>();
  // Some Android keyboards mark an already committed word for suggestions
  // without changing it. Keep that existing mention available until either
  // the text changes or the composition finishes. Never search marked text.
  const trigger =
    writing && (!composing || query?.startsWith("@")) ? query : undefined;
  const held = useRef(false);
  const direct = channel && isDirect(channel);
  const project = projects.data?.projects.find(
    (p) => p.id === channel?.projectId,
  );
  const destination = channel
    ? direct
      ? nameOf(channel, me.member.id)
      : `# ${channel.name}`
    : "";
  const firstComment =
    firstSource && discussion && !edit && !parent
      ? (firstTableComment(discussion) ?? `Comment on ${firstSource}`)
      : undefined;
  const label = edit
    ? "Edit message"
    : parent
      ? "Reply…"
      : discussion
        ? (firstComment ?? "Comment…")
        : `Message ${project ? `${project.name} > ` : ""}${destination}`;
  const client = useClient();
  const phase = useCapturePhase(channel?.id);
  const available = useSyncExternalStore(client.subscribe, () =>
    ["idle", "error"].includes(client.snapshot().phase),
  );
  const meeting = canTranscribe(channel, !!(edit || parent || discussion));
  const recording = meeting && (phase === "recording" || phase === "paused");
  const [message, setMessage] = useState(false);
  const condensed = recording && !message;
  const strip = meeting && ((message && recording) || phase === "requesting");
  useLayoutEffect(() => {
    if (!recording) setMessage(false);
    if (condensed) {
      input.current?.blur();
      setWriting(false);
      suggest(undefined);
    }
  }, [condensed, recording]);
  const hasIssue = !!current.issue;
  const offerTranscription =
    meeting && !underPullRequest && !hasIssue && available;
  const canIssue =
    !!channel?.projectId &&
    channel.type === "project" &&
    !edit &&
    !discussion &&
    !underPullRequest &&
    parent?.type !== "pr" &&
    parent?.parentLocationKind !== "pull-request" &&
    !parent?.dataReviewDiscussion;
  const locked = !!parent?.isPrivate;
  const privatePost = !!(edit?.isPrivate || locked || current.isPrivate);
  const canMirror =
    !locked &&
    !!parent &&
    !edit &&
    !parent.dataReviewDiscussion &&
    !discussion &&
    !!channel &&
    ["workspace", "project", "dm", "group_dm", "self"].includes(channel.type);
  const busy = !!task?.pending;
  const showMirror =
    canMirror &&
    !hasIssue &&
    (current.mirror ||
      !!current.body.trim() ||
      !!current.files.length ||
      !!uploads.jobs.length);
  const expanded =
    strip ||
    writing ||
    (!locked && !!current.isPrivate) ||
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
    if (!el || !active() || busy) return;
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
      if (marked.current) suggest(undefined);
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
  function pickMention(token: string, value: string) {
    const editor = input.current;
    if (!editor || busy || !active()) return;
    const end = queryEnd.current;
    const start = end - token.length;
    const before = shadow.current.body;
    function stillSelected() {
      return (
        active() &&
        start >= 0 &&
        end === caret.current.start &&
        end === caret.current.end &&
        shadow.current.body === before &&
        before.slice(start, end) === token
      );
    }
    if (!stillSelected()) return;
    const accept = () => {
      if (
        !stillSelected() ||
        marked.current ||
        !editor.isConnected ||
        readEditor(editor).body !== before
      )
        return;
      held.current = false;
      replace(value, start, end);
    };
    if (marked.current) {
      // A deliberate tap may finalize the keyboard's marked range. Give the
      // WebView its final input event first and recheck the entire draft.
      editor.blur();
      requestAnimationFrame(accept);
    } else accept();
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
    if ((focus || edit) && !busy) resume();
  }, [focus, edit]);
  useLayoutEffect(() => {
    if (task?.error && !document.querySelector("dialog[open]")) resume();
  }, [task?.error]);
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
    const value = restrictDraft(shadow.current, !!parent?.isPrivate);
    if (!value.body.trim() && (!value.files.length || value.issue)) return;
    if (value.issue && !canIssue) {
      ui.toast("You can’t create an issue here.");
      return;
    }
    const body = messageBody(value);
    if (body.length > 100000) {
      ui.toast("This message is too long.");
      return;
    }
    if (edit) {
      void task?.save(body, value.mentions);
      return;
    }
    if (!delivery) return;
    nextStyle.current = undefined;
    savedIssue.current = undefined;
    const blank = restrictDraft(draft.parse({}), !!parent?.isPrivate);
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
        visibility: value.isPrivate ? "private" : "public",
        ...messageRouting(value, canMirror),
      }),
    );
    toggleToolbar(false);
    if (input.current) paintEditor(input.current, "", origin);
    remember({ start: 0, end: 0 }, "");
    resume();
    onPending?.(!!value.isPrivate);
  }

  // On revocation also discard the link text or search term in a picker
  // opened by this edit. Never close another post's menu or delete dialog.
  const picker = useRef<HTMLSpanElement>(null);
  const latestUI = useRef(ui);
  latestUI.current = ui;
  useLayoutEffect(
    () => () => {
      if (picker.current?.isConnected) latestUI.current.close();
    },
    [],
  );
  function show(title: string, children: ReactNode, large = false) {
    const el = input.current;
    if (!el || !active()) return;
    const refocus = writing;
    const before = el.closest("dialog");
    const body = edit ? (
      <>
        <span hidden ref={picker} />
        {children}
      </>
    ) : (
      children
    );
    ui.show(title, body, { large, nested: !!before });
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
        projectId={
          channel?.projectId ??
          (discussion?.kind === "file" ? discussion.file.projectId : undefined)
        }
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
      value.files,
      tokens(value.body, origin).filter((v) => v.kind === "attachment").length,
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
      image: "photo.on.rectangle",
      icon: ImagesIcon,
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
      image: "folder",
      icon: FolderIcon,
      run: () => choose("files"),
    },
  ].filter((choice) => choice.image !== "camera" || hasCamera);
  const projectLink = {
    title: "Link a project file",
    image: "doc.text",
    icon: FileTextIcon,
    run: () => showFiles(),
  };
  const audio = [
    {
      title: "Record audio",
      subtitle: "Attach a voice clip to your message",
      image: "mic",
      icon: MicIcon,
      disabled: !available,
      run: () => {
        if (!active() || !available) return;
        const recording = client.recordVoice((file) => {
          if (active()) add([file]);
        });
        ui.show("Record audio", <VoiceClip recording={recording} />);
      },
    },
  ];
  const menu = useAppleContext("Attach", [choices, [projectLink], audio]);
  function openTranscription(event: React.MouseEvent<HTMLButtonElement>) {
    const editor = input.current;
    if (!editor || !channel || !offerTranscription || !active()) return;
    const editing = writing || editor === document.activeElement;
    snapshot();
    // Let the WebView finish any marked text in the existing editing host.
    // Neither the draft nor the uploads are rebuilt when the sheet closes.
    editor.blur();
    function restore() {
      if (
        !active() ||
        !editor?.isConnected ||
        document.querySelector("dialog[open]")
      )
        return;
      if (editing) resume();
      else transcriptionButton.current?.focus({ preventScroll: true });
    }
    client.resetError();
    ui.show(
      "Transcribe conversation",
      <Setup
        channel={channel}
        privateDraft={!!shadow.current.isPrivate}
        openingTap={setupTap(event.nativeEvent)}
        onDismiss={restore}
      />,
    );
  }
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
        privatePost={privatePost}
        projectId={channel?.projectId ?? undefined}
        apply={(value) => {
          savedIssue.current = value;
          update({ issue: value });
          close();
        }}
      />,
    );
  }
  function formatFromToolbar(option: (typeof options)[number]) {
    if (!marked.current) return format(option);
    const editor = input.current;
    if (!editor || busy || !active()) return;
    // Android can mark an existing word again just to suggest corrections.
    // A toolbar tap commits that range. Blur can move the caret to the end,
    // so reuse the tapped range only for the exact text we saw on the tap.
    const { body, caret: selection } = readEditor(editor);
    if (!selection || body !== shadow.current.body) return;
    const apply = () => {
      if (
        marked.current ||
        !active() ||
        input.current !== editor ||
        shadow.current.body !== body ||
        (document.activeElement !== document.body &&
          document.activeElement !== editor)
      )
        return;
      caret.current = selection;
      format(option);
    };
    editor.blur();
    if (marked.current) requestAnimationFrame(apply);
    else apply();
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
              conversationSafeText(
                "[" +
                  escapeText(label) +
                  "](" +
                  url.replaceAll("(", "%28").replaceAll(")", "%29") +
                  ")",
                origin,
              ),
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
  const mirror = !privatePost && canMirror && !hasIssue && current.mirror;
  const heldMirror = !privatePost && canMirror && hasIssue && current.mirror;
  const labelledSave = !!edit && appleUI;
  const SubmitIcon = edit ? CheckIcon : SendHorizontalIcon;
  function confirm() {
    if (marked.current) {
      input.current?.blur();
      if (marked.current) return;
    }
    send();
  }
  const dock = useRef<HTMLElement>(null);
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
    revealSuggestion(list, next);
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
  const editor = (
    <section
      hidden={condensed}
      ref={dock}
      aria-label={edit ? undefined : label}
      className="m-compose"
      data-edit={edit?.id}
      data-expanded={expanded || undefined}
      data-issue={hasIssue || undefined}
      data-transcribe={offerTranscription || undefined}
      onPointerDownCapture={(e) => {
        if (!(e.target instanceof Element) || !e.isPrimary || e.button !== 0)
          return;
        if (
          e.target.matches(
            ".m-compose, .m-compose-card, .m-compose-main, .m-compose-tools, .m-tool-line, .m-compose-actions",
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
      {task?.error && (
        <div className="m-edit-notice">
          <CircleAlertIcon size={16} aria-hidden />
          <span role="alert">
            {withFailureTitle("Couldn't save changes.", task.error)}
          </span>
          <button type="button" disabled={disabled} onClick={confirm}>
            Try again
          </button>
        </div>
      )}
      {trigger?.startsWith("@") && firstComment && discussion && !channel && (
        <FirstMentions
          target={discussion}
          source={mentionSource}
          term={trigger.slice(1)}
          insert={(value) => pickMention(trigger, value)}
        />
      )}
      {trigger?.startsWith("@") && channel && (
        <Mentions
          privatePost={privatePost}
          channel={channel}
          parent={parent?.id ?? edit?.parentThreadId ?? undefined}
          term={trigger.slice(1)}
          insert={(value) => pickMention(trigger, value)}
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
        {strip && channel && (
          <CaptureStrip
            destination={{ channel, project: project?.name }}
            showLive={() => setMessage(false)}
          />
        )}
        {edit && (
          <div className="m-compose-info">
            <PencilIcon size={14} aria-hidden />
            <span>Editing message</span>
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
            aria-description={
              privatePost ? "Only you can see this message." : undefined
            }
            aria-readonly={busy}
            aria-placeholder={label}
            tabIndex={0}
            contentEditable={!busy}
            suppressContentEditableWarning
            data-placeholder={!current.body && !composing ? label : undefined}
            data-short-placeholder={
              firstComment
                ? "Comment"
                : offerTranscription && !expanded
                  ? "Message"
                  : !edit && !parent && !discussion && project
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
            onPointerUp={(e) => {
              if (
                e.pointerType !== "touch" ||
                !e.isPrimary ||
                ui.api.platform !== "android"
              )
                return;
              const editor = e.currentTarget;
              requestAnimationFrame(() => {
                if (editor === document.activeElement && !marked.current)
                  finishFileTap(editor);
              });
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
              if (offerTranscription && e.key === "Tab") snapshot();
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
                if (edit) {
                  e.preventDefault();
                  if (!trigger && !busy) cancel?.();
                }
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
                  conversationSafeText(
                    e.clipboardData
                      .getData("text/plain")
                      .replaceAll("\r\n", "\n"),
                    origin,
                  ),
                );
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (e.dataTransfer.files.length)
                add(Array.from(e.dataTransfer.files));
              else
                insert(
                  conversationSafeText(
                    e.dataTransfer.getData("text/plain"),
                    origin,
                  ),
                );
            }}
          />
          {offerTranscription && (
            <button
              type="button"
              className="m-transcribe"
              ref={transcriptionButton}
              aria-label="Transcribe"
              aria-haspopup="dialog"
              onKeyDown={(event) => {
                if (event.repeat || event.nativeEvent.isComposing)
                  event.preventDefault();
              }}
              onClick={(event) => {
                if (event.detail <= 1) openTranscription(event);
              }}
            >
              <AudioLinesIcon size={20} strokeWidth={1.8} aria-hidden />
              {!expanded && <span>Transcribe</span>}
            </button>
          )}
          {!expanded && locked && (
            <span className="fixed-scope">
              <LockKeyholeIcon size={14} aria-hidden />
              Only you
            </span>
          )}
        </div>
        <div className="m-compose-actions">
          {current.issue && (
            <ComposerIssueFields
              value={current.issue}
              update={(patch) => {
                const { issue } = shadow.current;
                if (issue) update({ issue: { ...issue, ...patch } });
              }}
              held={heldMirror ? { id: heldId, destination } : undefined}
              details={issue}
              showPriority={(body) => show("Priority", body)}
            />
          )}
          {showMirror && privatePost && (
            <div className="private-explain" role="status">
              <LockKeyholeIcon size={15} aria-hidden />
              Only you can see this reply.
            </div>
          )}
          {showMirror && !privatePost && (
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
            {expanded && toolbar && (
              <FormattingRow id={formatId}>
                {options.map((v) => (
                  <IconButton
                    key={v.name}
                    label={v.name}
                    icon={v.icon}
                    className={
                      v.icon === Heading2Icon ? "m-format-heading" : undefined
                    }
                    disabled={busy}
                    aria-pressed={
                      v.name === "Code block" || v.name === "Link"
                        ? undefined
                        : (v.end ? inline : block) === v.text
                    }
                    onFocus={(event) => revealTool(event.currentTarget)}
                    onClick={(event) => {
                      revealTool(event.currentTarget);
                      formatFromToolbar(v);
                    }}
                  />
                ))}
              </FormattingRow>
            )}
            <div className="m-tool-line">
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
                      <div
                        className={
                          meeting
                            ? "tx-attachment"
                            : edit
                              ? undefined
                              : "f-context-actions"
                        }
                      >
                        {meeting && (
                          <div className="tx-attach-label" aria-hidden="true">
                            Attach
                          </div>
                        )}
                        {choices.map((v) => (
                          <MenuRow
                            key={v.title}
                            icon={v.icon}
                            label={v.title}
                            action={v.run}
                          />
                        ))}
                        {!meeting && <div className="f-menu-sep" />}
                        <MenuRow
                          icon={projectLink.icon}
                          label={projectLink.title}
                          action={projectLink.run}
                        />
                        <div className="f-menu-sep" />
                        {audio.map(
                          ({ title, subtitle, icon: Icon, disabled, run }) => (
                            <button
                              type="button"
                              className="f-menu-row tx-attach"
                              key={title}
                              disabled={disabled}
                              onClick={run}
                            >
                              <Icon size={20} aria-hidden strokeWidth={1.75} />
                              <span>
                                {title}
                                <small>{subtitle}</small>
                              </span>
                            </button>
                          ),
                        )}
                      </div>,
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
                    aria-controls={toolbar ? formatId : undefined}
                    onClick={() => {
                      toggleToolbar(!toolbar);
                      resume();
                    }}
                  />
                  <IconButton
                    icon={AtSignIcon}
                    className="m-compose-mention"
                    label="Mention someone"
                    disabled={busy || (!channel && !firstComment)}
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
                  {!edit &&
                    (locked ? (
                      <span
                        className="fixed-scope"
                        role="note"
                        aria-label="Only you. Replies to a private thread are always private."
                      >
                        <LockKeyholeIcon size={15} aria-hidden />
                        Only you
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="private-toggle"
                        aria-pressed={privatePost}
                        aria-label="Private"
                        title="Only you can see this message"
                        aria-description="Only you can see a private message."
                        onClick={() => {
                          update({
                            isPrivate: !shadow.current.isPrivate,
                            mirror: false,
                          });
                        }}
                      >
                        <span>
                          {privatePost ? (
                            <CheckIcon
                              size={16}
                              strokeWidth={2.25}
                              aria-hidden
                            />
                          ) : (
                            <LockKeyholeIcon size={16} aria-hidden />
                          )}
                          Private
                        </span>
                      </button>
                    ))}
                  <button
                    type="button"
                    className={
                      labelledSave
                        ? "m-icon m-send m-save-label"
                        : "m-icon m-send"
                    }
                    aria-label={
                      edit
                        ? "Save"
                        : privatePost
                          ? hasIssue
                            ? "Send as private issue"
                            : "Send privately"
                          : hasIssue
                            ? "Send as issue"
                            : mirror
                              ? `Send to thread and ${destination}`
                              : "Send"
                    }
                    disabled={disabled && !uploads.jobs.length}
                    aria-disabled={disabled || !!uploads.jobs.length}
                    aria-describedby={
                      heldMirror
                        ? uploads.blockedWhy
                          ? `${heldId} ${blockedId}`
                          : heldId
                        : undefined
                    }
                    aria-description={uploads.blockedWhy}
                    title={uploads.blockedWhy}
                    onClick={confirm}
                  >
                    {labelledSave ? (
                      "Save"
                    ) : (
                      <SubmitIcon aria-hidden size={20} strokeWidth={1.75} />
                    )}
                  </button>
                  {heldMirror && uploads.blockedWhy && (
                    <span hidden id={blockedId}>
                      {uploads.blockedWhy}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
  return (
    <>
      {condensed && channel && (
        <LivePanel
          channel={channel}
          project={project?.name}
          hasDraft={
            !!current.body ||
            !!current.files.length ||
            hasIssue ||
            !!uploads.jobs.length
          }
          write={() => {
            setMessage(true);
            requestAnimationFrame(resume);
          }}
        />
      )}
      {editor}
    </>
  );
}
