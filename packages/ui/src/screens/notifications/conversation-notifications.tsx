import { Input } from "@work-system/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { useSettingsSubpage } from "@work-system/ui/screens/settings/settings-dialog";
import { HashIcon, SearchIcon, UsersIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { RowError } from "./settings-row";

export type NotificationLevel = "all" | "mentions" | "muted";
export interface NotificationConversation {
  id: string;
  name: string;
  kind: "channel" | "dm" | "group";
  project?: string;
  level: NotificationLevel;
  saving?: boolean;
  failed?: NotificationLevel;
}

interface ConversationNotificationsProps {
  conversations: NotificationConversation[];
  onLevelChange: (id: string, level: NotificationLevel) => void;
}

export function useConversationPage() {
  const page = useSettingsSubpage();
  const trigger = useRef<HTMLButtonElement>(null);
  return {
    active: page?.active,
    trigger,
    onOpenConversations: () =>
      page?.open("Channels and direct messages", trigger),
  };
}

export function conversationSummary(conversations: NotificationConversation[]) {
  const muted = conversations.filter((item) => item.level === "muted").length;
  const all = conversations.filter(
    (item) => item.kind === "channel" && item.level === "all",
  ).length;
  return (
    [muted && `${muted} muted`, all && `${all} set to All threads`]
      .filter(Boolean)
      .join(", ") || "All use the default"
  );
}

const channelLevels = [
  { value: "all", label: "All threads" },
  { value: "mentions", label: "Mentions" },
  { value: "muted", label: "Mute" },
] as const;
const directLevels = [
  { value: "all", label: "On" },
  { value: "muted", label: "Mute" },
] as const;

function ConversationRow({
  item,
  duplicate,
  onLevelChange,
}: {
  item: NotificationConversation;
  duplicate: boolean;
  onLevelChange: ConversationNotificationsProps["onLevelChange"];
}) {
  const { id, name, kind, level, failed, saving } = item;
  const project = duplicate && kind === "channel" ? item.project : undefined;
  const choices = kind === "channel" ? channelLevels : directLevels;
  const title =
    kind === "channel" ? `#${name}${project ? ` in ${project}` : ""}` : name;
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <div className="flex min-h-10 min-w-0 items-center gap-2">
        <span
          aria-hidden
          className="grid size-5 shrink-0 place-items-center text-muted-foreground"
        >
          {kind === "channel" ? (
            <HashIcon className="size-4" />
          ) : kind === "group" ? (
            <UsersIcon className="size-4" />
          ) : (
            <span
              // token-check-ignore-next-line: The approved 20px direct message initial is 11px.
              className="grid size-5 place-items-center rounded-full bg-muted text-[11px] font-medium text-foreground"
            >
              {Array.from(name)[0]}
            </span>
          )}
        </span>
        <span
          className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden"
          title={title}
        >
          <span className="max-w-full flex-none truncate">{name}</span>
          {project && (
            <span className="truncate text-muted-foreground">{project}</span>
          )}
        </span>
        <Select<NotificationLevel>
          items={choices}
          value={level}
          readOnly={saving}
          onOpenChange={(open, details) => {
            if (saving && open) details.cancel();
          }}
          onValueChange={(next) => {
            if (!saving && next && next !== level) onLevelChange(id, next);
          }}
        >
          <SelectTrigger
            ref={trigger}
            variant="ghost"
            size="sm"
            className="w-30 shrink-0 aria-busy:opacity-50 not-aria-disabled:hover:bg-muted"
            aria-label={`Notifications for ${title}`}
            aria-disabled={saving || undefined}
            aria-busy={saving || undefined}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {choices.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {failed && !saving && (
        // token-check-ignore-next-line: Align the retry message with the name after the 20px icon and 8px gap.
        <div className="pb-2 pl-7">
          <RowError
            onRetry={() => {
              trigger.current?.focus({ preventScroll: true });
              onLevelChange(id, failed);
            }}
          >
            Couldn't update notifications.
          </RowError>
        </div>
      )}
    </div>
  );
}

export function ConversationNotifications({
  conversations,
  onLevelChange,
}: ConversationNotificationsProps) {
  const results = useId();
  const input = useRef<HTMLInputElement>(null);
  const empty = useRef<HTMLParagraphElement>(null);
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const hasRows = conversations.length > 0;
  useLayoutEffect(() => {
    (hasRows ? input : empty).current?.focus({ preventScroll: true });
  }, [hasRows]);

  if (!hasRows)
    return (
      <p
        ref={empty}
        tabIndex={-1}
        className="py-1 text-sm text-muted-foreground outline-none"
      >
        You haven’t joined any channels or direct messages yet.
      </p>
    );

  const names = new Set<string>();
  const duplicates = new Set<string>();
  const channels: NotificationConversation[] = [];
  const directs: NotificationConversation[] = [];
  for (const item of conversations) {
    const name = item.name.toLowerCase();
    if (item.kind === "channel") {
      if (names.has(name)) duplicates.add(name);
      names.add(name);
    }
    if (!name.includes(query) && !item.project?.toLowerCase().includes(query))
      continue;
    (item.kind === "channel" ? channels : directs).push(item);
  }

  function group(label: string, items: NotificationConversation[]) {
    if (!items.length) return null;
    return (
      <section aria-label={label} className="pt-4 first:pt-1">
        <h3 className="pb-1 text-xs font-medium text-muted-foreground">
          {label}
        </h3>
        {items.map((item) => (
          <ConversationRow
            key={item.id}
            item={item}
            duplicate={duplicates.has(item.name.toLowerCase())}
            onLevelChange={onLevelChange}
          />
        ))}
      </section>
    );
  }

  return (
    <div
      data-slot="conversation-notifications"
      className="flex min-w-0 flex-col gap-3 text-sm"
    >
      <div className="relative">
        <SearchIcon
          aria-hidden
          className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground"
        />
        <Input
          ref={input}
          type="search"
          placeholder="Search channels and people"
          aria-label="Search channels and direct messages"
          aria-controls={results}
          autoComplete="off"
          className="pl-8 text-sm [&::-webkit-search-cancel-button]:appearance-none"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <div id={results}>
        {group("Channels", channels)}
        {group("Direct messages", directs)}
        {!channels.length && !directs.length && (
          <p role="status" className="py-1 text-muted-foreground wrap-anywhere">
            No channels or direct messages match “{search.trim()}”.
          </p>
        )}
      </div>
    </div>
  );
}
