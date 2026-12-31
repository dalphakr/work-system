import type {
  Transcript,
  TranscriptTurn,
} from "@work-system/protocol/transcriptions";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DialogDescription,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Input } from "@work-system/ui/components/ui/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { cn } from "@work-system/ui/lib/utils";
import { ThreadStackAvatar } from "@work-system/ui/patterns/thread/thread-parts";
import {
  duration,
  offset,
  postCount,
  unidentified,
  unknownSpeakerName,
} from "@work-system/ui/patterns/transcription/format";
import {
  AudioLines,
  ChevronDown,
  ChevronUp,
  CornerDownRight,
  Search,
  UserRound,
} from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type PostMember, postAuthor } from "../post-author";

interface Details {
  transcript: Transcript;
  started?: string;
  imported?: boolean;
  recorder: string;
  members: readonly PostMember[];
}

export function transcriptMatches(turns: TranscriptTurn[], search: string) {
  const query = search.trim().toLowerCase();
  return query
    ? turns.filter(
        (t) =>
          t.text.toLowerCase().includes(query) ||
          t.speaker.name.toLowerCase().includes(query),
      )
    : [];
}

function highlighted(text: string, query: string) {
  if (!query) return text;
  const match = new RegExp(
    `(${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
    "giu",
  );
  return text.split(match).map((part, i) =>
    i % 2 ? (
      <mark
        className="rounded-[2px] bg-amber-200/70 px-px text-inherit dark:bg-amber-700/60"
        key={i}
      >
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

export type OriginalPosition = { query: string; index: number };

export function Original({
  transcript,
  started,
  imported,
  recorder,
  members,
  initial,
  position: previous,
  jumping,
  error,
  focusSearch,
  durationMs,
  incomplete,
  onIdentify,
  onJump,
}: Details & {
  initial?: string;
  position?: OriginalPosition;
  jumping?: boolean;
  error?: string;
  focusSearch?: boolean;
  durationMs: number;
  incomplete?: boolean;
  onIdentify?: (turn: TranscriptTurn, position: OriginalPosition) => void;
  onJump: (turn: TranscriptTurn) => void;
}) {
  const searchBox = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (focusSearch) searchBox.current?.focus({ preventScroll: true });
  }, [focusSearch]);
  const [search, setSearch] = useState(previous?.query ?? "");
  const [selected, setSelected] = useState(initial);
  const [position, setPosition] = useState(previous?.index ?? 0);
  const selectedRow = useRef<HTMLLIElement>(null);
  const turns = useMemo(
    () => transcript.turns.slice().sort((a, b) => a.startMs - b.startMs),
    [transcript.turns],
  );
  const topics = useMemo(
    () =>
      new Map(
        [...new Set(turns.map((t) => t.topic))].map((topic, i) => [
          topic,
          i + 1,
        ]),
      ),
    [turns],
  );
  const matches = useMemo(
    () => transcriptMatches(turns, search),
    [turns, search],
  );
  const index = matches.length ? position % matches.length : 0;
  const current = selected ?? matches[index]?.id;
  const move = (delta: number) => {
    if (!matches.length) return;
    setPosition((index + matches.length + delta) % matches.length);
    setSelected(undefined);
  };
  useLayoutEffect(() => {
    const row = selectedRow.current;
    const list = row?.parentElement;
    if (!row || !list) return;
    const top = row.offsetTop;
    if (
      top < list.scrollTop ||
      top + row.offsetHeight > list.scrollTop + list.clientHeight
    )
      list.scrollTop = Math.max(
        0,
        top - (list.clientHeight - row.offsetHeight) / 2,
      );
  }, [current]);
  const stamp =
    started &&
    new Date(started).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  return (
    <>
      <div className="pt-4 pr-11 pb-3 pl-4">
        <DialogTitle>Original transcript</DialogTitle>
        <DialogDescription className="mt-0.5 line-clamp-3 wrap-anywhere">
          {transcript.title} · {imported ? "Posted" : "Recorded"} by {recorder}{" "}
          · {stamp && `${stamp} · `}
          {duration(durationMs)}
        </DialogDescription>
      </div>
      <div className="mx-4 mb-2 flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] border border-input pr-1 pl-2.5 text-muted-foreground focus-within:border-ring focus-within:ring-3 focus-within:ring-ring">
        <Search aria-hidden className="size-4 shrink-0" />
        <input
          type="search"
          ref={searchBox}
          data-transcript-search=""
          autoComplete="off"
          aria-label="Search transcript"
          placeholder="Search transcript"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setSelected(undefined);
            setPosition(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              move(event.shiftKey ? -1 : 1);
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-foreground outline-none"
        />
        <span
          className="whitespace-nowrap text-xs tabular-nums"
          aria-live="polite"
        >
          {search.trim() &&
            (matches.length
              ? `${index + 1} of ${matches.length}`
              : "No matches")}
        </span>
        <Button
          aria-label="Previous match"
          size="icon-sm"
          variant="ghost"
          disabled={!matches.length}
          onClick={() => move(-1)}
        >
          <ChevronUp />
        </Button>
        <Button
          aria-label="Next match"
          size="icon-sm"
          variant="ghost"
          disabled={!matches.length}
          onClick={() => move(1)}
        >
          <ChevronDown />
        </Button>
      </div>
      <ol className="relative min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {turns.map((turn) => {
          const active = current === turn.id;
          const voice = turn.speaker;
          const unknown = unidentified(voice);
          const identify = () =>
            onIdentify?.(turn, {
              query: search,
              index: matches.includes(turn) ? matches.indexOf(turn) : index,
            });
          return (
            <li
              key={turn.id}
              ref={active ? selectedRow : null}
              className={cn(
                "grid grid-cols-[52px_minmax(0,1fr)] items-start gap-2 rounded-[10px] px-2 py-2.5",
                active && "bg-muted",
              )}
            >
              <button
                type="button"
                aria-current={active}
                aria-label={`Select ${offset(turn.startMs)}`}
                onClick={() => {
                  setSelected(turn.id);
                  const pos = matches.indexOf(turn);
                  if (pos >= 0) setPosition(pos);
                }}
                className="relative h-6 min-h-6! self-start rounded-md px-1 before:absolute before:inset-x-0 before:-inset-y-2.5 font-mono text-[13px] text-muted-foreground tabular-nums hover:bg-accent hover:text-foreground aria-current:font-medium aria-current:text-foreground"
              >
                {offset(turn.startMs)}
              </button>
              <div className="min-w-0">
                <div className="flex min-h-6 flex-wrap items-center gap-1.5">
                  <span className="flex min-w-0 max-w-full items-center gap-1.5">
                    <ThreadStackAvatar
                      className={
                        active
                          ? "[&_[data-slot=avatar-fallback]]:bg-background"
                          : undefined
                      }
                      person={postAuthor(
                        { authorId: null, speaker: voice },
                        members,
                      )}
                    />
                    <span
                      className="min-w-0 truncate font-medium"
                      title={voice.name}
                    >
                      {highlighted(voice.name, search.trim())}
                    </span>
                  </span>
                  {!voice.memberId && !unknown && (
                    <Badge
                      variant="secondary"
                      className={active ? "bg-background" : undefined}
                    >
                      Guest
                    </Badge>
                  )}
                  <span className="wrap-anywhere text-xs text-muted-foreground">
                    {turn.topicTitle ?? `Topic ${topics.get(turn.topic)}`}
                  </span>
                  {onIdentify && unknown && (
                    <Button
                      size="xs"
                      variant="outline"
                      className="relative min-h-6! before:absolute before:inset-x-0 before:-inset-y-2.5"
                      disabled={jumping}
                      onClick={identify}
                    >
                      Identify
                    </Button>
                  )}
                  {active && (
                    <span className="ml-auto flex items-center gap-0.5">
                      {onIdentify && !unknown && (
                        <Button
                          className="relative min-h-6! before:absolute before:inset-x-0 before:-inset-y-2.5"
                          variant="ghost"
                          size="xs"
                          onClick={identify}
                          disabled={jumping}
                        >
                          Change speaker
                        </Button>
                      )}
                      <Button
                        className="relative min-h-6! before:absolute before:inset-x-0 before:-inset-y-2.5"
                        variant="ghost"
                        size="xs"
                        disabled={jumping}
                        onClick={() => onJump(turn)}
                      >
                        Go to post
                        <CornerDownRight />
                      </Button>
                    </span>
                  )}
                </div>
                <div className="mt-0.5 wrap-anywhere whitespace-pre-wrap break-keep">
                  {highlighted(turn.text, search.trim())}
                </div>
                {turn.uncertain && (
                  <p className="text-xs text-muted-foreground">
                    Unclear speech · Some words may be missing
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {error && (
        <p role="alert" className="px-4 pb-2 text-destructive">
          {error}
        </p>
      )}
      <div className="flex shrink-0 items-start gap-2 border-t bg-muted/50 px-4 py-3 text-xs text-muted-foreground">
        <AudioLines className="mt-px size-3.5 shrink-0" />
        <span>
          {incomplete && "Part of the conversation may be missing. "}Recognized
          text before filler words were removed. Audio stayed on the recording
          device.
        </span>
      </div>
    </>
  );
}

export type Correction = {
  scope: "speaker" | "turn";
  memberId?: string;
  name?: string;
};
export function Identify({
  transcript,
  back,
  members,
  viewer,
  turn,
  onCancel,
  onSubmit,
  saving,
  error,
}: Details & {
  viewer: string;
  back?: boolean;
  turn: TranscriptTurn;
  onCancel: () => void;
  onSubmit: (value: Correction) => void;
  saving: boolean;
  error?: string;
}) {
  const entryId = useId();
  const speaker = turn.speaker;
  const unknown = unidentified(speaker);
  // An unassigned turn has no speaker group to correct.
  const turnOnly = unknown && unknownSpeakerName(speaker.name);
  const same = turnOnly
    ? [turn]
    : transcript.turns.filter((item) => item.speaker.id === speaker.id);
  const [scope, setScope] = useState<Correction["scope"]>(
    !turnOnly && unknown && same.length > 1 ? "speaker" : "turn",
  );
  const affected = scope === "turn" ? [turn] : same;
  const [selection, setSelection] = useState("");
  const [guest, setGuest] = useState("");
  const guestField = useRef<HTMLInputElement>(null);
  const unlink = selection === "unlink" && !unknown;
  const name =
    selection === "guest"
      ? guest.trim()
      : members.find((member) => member.id === selection)?.name;
  useLayoutEffect(() => {
    if (selection === "guest") guestField.current?.focus();
  }, [selection]);
  const person =
    "flex min-h-11 cursor-pointer items-center gap-2.5 px-3 py-2 wrap-anywhere hover:bg-muted";
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if ((!name && !unlink) || saving) return;
        onSubmit(
          unlink
            ? { scope }
            : selection === "guest"
              ? { scope, name }
              : { scope, memberId: selection },
        );
      }}
    >
      <div className="px-4 pt-4 pr-11 pb-3">
        <DialogTitle>
          {turnOnly
            ? "Identify speaker"
            : unknown
              ? `Who is ${speaker.name}?`
              : "Change speaker"}
        </DialogTitle>
        <DialogDescription className="mt-0.5">
          {unknown
            ? `Pick who said this. The name changes on ${postCount(affected.length)} and the matching transcript ${affected.length === 1 ? "line" : "lines"} in this conversation only.`
            : "Pick who actually said this. The change applies to this conversation only."}
        </DialogDescription>
      </div>
      <div className="min-h-0 space-y-4 overflow-y-auto px-4 pb-4">
        <div className="space-y-2">
          <div className="space-y-1.5 rounded-[10px] bg-muted px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <ThreadStackAvatar
                person={postAuthor({ authorId: null, speaker }, members)}
              />
              <b className="wrap-anywhere">{speaker.name}</b>
              {!speaker.memberId && !unknown && (
                <Badge variant="secondary" className="bg-background">
                  Guest
                </Badge>
              )}
              <span className="text-muted-foreground">
                {unknown
                  ? `${postCount(affected.length)} in this conversation`
                  : "Selected post"}
              </span>
            </div>
            {(unknown ? affected : [turn]).map((row) => (
              <div key={row.id} className="flex gap-2.5">
                <span className="min-w-16 shrink-0 font-mono text-[13px] text-muted-foreground">
                  {offset(row.startMs)}
                </span>
                <span className="wrap-anywhere">{row.text}</span>
              </div>
            ))}
          </div>
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <AudioLines className="mt-px size-3.5 shrink-0" />
            <span>
              Only the name on the post changes. It won't count as a message{" "}
              {name || "this person"} sent.
            </span>
          </p>
        </div>
        {same.length > 1 && (
          <fieldset>
            <legend className="mb-2 font-medium">Apply to</legend>
            <RadioGroup
              aria-label="Apply to"
              value={scope}
              onValueChange={(value) =>
                setScope(value === "speaker" ? "speaker" : "turn")
              }
              className="gap-0 divide-y rounded-[10px] border border-input"
            >
              <label htmlFor={`${entryId}-turn`} className={person}>
                <RadioGroupItem id={`${entryId}-turn`} value="turn" />
                Only this post
                <span className="ml-auto text-xs text-muted-foreground">
                  {offset(turn.startMs)}
                </span>
              </label>
              <label htmlFor={`${entryId}-speaker`} className={person}>
                <RadioGroupItem id={`${entryId}-speaker`} value="speaker" />
                All {same.length} posts from {speaker.name}
                <span className="ml-auto text-xs text-muted-foreground">
                  This conversation
                </span>
              </label>
            </RadioGroup>
          </fieldset>
        )}
        <fieldset>
          <legend className="mb-2 font-medium">Speaker</legend>
          <RadioGroup
            aria-label="Speaker"
            value={selection}
            onValueChange={(value) => setSelection(String(value))}
            className="gap-0 divide-y rounded-[10px] border border-input"
          >
            {members
              .filter(
                (member) => member.active && member.id !== speaker.memberId,
              )
              .map((member) => (
                <label
                  htmlFor={`${entryId}-member-${member.id}`}
                  className={person}
                  key={member.id}
                >
                  <RadioGroupItem
                    id={`${entryId}-member-${member.id}`}
                    value={member.id}
                  />
                  <ThreadStackAvatar
                    size="sm"
                    person={{
                      name: member.name,
                      avatarSrc: member.avatar ?? undefined,
                    }}
                  />
                  <span>
                    {member.name}{" "}
                    {member.id === viewer && (
                      <span className="text-xs text-muted-foreground">
                        (you)
                      </span>
                    )}
                  </span>
                </label>
              ))}
            <label htmlFor={`${entryId}-guest`} className={person}>
              <RadioGroupItem id={`${entryId}-guest`} value="guest" />
              <span className="grid size-6 shrink-0 place-items-center rounded-full border border-dashed border-muted-foreground">
                <UserRound className="size-3" />
              </span>
              Someone outside the workspace
            </label>
            {!unknown && (
              <label htmlFor={`${entryId}-unlink`} className={person}>
                <RadioGroupItem id={`${entryId}-unlink`} value="unlink" />
                Unlink speaker
              </label>
            )}
          </RadioGroup>
          {selection === "guest" && (
            <Input
              ref={guestField}
              className="mt-2"
              aria-label="Guest name"
              placeholder="Guest name"
              maxLength={80}
              value={guest}
              onChange={(event) => setGuest(event.target.value)}
            />
          )}
        </fieldset>
      </div>
      {error && (
        <p role="alert" className="px-4 pb-2 text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2 border-t bg-muted/50 px-4 py-3">
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={onCancel}
        >
          {back ? "Back" : "Cancel"}
        </Button>
        <Button type="submit" disabled={(!name && !unlink) || saving}>
          Apply to {postCount(scope === "speaker" ? same.length : 1)}
        </Button>
      </div>
    </form>
  );
}
