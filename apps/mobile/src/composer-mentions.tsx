import { conversationCommands as c } from "@work-system/protocol/conversations";
import { githubCommands } from "@work-system/protocol/projects";
import { BotIcon, UsersIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { Channel } from "./api";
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
  const matches = (name: string) =>
    name.toLocaleLowerCase().includes(term.toLocaleLowerCase());
  const members = people.data?.filter((p) => matches(`${p.name} ${p.email}`));
  const bots = agents.data?.filter(
    (a) => a.status !== "disconnected" && matches(a.alias),
  );
  const groups = teams.data?.teams.filter((t) =>
    matches(`${t.organization}/${t.slug} ${t.name}`),
  );
  const list = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const first = el.querySelector("button:not(:disabled)");
    first?.setAttribute("data-current", "");
    const measure = () => {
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
      first?.removeAttribute("data-current");
      resize.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [term, people.data, agents.data, teams.data]);
  return (
    <section ref={list} className="m-suggestions" aria-label="Mentions">
      {!!members?.length && <h3>People</h3>}
      {members?.map((p) => (
        <Row
          key={p.id}
          label={p.name}
          aria-label={`${p.name}, ${p.email}`}
          prefix={
            <Avatar
              name={p.name}
              size={32}
              url={channel.participants.find((v) => v.id === p.id)?.avatar}
            />
          }
          onClick={() => insert(`[@${escapeText(p.name)}](member://${p.id}) `)}
        />
      ))}
      {(direct || !!bots?.length) && <h3>Agents</h3>}
      {direct ? (
        <p>Cloud agents can't be called in direct messages.</p>
      ) : (
        bots?.map((a) => (
          <Row
            key={a.id}
            prefix={
              <span className="m-avatar">
                <BotIcon size={16} />
              </span>
            }
            label={
              <>
                {a.alias} <small className="m-agent-tag">Agent</small>
              </>
            }
            detail={
              a.blocked
                ? "Unavailable in this conversation"
                : a.status === "connected"
                  ? "ChatGPT Dot"
                  : "Not connected yet"
            }
            disabled={a.status !== "connected" || !!a.blocked}
            onClick={() =>
              insert(`[@${escapeText(a.alias)}](agent://${a.id}) `)
            }
          />
        ))
      )}
      {!direct && !!groups?.length && <h3>Teams</h3>}
      {!direct &&
        groups?.map((team) => {
          const name = `@${team.organization}/${team.slug}`;
          return (
            <Row
              key={name}
              prefix={
                <span className="m-avatar">
                  <UsersIcon size={16} />
                </span>
              }
              label={name}
              onClick={() => insert(`${name} `)}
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
