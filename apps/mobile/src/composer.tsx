import { useQueryClient } from "@tanstack/react-query";
import { fileMentionTokens } from "@work-system/markdown/file-mentions";
import {
  conversationCommands as c,
  type SelectedFileMention,
} from "@work-system/protocol/conversations";
import {
  fileCommands,
  githubCommands,
  issuePriority,
  issueStatus,
  type Project,
} from "@work-system/protocol/projects";
import {
  AtSignIcon,
  BoldIcon,
  CameraIcon,
  CheckIcon,
  CodeIcon,
  FileIcon,
  FolderClosedIcon,
  HashIcon,
  ImageIcon,
  ItalicIcon,
  ListChecksIcon,
  ListTodoIcon,
  MessageCircleIcon,
  PaperclipIcon,
  PlusIcon,
  QuoteIcon,
  RotateCwIcon,
  SendHorizontalIcon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Channel, messageOf, refreshChat, type Thread } from "./api";
import {
  type Draft,
  draft,
  draftKey,
  loadDraft,
  reconcileFiles,
  saveDraft,
} from "./drafts";
import { useAppleContext } from "./ios";
import { randomId } from "./native";
import { isDirect, nameOf } from "./navigation";
import { escapeLabel, type Upload, upload } from "./transfer";
import {
  Filter,
  Group,
  IconButton,
  Problem,
  Row,
  State,
  useDebounced,
} from "./ui";
import { useApp, useProjects, useRead, useTask } from "./workspace";
import "./composer.css";

type Change = { start: number; end: number };
const options = [
  { name: "Bold", text: "**", end: "**", icon: BoldIcon },
  { name: "Italic", text: "_", end: "_", icon: ItalicIcon },
  { name: "Code", text: "\x60", end: "\x60", icon: CodeIcon },
  {
    name: "Code block",
    text: "\x60\x60\x60\n",
    end: "\n\x60\x60\x60",
    icon: CodeIcon,
  },
  { name: "Checklist", text: "- [ ] ", icon: ListChecksIcon },
  { name: "Quote", text: "> ", icon: QuoteIcon },
  { name: "Heading", text: "## ", icon: TypeIcon },
];
function Mentions({
  channelId,
  parent,
  term,
  insert,
}: {
  channelId: string;
  parent?: string;
  term: string;
  insert: (text: string) => void;
}) {
  const input = { channelId, threadId: parent };
  const members = useRead(c.mentionable, input);
  const agents = useRead(c.mentionableAgents, input);
  const lookup = useDebounced(term);
  const teams = useRead(githubCommands.teams, { query: lookup }, !!lookup);
  const names = members.data?.filter((p) =>
    `${p.name} ${p.email}`.toLowerCase().includes(term.toLowerCase()),
  );
  const available = agents.data?.filter(
    (a) =>
      a.status === "connected" &&
      a.alias.toLowerCase().includes(term.toLowerCase()),
  );
  return (
    <section className="m-suggestions" aria-label="Mentions">
      {names?.slice(0, 30).map((p) => (
        <Row
          key={p.id}
          label={p.name}
          detail={p.email}
          onClick={() => insert(`[@${escapeLabel(p.name)}](member://${p.id}) `)}
        />
      ))}
      {available?.map((p) => (
        <Row
          key={p.id}
          label={`@${p.alias}`}
          trail={<small>Cloud agent</small>}
          onClick={() => insert(`[@${escapeLabel(p.alias)}](agent://${p.id}) `)}
        />
      ))}
      {teams.data?.teams.map((team) => (
        <Row
          key={`${team.organization}/${team.slug}`}
          label={`${team.organization}/${team.slug}`}
          trail={<small>Team</small>}
          onClick={() => insert(`@${team.organization}/${team.slug} `)}
        />
      ))}
      {members.isSuccess &&
        !names?.length &&
        !available?.length &&
        !teams.data?.teams.length && <small>No matches</small>}
      <Problem error={members.error} retry={members.refetch} />
    </section>
  );
}

function FilePicker({
  projectId,
  term = "",
  select,
}: {
  projectId?: string;
  term?: string;
  select: (p: Project, path: string) => void;
}) {
  const projects = useProjects();
  const [id, pick] = useState(projectId);
  const [filter, setFilter] = useState(term);
  const project = projects.data?.projects.find((p) => p.id === id);
  const files = useRead(
    fileCommands.listTree,
    { projectId: id ?? "" },
    !!id,
    "files",
  );
  if (!project)
    return (
      <Group>
        <State
          query={projects}
          empty={!projects.data?.projects.length && "No joined projects yet."}
        >
          {projects.data?.projects.map((p) => (
            <Row
              key={p.id}
              label={p.name}
              icon={FolderClosedIcon}
              onClick={() => pick(p.id)}
              arrow
            />
          ))}
        </State>
      </Group>
    );
  const choices = files.data?.paths
    .filter((path) => path.toLowerCase().includes(filter.toLowerCase()))
    .slice(0, 100);
  return (
    <>
      <Filter value={filter} onChange={setFilter} placeholder="Find a file" />
      <Group
        title={project.name}
        action={
          <button type="button" onClick={() => pick(undefined)}>
            Change project
          </button>
        }
      >
        <State query={files} empty={!choices?.length && "No matching files."}>
          {choices?.map((path) => (
            <Row
              key={path}
              icon={FileIcon}
              label={path.split("/").at(-1)}
              detail={path}
              onClick={() => select(project, path)}
            />
          ))}
        </State>
      </Group>
    </>
  );
}

export function IssueSettings({
  initial,
  apply,
  action = "Done",
}: {
  action?: string;
  initial?: Draft["issue"];
  apply: (issue: Draft["issue"]) => void;
}) {
  const [value, set] = useState<NonNullable<Draft["issue"]>>(
    initial ?? { status: "todo", priority: "none", dueDate: null },
  );
  return (
    <div className="m-form">
      <label>
        Issue title (optional)
        <input
          value={value.title ?? ""}
          placeholder="Use the first line"
          maxLength={100}
          onChange={(e) =>
            set({ ...value, title: e.target.value || undefined })
          }
        />
      </label>
      <label>
        Status
        <select
          value={value.status}
          onChange={(e) =>
            set({ ...value, status: issueStatus.parse(e.target.value) })
          }
        >
          {issueStatus.options.map((s) => (
            <option key={s} value={s}>
              {s.replaceAll("_", " ")}
            </option>
          ))}
        </select>
      </label>
      <label>
        Priority
        <select
          value={value.priority}
          onChange={(e) =>
            set({ ...value, priority: issuePriority.parse(e.target.value) })
          }
        >
          {issuePriority.options.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </label>
      <label>
        Due date
        <input
          type="date"
          value={value.dueDate ?? ""}
          onChange={(e) => set({ ...value, dueDate: e.target.value || null })}
        />
      </label>
      <div className="m-footer-actions">
        {initial && (
          <button
            type="button"
            className="m-ghost"
            onClick={() => apply(undefined)}
          >
            Remove issue
          </button>
        )}
        <button
          type="button"
          className="m-primary"
          onClick={() => apply(value)}
        >
          {action}
        </button>
      </div>
    </div>
  );
}

export type Sent = (thread: Thread) => void;
export function Composer({
  channel,
  parent,
  edit,
  focus = false,
  onSent,
  cancel,
}: {
  channel: Channel;
  parent?: Thread;
  edit?: Thread;
  focus?: boolean;
  onSent: Sent;
  cancel?: () => void;
}) {
  const ui = useApp(),
    cache = useQueryClient(),
    task = useTask();
  const key = draftKey(ui.api.origin, ui.me, channel.id, parent?.id);
  const [current, set] = useState<Draft>(() =>
    edit
      ? draft.parse({ body: edit.body, mentions: edit.file_mentions })
      : loadDraft(key),
  );
  const shadow = useRef(current);
  const [writing, setWriting] = useState(focus || !!edit);
  const [toolbar, toggleToolbar] = useState(false);
  const [caret, setCaret] = useState({
    start: current.body.length,
    end: current.body.length,
  });
  const [composing, ime] = useState(false);
  const [saveProblem, setSaveProblem] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null),
    chooser = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const transfers = useRef(new Map<string, AbortController>());
  const alive = useRef(true);
  const hasIssue = !!current.issue;
  const canIssue = !!channel.projectId && channel.type === "project" && !edit;
  function update(patch: Partial<Draft>, keepId = false) {
    const next = { ...shadow.current, ...patch };
    if (!keepId) next.id = undefined;
    shadow.current = next;
    set(next);
    if (!edit) setSaveProblem(!saveDraft(key, next));
  }
  const busy = task.pending;
  const label = parent
    ? "Reply…"
    : isDirect(channel)
      ? `Message ${nameOf(channel, ui.me.member.id)}`
      : `Message #${channel.name}`;
  const trigger =
    !composing && writing && caret.start === caret.end
      ? /(?:^|\s)(@[^\s@]*|\[\[[^\]\n]*|\/[^\s/]*)$/u.exec(
          current.body.slice(0, caret.start),
        )?.[1]
      : undefined;

  useEffect(() => {
    alive.current = true;
    const active = transfers.current;
    return () => {
      alive.current = false;
      for (const abort of active.values()) abort.abort();
    };
  }, []);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(146, Math.max(42, el.scrollHeight))}px`;
  }, [current.body, writing]);
  useEffect(() => {
    if (focus || edit) input.current?.focus();
  }, [focus, edit]);
  function change(
    body: string,
    range: Change,
    added?: { projectId: string; path: string; at: number },
  ) {
    const old = shadow.current;
    const mentions = reconcileFiles(
      old.body,
      body,
      old.mentions,
      ui.api.origin,
    );
    if (added) {
      const ordinal = fileMentionTokens(body, ui.api.origin).findIndex(
        (token) => token.start >= added.at && token.path === added.path,
      );
      if (ordinal !== -1)
        mentions.push({
          projectId: added.projectId,
          path: added.path,
          ordinal,
        });
    }
    update({ body, mentions });
    setCaret(range);
    task.reset();
  }
  function insert(
    text: string,
    close = "",
    token?: string,
    file?: Pick<SelectedFileMention, "projectId" | "path">,
  ) {
    const from = token ? Math.max(0, caret.start - token.length) : caret.start;
    const before = current.body.slice(0, from);
    const selected = token ? "" : current.body.slice(caret.start, caret.end);
    const body =
      before + text + selected + close + current.body.slice(caret.end);
    const end = before.length + text.length + selected.length;
    if (body.length > 100000) {
      ui.toast("This message is too long.");
      return;
    }
    change(body, { start: end, end }, file ? { ...file, at: from } : undefined);
    ui.close();
    setWriting(true);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(end, end);
    });
  }
  function showFiles(token?: string) {
    ui.show(
      "Link a file",
      <FilePicker
        projectId={channel.projectId ?? undefined}
        term={token?.slice(2)}
        select={(project, path) => {
          const url =
            "/projects/" +
            encodeURIComponent(project.identifier) +
            "/files/" +
            path
              .split("/")
              .map((p) =>
                encodeURIComponent(p)
                  .replaceAll("(", "%28")
                  .replaceAll(")", "%29"),
              )
              .join("/");
          insert(
            "[" +
              escapeLabel(path.split("/").at(-1) ?? path) +
              "](" +
              url +
              ") ",
            "",
            token,
            { projectId: project.id, path },
          );
        }}
      />,
      { large: true },
    );
  }
  function choose(accept: string, camera = false) {
    const picker = chooser.current;
    if (!picker) return;
    ui.close();
    picker.accept = accept;
    if (camera) picker.setAttribute("capture", "environment");
    else picker.removeAttribute("capture");
    picker.multiple = !camera;
    picker.click();
  }
  const attachmentMenu = useAppleContext("Attach", [
    [{ title: "Link a file", image: "folder", run: () => showFiles() }],
    [
      {
        title: "Photo library",
        image: "photo",
        run: () => choose("image/*,video/*"),
      },
      {
        title: "Take photo",
        image: "camera",
        run: () => choose("image/*", true),
      },
      { title: "Choose files", image: "paperclip", run: () => choose("*/*") },
    ],
  ]);
  function attach() {
    ui.show(
      "Attach",
      <Group>
        <Row
          icon={FolderClosedIcon}
          label="Link a file"
          onClick={() => showFiles()}
        />
        <Row
          icon={ImageIcon}
          label="Photo library"
          onClick={() => choose("image/*,video/*")}
        />
        {ui.api.platform === "ios" && (
          <Row
            icon={CameraIcon}
            label="Take photo"
            onClick={() => choose("image/*", true)}
          />
        )}
        <Row
          icon={PaperclipIcon}
          label="Choose files"
          onClick={() => choose("*/*")}
        />
      </Group>,
    );
  }
  async function transfer(job: Upload) {
    const abort = new AbortController();
    transfers.current.set(job.id, abort);
    function progress(partial: Partial<Upload>) {
      if (!abort.signal.aborted)
        setUploads((prev) =>
          prev.map((u) => (u.id === job.id ? { ...u, ...partial } : u)),
        );
    }
    progress({ error: undefined });
    try {
      await upload(ui.api, ui.me, job, abort.signal, (offset) =>
        progress({ offset }),
      );
      if (abort.signal.aborted) return;
      update({
        files: [
          ...shadow.current.files,
          {
            id: job.id,
            name: job.file.name,
            image: /^image\/(png|jpeg|webp|gif)$/.test(job.file.type),
          },
        ],
      });
      setUploads((prev) => prev.filter((u) => u.id !== job.id));
    } catch (e) {
      progress({ error: messageOf(e) });
    } finally {
      transfers.current.delete(job.id);
    }
  }
  function add(files: File[]) {
    const jobs = files.map((file) => ({
      id: randomId(),
      file,
      offset: 0,
      ready: false,
    }));
    setUploads((prev) => [...prev, ...jobs]);
    setWriting(true);
    for (const job of jobs) void transfer(job);
  }
  const disabled =
    busy || !!uploads.length || (!current.body.trim() && !current.files.length);
  function send() {
    if (disabled || composing) return;
    const payload = shadow.current;
    const id = payload.id ?? randomId();
    update({ id }, true);
    const body = [
      payload.body,
      ...payload.files.map(
        (f) =>
          (f.image ? "!" : "") +
          "[" +
          escapeLabel(f.name) +
          "](attachment://" +
          f.id +
          ")",
      ),
    ]
      .filter(Boolean)
      .join("\n\n");
    task.run(async () => {
      const thread = edit
        ? await ui.api.call(c.editThread, {
            threadId: edit.id,
            body,
            file_mentions: payload.mentions,
          })
        : await ui.api.call(c.createThread, {
            id,
            channelId: channel.id,
            parentThreadId: parent?.id,
            body,
            file_mentions: payload.mentions,
            expectedMemberId: ui.me.member.id,
            expectedWorkspaceId: ui.me.workspace.id,
            visibility: "public",
            sendToChannel: !!parent && payload.mirror,
            issue: payload.issue,
          });
      if (!edit && loadDraft(key).id === id) saveDraft(key, draft.parse({}));
      void refreshChat(cache);
      if (!alive.current) return;
      if (shadow.current.id === id) {
        update(draft.parse({}), true);
        setCaret({ start: 0, end: 0 });
        toggleToolbar(false);
      }
      onSent(thread);
    });
  }

  const expanded =
    writing ||
    !!current.body ||
    !!current.files.length ||
    !!uploads.length ||
    !!edit ||
    !!current.issue;
  const canMirror =
    !!parent &&
    !isDirect(channel) &&
    ["workspace", "project"].includes(channel.type);
  return (
    <section
      className="m-compose"
      data-expanded={expanded || undefined}
      aria-label={edit ? "Edit message" : label}
      onBlur={(e) => {
        if (
          !e.currentTarget.contains(e.relatedTarget as Node | null) &&
          !composing
        )
          setWriting(false);
      }}
    >
      <input
        ref={chooser}
        type="file"
        hidden
        multiple
        onChange={(e) => {
          add(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {trigger?.startsWith("@") && (
        <Mentions
          channelId={channel.id}
          parent={parent?.id}
          term={trigger.slice(1)}
          insert={(s) => insert(s, "", trigger)}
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
                label={v.name}
                icon={v.icon}
                onClick={() => insert(v.text, v.end, trigger)}
              />
            ))}
        </div>
      )}
      {trigger?.startsWith("[[") && (
        <div className="m-suggestions">
          <Row
            icon={FolderClosedIcon}
            label={`Find a file ${trigger.slice(2)}`}
            onClick={() => showFiles(trigger)}
          />
        </div>
      )}
      {edit && (
        <div className="m-compose-info">
          Editing message
          <button
            type="button"
            className="m-ghost"
            onClick={cancel}
            disabled={busy}
          >
            Cancel
          </button>
        </div>
      )}
      {expanded && canIssue && (
        <div className="m-compose-mode">
          <IconButton
            label="Thread"
            icon={MessageCircleIcon}
            aria-pressed={!hasIssue}
            onClick={() => update({ issue: undefined })}
          />
          <IconButton
            label="Issue"
            icon={ListTodoIcon}
            aria-pressed={hasIssue}
            onClick={() =>
              ui.show(
                "Issue details",
                <IssueSettings
                  initial={current.issue}
                  apply={(issue) => {
                    update({ issue });
                    ui.close();
                  }}
                />,
              )
            }
          />
          {current.issue && (
            <small>
              {current.issue.title || "Issue"} ·{" "}
              {current.issue.status.replaceAll("_", " ")} ·{" "}
              {current.issue.priority}
            </small>
          )}
        </div>
      )}
      {(!!uploads.length || !!current.files.length) && (
        <div className="m-upload-list">
          {current.files.map((f) => (
            <div key={f.id}>
              <FileIcon size={15} />
              <span>{f.name}</span>
              <IconButton
                icon={XIcon}
                label={`Remove ${f.name}`}
                disabled={busy}
                onClick={() =>
                  update({ files: current.files.filter((v) => v.id !== f.id) })
                }
              />
            </div>
          ))}
          {uploads.map((job) => (
            <div key={job.id}>
              <span>
                {job.file.name}
                <small>
                  {job.error ||
                    `${Math.floor(
                      (job.offset / Math.max(job.file.size, 1)) * 100,
                    )}%`}
                </small>
              </span>
              {job.error && (
                <IconButton
                  icon={RotateCwIcon}
                  label="Retry upload"
                  onClick={() => void transfer(job)}
                />
              )}
              <IconButton
                icon={XIcon}
                label={`Cancel ${job.file.name}`}
                onClick={() => {
                  transfers.current.get(job.id)?.abort();
                  setUploads((v) => v.filter((u) => u.id !== job.id));
                }}
              />
            </div>
          ))}
        </div>
      )}
      <Problem error={task.error} retry={send} />
      {saveProblem && <small>Draft kept for this session only.</small>}
      <div className="m-compose-main">
        <IconButton
          label="Attach"
          icon={PlusIcon}
          onClick={(e) =>
            attachmentMenu.token
              ? attachmentMenu.present(e.currentTarget)
              : attach()
          }
          disabled={busy}
        />
        <textarea
          value={current.body}
          rows={1}
          ref={input}
          aria-label={label}
          placeholder={composing ? "" : label}
          maxLength={100000}
          readOnly={busy}
          onFocus={() => setWriting(true)}
          onCompositionStart={() => ime(true)}
          onCompositionEnd={() => ime(false)}
          onChange={(e) =>
            change(e.currentTarget.value, {
              start: e.currentTarget.selectionStart,
              end: e.currentTarget.selectionEnd,
            })
          }
          onKeyDown={(e) => {
            if (
              !e.nativeEvent.isComposing &&
              (e.metaKey || e.ctrlKey) &&
              e.key === "Enter"
            ) {
              e.preventDefault();
              send();
            }
          }}
          onSelect={(e) =>
            setCaret({
              start: e.currentTarget.selectionStart,
              end: e.currentTarget.selectionEnd,
            })
          }
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              add(Array.from(e.clipboardData.files));
            }
          }}
        />
        {expanded && (
          <>
            <IconButton
              icon={AtSignIcon}
              label="Mention"
              disabled={busy}
              onClick={() =>
                insert(
                  `${
                    caret.start &&
                    !/\s/.test(current.body[caret.start - 1] ?? "")
                      ? " "
                      : ""
                  }@`,
                )
              }
            />
            <IconButton
              icon={TypeIcon}
              label="Formatting"
              disabled={busy}
              aria-pressed={toolbar}
              onClick={() => toggleToolbar(!toolbar)}
            />
            {canMirror && (
              <button
                className="m-mirror"
                type="button"
                aria-pressed={current.mirror}
                aria-label="Send to channel"
                disabled={busy}
                onClick={() => update({ mirror: !current.mirror })}
              >
                {current.mirror ? (
                  <CheckIcon size={16} />
                ) : (
                  <HashIcon size={16} />
                )}
                <span>Send to channel</span>
              </button>
            )}
            <IconButton
              className="m-send"
              icon={edit ? CheckIcon : SendHorizontalIcon}
              label={busy ? "Sending…" : edit ? "Save" : "Send"}
              onClick={send}
              disabled={disabled}
            />
          </>
        )}
      </div>
      {toolbar && expanded && (
        <div className="m-format">
          {options.map((v) => (
            <IconButton
              key={v.name}
              label={v.name}
              icon={v.icon}
              onClick={() => insert(v.text, v.end)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
