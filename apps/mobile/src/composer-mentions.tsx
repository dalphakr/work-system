import { conversationCommands as c } from "@work-system/protocol/conversations";
import { githubCommands } from "@work-system/protocol/projects";
import { ArrowDownIcon, BotIcon, UsersIcon } from "lucide-react";
import {
  type MouseEvent,
  type PointerEvent,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { Channel } from "./api";
import { revealSuggestion } from "./composer-layout";
import { escapeText } from "./composer-text";
import { Avatar, Problem, Row, useDebounced } from "./ui";
import { useRead } from "./workspace";

export function Mentions({
  channel,
  parent,
  term,
  insert,
}: {
  channel: Channel;
  parent?: string;
  term: string;
  insert: (text: string) => void;
}) {
  const input = { channelId: channel.id, threadId: parent };
  const direct = channel.type === "dm" || channel.type === "group_dm";
  const people = useRead(c.mentionable, input);
  const agents = useRead(
    c.mentionableAgents,
    { ...input, withBlocked: true },
    !direct,
  );
  const query = useDebounced(term);
  const teams = useRead(
    githubCommands.teams,
    { query },
    !direct && query.length <= 100,
  );
  const needle = term.toLocaleLowerCase();
  const matches = (name: string) => name.toLocaleLowerCase().includes(needle);
  const avatars = useMemo(
    () =>
      new Map(channel.participants.map((person) => [person.id, person.avatar])),
    [channel.participants],
  );
  const members = people.data?.filter((p) => matches(`${p.name} ${p.email}`));
  const bots = agents.data?.filter(
    (a) => a.status !== "disconnected" && matches(a.alias),
  );
  function agentDetail(agent: NonNullable<typeof bots>[number]) {
    return agent.blocked
      ? "Unavailable in this conversation"
      : agent.status === "connected"
        ? "ChatGPT Dot"
        : "Not connected yet";
  }
  const groups = teams.data?.teams.filter((t) =>
    matches(`${t.organization}/${t.slug} ${t.name}`),
  );
  const upcoming = [
    (direct || bots?.length) && "Agents",
    !direct && groups?.length && "Teams",
  ]
    .filter(Boolean)
    .join(" · ");
  const single =
    !direct &&
    !people.error &&
    !agents.error &&
    (members?.length ?? 0) + (bots?.length ?? 0) + (groups?.length ?? 0) === 1;
  const list = useRef<HTMLElement>(null);
  const previousTerm = useRef(term);
  // Some WebViews move the selection or omit the compatibility click when
  // the IME resizes. Commit a stationary release once. A drag, scroll or
  // cancelled contact never chooses a row. Keyboard/AT activation uses click.
  const contact = useRef<{
    pointer: number;
    button: HTMLButtonElement;
    x: number;
    y: number;
    top: number;
    cancelled: boolean;
  } | null>(null);
  const ignoreClick = useRef(false);
  const fallback = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => () => clearTimeout(fallback.current), []);
  function choice(markdown: string) {
    return {
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (!e.isPrimary || e.button !== 0) return;
        clearTimeout(fallback.current);
        ignoreClick.current = true;
        contact.current = {
          pointer: e.pointerId,
          button: e.currentTarget,
          x: e.clientX,
          y: e.clientY,
          top: list.current?.scrollTop ?? 0,
          cancelled: false,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      onPointerMove(e: PointerEvent<HTMLButtonElement>) {
        const point = contact.current;
        if (
          point?.pointer === e.pointerId &&
          Math.hypot(point.x - e.clientX, point.y - e.clientY) > 9
        )
          point.cancelled = true;
      },
      onPointerCancel() {
        contact.current = null;
      },
      onPointerUp(e: PointerEvent<HTMLButtonElement>) {
        const point = contact.current;
        contact.current = null;
        if (
          !point ||
          point.pointer !== e.pointerId ||
          point.cancelled ||
          point.button !== e.currentTarget ||
          point.top !== list.current?.scrollTop ||
          Math.hypot(point.x - e.clientX, point.y - e.clientY) > 9 ||
          e.currentTarget.disabled
        )
          return;
        // A touch may synthesize a click at this point after pointerup. Keep
        // the row in the hit-test tree so the post underneath cannot open.
        ignoreClick.current = false;
        fallback.current = setTimeout(() => {
          if (
            point.button.isConnected &&
            !point.button.disabled &&
            point.top === list.current?.scrollTop
          )
            insert(markdown);
        }, 120);
      },
      onClick(e: MouseEvent<HTMLButtonElement>) {
        clearTimeout(fallback.current);
        if (!e.detail || !ignoreClick.current) insert(markdown);
        ignoreClick.current = false;
      },
    };
  }
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    // A slower team or agent response must not replace a person already
    // chosen with the arrow keys. New input starts a new selection.
    const chosen =
      previousTerm.current === term &&
      el.querySelector<HTMLElement>(
        '.m-row[data-current="chosen"]:not(:disabled)',
      );
    previousTerm.current = term;
    if (!chosen) {
      for (const row of el.querySelectorAll("[data-current]"))
        row.removeAttribute("data-current");
      el.querySelector(".m-row:not(:disabled)")?.setAttribute(
        "data-current",
        "",
      );
    } else {
      revealSuggestion(el, chosen);
    }
    const measure = () => {
      el.toggleAttribute("data-scrolled", el.scrollTop > 1);
      el.toggleAttribute(
        "data-more",
        el.scrollTop + el.clientHeight + 1 < el.scrollHeight,
      );
    };
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    el.addEventListener("scroll", measure);
    measure();
    return () => {
      resize.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [term, people.data, agents.data, teams.data]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [term]);
  return (
    <section
      ref={list}
      className="m-suggestions m-mentions"
      aria-label="Mentions"
      data-single={single || undefined}
    >
      {!single && !!members?.length && (
        <h3>
          People
          {upcoming && (
            <span aria-hidden>
              {upcoming}
              <ArrowDownIcon size={18} />
            </span>
          )}
        </h3>
      )}
      {members?.map((p) => (
        <Row
          key={p.id}
          label={p.name}
          aria-label={`${p.name}, ${p.email}`}
          prefix={<Avatar name={p.name} size={40} url={avatars.get(p.id)} />}
          {...choice(`[@${escapeText(p.name)}](member://${p.id}) `)}
        />
      ))}
      {!single && (direct || !!bots?.length) && <h3>Agents</h3>}
      {direct ? (
        <p>Cloud agents can't be called in direct messages.</p>
      ) : (
        bots?.map((a) => (
          <Row
            key={a.id}
            prefix={
              <span className="m-avatar" aria-hidden>
                <BotIcon size={16} />
              </span>
            }
            label={a.alias}
            aria-label={`${a.alias} Agent, ${agentDetail(a)}`}
            detail={agentDetail(a)}
            disabled={a.status !== "connected" || !!a.blocked}
            {...choice(`[@${escapeText(a.alias)}](agent://${a.id}) `)}
          />
        ))
      )}
      {!single && !direct && !!groups?.length && <h3>Teams</h3>}
      {!direct &&
        groups?.map((team) => {
          const name = `@${team.organization}/${team.slug}`;
          return (
            <Row
              key={name}
              prefix={
                <span className="m-avatar" aria-hidden>
                  <UsersIcon size={16} />
                </span>
              }
              aria-label={name}
              label={
                <>
                  @{team.organization}
                  <wbr />/{team.slug}
                </>
              }
              {...choice(`${name} `)}
            />
          );
        })}
      {people.isSuccess &&
        !direct &&
        !agents.isPending &&
        !teams.isFetching &&
        !members?.length &&
        !bots?.length &&
        !groups?.length && <p>No matches</p>}
      <Problem error={people.error} retry={people.refetch} />
      {!direct && <Problem error={agents.error} retry={agents.refetch} />}
    </section>
  );
}
