import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import type { CommandDefinition } from "@work-system/protocol/command";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { projectCommands } from "@work-system/protocol/projects";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type CommandInput,
  type CommandOutput,
  messageOf,
  refreshChat,
  type Session,
  type Workspace,
} from "./api";
import { appleUI, isForeground, native, observe, randomId } from "./native";
import type { Route, Tab } from "./navigation";
import type { PhonePush } from "./push";

export interface WorkspaceUI {
  api: Workspace;
  me: Session;
  pushAlerts: PhonePush;
  tab: Tab;
  route: Route;
  entryId: number;
  go: (route: Route, replace?: boolean) => void;
  back: () => void;
  popRoute: () => void;
  choose: (tab: Tab) => void;
  root: (tab: Tab, route?: Route) => void;
  show: (
    title: string,
    body: ReactNode,
    options?: {
      nested?: boolean;
      canDismiss?: () => boolean;
      large?: boolean;
      fullScreen?: boolean;
      grab?: ReactNode;
      dialog?: boolean;
      subtitle?: string;
    },
  ) => void;
  close: () => void;
  toast: (
    message: string,
    action?: { label: string; run: () => void },
    variant?: "warning",
  ) => void;
  signOut: () => Promise<void>;
  appearance: "system" | "light" | "dark";
  setAppearance: (value: "system" | "light" | "dark") => void;
  scroll: Map<number, number>;
  recent: string[];
  screens: Map<number, Map<string, unknown>>;
  connection: "online" | "offline" | "connecting";
}
export const WorkspaceContext = createContext<WorkspaceUI | null>(null);
export function useApp() {
  const ui = useContext(WorkspaceContext);
  if (!ui) throw new Error("No workspace is open.");
  return ui;
}

/** Keep filters when opening a result. These values live no longer than their navigation entry. */
export function useScreenState<T>(key: string, initial: T) {
  const { screens, entryId } = useApp();
  const [value, set] = useState<T>(() => {
    const existing = screens.get(entryId);
    return existing?.has(key) ? (existing.get(key) as T) : initial;
  });
  useLayoutEffect(() => {
    const entry = screens.get(entryId) ?? new Map<string, unknown>();
    entry.set(key, value);
    screens.set(entryId, entry);
  }, [screens, entryId, key, value]);
  return [value, set] as const;
}

export function useRead<D extends CommandDefinition>(
  command: D,
  input: CommandInput<D>,
  enabled = true,
  group = "chat",
) {
  const { api } = useApp();
  return useQuery({
    queryKey: [group, command.name, input],
    queryFn: ({ signal }) =>
      api.call(command, input, signal) as Promise<CommandOutput<D>>,
    enabled,
  });
}
export const useChannels = () => useRead(c.listChannels, { joinedOnly: true });
export const useDirects = () => useRead(c.listDirect, {});
export const useProjects = () =>
  useRead(projectCommands.list, {}, true, "files");
export const useSummary = () => useRead(c.summary, {}, true, "notes");
export function usePeople() {
  const { member } = useApp().me;
  const list = useRead(
    accountCommands.listMembers,
    { includeDeactivated: true },
    true,
    "members",
  );
  const people = useMemo(() => {
    // Don't mislabel the signed-in author as a former member while the
    // workspace directory is still in flight.
    const rows = new Map(list.data?.members.map((m) => [m.id, m]));
    if (!list.data) rows.set(member.id, member);
    return rows;
  }, [list.data, member]);
  return { ...list, people };
}

/** A second tap before React renders the pending state must not repeat a write. */
type Decision =
  | { key: "readAll" }
  | { key: "signOut"; workspace: string }
  | {
      key: "channelAction";
      mode: "archive" | "unarchive" | "leave";
      name: string;
      archived: boolean;
    };

// Acknowledge presentation separately so the user can decide at their own pace.
// Scope a channel alert to its current membership and archive state.
export function useSystemDecision(scope: string) {
  const { api, entryId, toast } = useApp();
  const cancel = useRef<(() => void) | null>(null);
  const applying = useRef(false);

  // Retire an alert on navigation or session expiry, even if the header is
  // reused between tabs. Changes to unread counts must not dismiss it.
  useLayoutEffect(() => () => cancel.current?.(), [api, entryId, scope]);

  return (decision: Decision, accept: () => void | Promise<void>) => {
    const signal = api.lifetime.signal;
    if (!appleUI || signal.aborted || cancel.current || applying.current)
      return;
    const token = randomId();
    const { key, ...payload } = decision;
    const suffix = {
      signOut: "SignOut",
      readAll: "ReadAll",
      channelAction: "ChannelAction",
    }[key];
    function release() {
      stop();
      signal.removeEventListener("abort", dismiss);
      cancel.current = null;
    }
    function dismiss() {
      release();
      void native(`dismiss${suffix}`, { token }).catch(() => {});
    }
    const stop = observe((event) => {
      if (event.event !== "control" || event.token !== token) return;
      release();
      if (event.key !== key || !isForeground() || signal.aborted) return;
      applying.current = true;
      void Promise.resolve(accept())
        .catch((error) => {
          if (!signal.aborted) toast(messageOf(error));
        })
        .finally(() => {
          applying.current = false;
        });
    });
    cancel.current = dismiss;
    signal.addEventListener("abort", dismiss, { once: true });
    void native(`confirm${suffix}`, { token, ...payload }).catch((error) => {
      if (cancel.current !== dismiss) return;
      dismiss();
      toast(messageOf(error));
    });
  };
}

export function useWorkspaceConfirmation(
  action: "signOut" | "readAll",
  accept: () => Promise<void>,
  fallback: () => void,
) {
  const { me, api } = useApp();
  const workspace = me.workspace.name;
  const ask = useSystemDecision(workspace);
  return () => {
    if (api.lifetime.signal.aborted) return;
    if (!appleUI) return fallback();
    ask(
      action === "signOut" ? { key: "signOut", workspace } : { key: "readAll" },
      accept,
    );
  };
}

export function useTask() {
  const busy = useRef(false);
  const mutation = useMutation({
    mutationFn: async (action: () => Promise<unknown>) => action(),
  });
  function run(action: () => Promise<unknown>) {
    if (busy.current) return;
    busy.current = true;
    mutation.mutate(action, {
      onSettled: () => {
        busy.current = false;
      },
    });
  }
  return {
    run,
    pending: mutation.isPending,
    error: mutation.error,
    reset: mutation.reset,
  };
}
export function useCommand() {
  const ui = useApp();
  const cache = useQueryClient();
  const task = useTask();
  function send<D extends CommandDefinition>(
    command: D,
    input: CommandInput<D>,
    then?: (value: CommandOutput<D>) => void,
  ) {
    task.run(async () => {
      const value = await ui.api.call(command, input);
      void refreshChat(cache);
      if (then) then(value);
      else ui.close();
    });
  }
  return { ...task, send };
}
export function useCopy() {
  const { toast } = useApp();
  return (text: string) =>
    void native<{ systemFeedback?: boolean } | boolean>("copy", { text })
      .then((result) => {
        if (result === true || !result || !result.systemFeedback)
          toast("Copied");
      })
      .catch((error) => toast(messageOf(error)));
}
