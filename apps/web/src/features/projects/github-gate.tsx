import { useQueryClient } from "@tanstack/react-query";
import { ConnectGitHubDialog } from "@work-system/ui/patterns/github/connect-github-dialog";
import {
  type ComponentType,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { LocalCommandError } from "../local/client";
import { type Connection, projectKey } from "./data";
import { connectAccount, useGitHubPopup } from "./github-flow";

// Runs an action that needs the member's GitHub account, and on an account
// failure opens the Connect GitHub Dialog and runs it again (GH-07, LF-07).
type Connected = <T>(run: () => Promise<T>) => Promise<T>;
const GitHubConnection = createContext<Connected>((run) => run());
export function useGitHubConnected() {
  return useContext(GitHubConnection);
}
const accountFailures = [
  "github_account_missing",
  "github_account_expired",
  "github_authorization_failed",
];
function needsConnection(e: unknown) {
  return (
    (e instanceof CommandError || e instanceof LocalCommandError) &&
    accountFailures.includes(e.code)
  );
}

export function githubConnectionCancelled(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

export function withGitHubConnection<P extends Connection>(
  Screen: ComponentType<P>,
) {
  return function ConnectedScreen(p: P) {
    const popup = useGitHubPopup(),
      client = useQueryClient(),
      [open, setOpen] = useState(false);
    const pending = useRef<{ resume: () => void; cancel: () => void } | null>(
      null,
    );
    useEffect(
      () => () => {
        pending.current?.cancel();
        pending.current = null;
      },
      [],
    );
    const connected: Connected = async (run) => {
      try {
        return await run();
      } catch (e) {
        if (!needsConnection(e) || pending.current) throw e;
        await new Promise<void>((resolve, reject) => {
          pending.current = {
            resume: resolve,
            cancel: () =>
              reject(
                new DOMException("GitHub connection cancelled.", "AbortError"),
              ),
          };
          popup.setError(undefined);
          setOpen(true);
        });
        return run();
      }
    };
    const command: ScreenProps["command"] = (def, input, signal) =>
      signal
        ? p.command(def, input, signal)
        : connected(() => p.command(def, input));
    const cancel = () => {
      popup.cancel();
      pending.current?.cancel();
      pending.current = null;
      setOpen(false);
    };
    async function connect() {
      const ok = await popup.launch((window, signal) =>
        connectAccount(p.command, window, signal),
      );
      if (ok) {
        await client.invalidateQueries({ queryKey: projectKey(p) });
        pending.current?.resume();
        pending.current = null;
        setOpen(false);
      }
    }
    return (
      <GitHubConnection.Provider value={connected}>
        <Screen {...p} command={command} />
        <ConnectGitHubDialog
          open={open}
          waiting={popup.waiting}
          error={popup.error}
          onOpenChange={(v) => {
            if (!v) cancel();
          }}
          onCancel={cancel}
          onConnect={() => void connect()}
        />
      </GitHubConnection.Provider>
    );
  };
}
