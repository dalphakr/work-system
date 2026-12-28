import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { ChevronRightIcon, UsersRoundIcon } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Channel, refreshChat } from "./api";
import { matchesRecipients } from "./foundation-state";
import {
  type GroupAttempt,
  groupChoices,
  groupRequest,
  groupTitle,
  validGroupName,
} from "./group-choice";
import { isForeground, randomId } from "./native";
import { relativeTime } from "./navigation";
import { Header, Page, Problem, State } from "./ui";
import { useApp, useRead, useScreenState, useTask } from "./workspace";

// Done closes the keyboard. Opening or creating a conversation always
// requires the matching action, even while a name is being composed.
export function finishMessageField(
  event: React.KeyboardEvent<HTMLInputElement>,
) {
  if (
    event.key !== "Enter" ||
    event.nativeEvent.isComposing ||
    event.nativeEvent.keyCode === 229 ||
    event.defaultPrevented
  )
    return;
  event.preventDefault();
  event.currentTarget.blur();
}

export function useGroupMatches(
  ids: string[],
  group: boolean,
  reviewing: boolean,
) {
  const self = useApp().me.member.id;
  // Start the exact read in the picker so a no-match Next can move the
  // keyboard directly to the name field within the iPhone tap gesture.
  const groups = useRead(c.listDirect, { memberIds: [...ids].sort() }, group);
  const directs = useRead(c.listDirect, {}, group && reviewing);
  const matches = useMemo(
    () =>
      groupChoices(
        self,
        ids,
        group && groups.isSuccess ? groups.data : undefined,
        directs.isSuccess ? directs.data : undefined,
      ),
    [
      group,
      groups.isSuccess,
      groups.data,
      directs.isSuccess,
      directs.data,
      ids,
      self,
    ],
  );
  return { groups, matches };
}

function ConversationChoice({
  room,
  self,
  pending,
  opening,
  onOpen,
}: {
  room: Channel;
  self: string;
  pending: boolean;
  opening: boolean;
  onOpen: () => void;
}) {
  const title = groupTitle(room, self);
  const post = room.latestPost;
  const time = post && relativeTime(post.postedAt);
  const by =
    post?.authorCloudAgent && post.authorAgent
      ? `@${post.authorAgent}`
      : post?.mine
        ? "You"
        : post?.authorName;
  const preview = post?.preview.trim()
    ? by
      ? `${by}: ${post.preview}`
      : post.preview
    : undefined;
  return (
    <button
      className="f-row2 a32 group-choice"
      data-title-only={(!preview && !time) || undefined}
      type="button"
      disabled={pending}
      aria-busy={opening || undefined}
      aria-label={[`Open ${title}`, time, preview].filter(Boolean).join(", ")}
      onClick={onOpen}
    >
      <span className="f-avatar group s32">
        <UsersRoundIcon size={18} strokeWidth={1.75} aria-hidden />
      </span>
      <b>{title}</b>
      {preview && <span className="preview">{preview}</span>}
      {time && <time dateTime={post?.postedAt}>{time}</time>}
      <span className="open">
        Open <ChevronRightIcon size={16} aria-hidden />
      </span>
    </button>
  );
}

export function GroupMessage({
  ids,
  names,
  lookup,
  unavailable,
  onEdit,
}: {
  ids: string[];
  names: string[];
  lookup: ReturnType<typeof useGroupMatches>;
  unavailable: boolean;
  onEdit: () => void;
}) {
  const { api, me, root } = useApp();
  const cache = useQueryClient();
  const { groups, matches } = lookup;
  const recipients = JSON.stringify([...ids].sort());
  const [name, setName] = useScreenState(`group-name:${recipients}`, "");
  const [attempt, setAttempt] = useScreenState<GroupAttempt | undefined>(
    "group-attempt",
    undefined,
  );
  const [opening, setOpening] = useState<string>();
  const task = useTask();
  const field = useRef<HTMLInputElement>(null);
  const initial = useRef(true);
  const scroll = useRef<HTMLDivElement>(null);
  const self = me.member.id;
  const ready = !unavailable && !!matches && groups.fetchStatus === "idle";
  const disabled = !ready || task.pending;
  const invalid = !validGroupName(name);
  useLayoutEffect(() => {
    if (!initial.current || !ready) return;
    initial.current = false;
    if (!matches?.length && isForeground()) field.current?.focus();
  }, [matches, ready]);

  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    const size = new ResizeObserver(() => {
      if (field.current === document.activeElement)
        field.current
          ?.closest(".group-name")
          ?.scrollIntoView({ block: "nearest" });
    });
    size.observe(viewport);
    return () => size.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (task.error)
      field.current
        ?.closest(".group-name")
        ?.scrollIntoView({ block: "nearest" });
  }, [task.error]);

  function edit() {
    if (!task.pending) onEdit();
  }
  useLayoutEffect(() => {
    function back(event: Event) {
      event.preventDefault();
      if (!task.pending) onEdit();
    }
    window.addEventListener("reader-back", back);
    return () => window.removeEventListener("reader-back", back);
  }, [task.pending, onEdit]);

  function submit(action: "create" | { open: string }) {
    if (disabled) return;
    const request = groupRequest(matches, action, ids, name, attempt, randomId);
    if (!request) return;
    task.run(async () => {
      setOpening(request.kind === "open" ? request.input.channelId : undefined);
      if (request.kind === "create") setAttempt(request.input);
      const result =
        request.kind === "create"
          ? await api.call(c.createGroup, request.input)
          : await api.call(c.openDirect, request.input);
      void refreshChat(cache);
      if (
        result.id !== request.input.channelId ||
        !matchesRecipients(result, self, ids)
      ) {
        throw new Error(
          "The conversation changed. Check the participants before opening it.",
        );
      }
      if (field.current?.isConnected)
        root("dm", { kind: "channel", id: result.id });
    });
  }

  return (
    <Page
      className="group-message"
      scrollRef={scroll}
      customScroll
      header={<Header title="Group message" onBack={edit} />}
      footer={
        <div className="dock-bar">
          <button
            className="f-btn filled wide"
            type="button"
            aria-busy={task.pending && !opening}
            disabled={disabled || invalid}
            onClick={() => submit("create")}
          >
            Create new group
          </button>
        </div>
      }
    >
      <div className="group-recipients">
        <div>
          <span>To:</span> {names.join(", ")}
        </div>
        <button type="button" disabled={task.pending} onClick={edit}>
          Edit
        </button>
      </div>
      <State query={groups}>
        {!!matches?.length && (
          <section
            className="group-matches"
            aria-labelledby="group-matches-label"
          >
            <div className="f-section">
              <h2 id="group-matches-label">Existing conversations</h2>
            </div>
            {matches.map((room) => (
              <ConversationChoice
                room={room}
                key={room.id}
                self={self}
                pending={disabled}
                opening={task.pending && opening === room.id}
                onOpen={() => submit({ open: room.id })}
              />
            ))}
          </section>
        )}
      </State>
      <div className="group-name f-field">
        <label htmlFor="group-name">
          New group name <span>Optional</span>
        </label>
        <div
          className="f-input m-focus-field"
          data-invalid={invalid || undefined}
        >
          <input
            id="group-name"
            ref={field}
            aria-label="New group name"
            aria-invalid={invalid}
            aria-describedby={invalid ? "group-name-rule" : undefined}
            value={name}
            maxLength={80}
            placeholder="e.g. Release planning"
            enterKeyHint="done"
            onKeyDown={finishMessageField}
            autoComplete="off"
            readOnly={task.pending}
            onChange={(event) => {
              setName(event.currentTarget.value);
              if (task.error) task.reset();
            }}
          />
        </div>
        {invalid && (
          <span className="sr-only" id="group-name-rule">
            Group names can’t include # or line breaks.
          </span>
        )}
        <Problem error={task.error} />
      </div>
    </Page>
  );
}
