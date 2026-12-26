import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { Workspace } from "./api";
import { native, observe, randomId } from "./native";

type Connection = "connecting" | "online" | "offline";

/** Reconnect from the last event, revalidate active reads after a gap and retire hidden results. */
export function useLive(workspace: Workspace) {
  const cache = useQueryClient();
  const [status, setStatus] = useState<Connection>("connecting");
  useEffect(() => {
    let disposed = false,
      paused = document.hidden,
      cursor = 0,
      attempt = 0,
      stream = "";
    let retry: ReturnType<typeof setTimeout> | undefined,
      debounce: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const pending = new Set<string>();
    function refresh(...groups: string[]) {
      for (const group of groups) pending.add(group);
      debounce ??= setTimeout(() => {
        const changed = new Set(pending);
        pending.clear();
        debounce = undefined;
        if (disposed || paused) return;
        void cache.invalidateQueries(
          { predicate: (q) => changed.has(String(q.queryKey[0])) },
          { cancelRefetch: false },
        );
      }, 120);
    }
    function changed(raw: unknown) {
      if (
        !raw ||
        typeof raw !== "object" ||
        !("type" in raw) ||
        typeof raw.type !== "string"
      )
        return;
      if ("sequence" in raw && typeof raw.sequence === "number")
        cursor = Math.max(cursor, raw.sequence);
      if (raw.type === "events.ready") return;
      if (
        /^(thread|channel|reaction|dm|attachment|later|notification|unread|read|preference|follow)\./.test(
          raw.type,
        )
      ) {
        refresh("chat", "notes", "search");
      } else if (/^(rdb|data|table|metric|schema)\./.test(raw.type)) {
        refresh("data", "chat");
      } else if (/^(file|project|projects)\./.test(raw.type)) {
        refresh("files", "chat", "search");
      } else {
        refresh(
          "chat",
          "members",
          "notes",
          "files",
          "data",
          "identity",
          "search",
          "avatar",
        );
      }
    }
    function stop() {
      clearTimeout(retry);
      clearInterval(heartbeat);
      stream = "";
      void native("stop").catch(() => {});
    }
    function lost(id: string) {
      if (disposed || paused || id !== stream || !id) return;
      stream = "";
      setStatus("offline");
      clearTimeout(retry);
      retry = setTimeout(
        connect,
        Math.min(30000, 1000 * 2 ** Math.min(5, attempt++)),
      );
    }
    function connect() {
      if (disposed || paused) return;
      clearTimeout(retry);
      const id = randomId();
      stream = id;
      setStatus("connecting");
      void native("stream", {
        origin: workspace.origin,
        after: cursor,
        stream: id,
      }).catch(() => lost(id));
    }
    function suspend() {
      if (paused) return;
      paused = true;
      stop();
    }
    function resume() {
      if (disposed || (!paused && stream)) return;
      paused = false;
      connect();
      clearInterval(heartbeat);
      heartbeat = setInterval(() => {
        if (!paused)
          void cache.refetchQueries(
            { type: "active", stale: true },
            { cancelRefetch: false },
          );
      }, 60000);
    }
    const remove = observe((msg) => {
      if (msg.event === "pause") suspend();
      if (msg.event === "resume") resume();
      if (!msg.stream || msg.stream !== stream || disposed || paused) return;
      if (msg.event === "online") {
        setStatus("online");
        attempt = 0;
        void cache.invalidateQueries({}, { cancelRefetch: false });
      } else if (msg.event === "offline") lost(msg.stream);
      else if (msg.event === "push") changed(msg.data);
    });
    const visible = () => (document.hidden ? suspend() : resume());
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", resume);
    if (!paused) resume();
    return () => {
      disposed = true;
      remove();
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", resume);
      clearTimeout(debounce);
      stop();
    };
  }, [workspace, cache]);
  return status;
}
