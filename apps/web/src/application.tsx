import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@work-system/ui/components/ui/button";
import { RotateCwIcon } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useState } from "react";
import { callCommand } from "./api";
import { type EntryState, resolveEntry } from "./entry-route";
import type { Feature } from "./feature";
import {
  openShellStorage,
  type ShellStorage,
} from "./features/account/shell-storage";
import { hasLocalRuntime } from "./features/local/client";
import { InitialReadStamp } from "./initial-workspace-read";
import { TabletRecovery } from "./ipad/recovery-context";
import { meKey } from "./navigation-settings";
import { serverInfoQuery } from "./web-release";
import { Workspace } from "./workspace";

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | Extract<EntryState, { kind: "account" }>
  | (Extract<EntryState, { kind: "ready" }> & {
      storage: ShellStorage;
    });
export function Application({ features }: { features: readonly Feature[] }) {
  const client = useQueryClient();
  const recovery = useContext(TabletRecovery);
  const report = recovery?.report;
  const [resuming] = useState(recovery?.resuming);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    resolveEntry(window.location.href, controller.signal, () =>
      client.ensureQueryData(serverInfoQuery()),
    ).then(
      (next) => {
        if (controller.signal.aborted) return;
        if (next.kind === "ready") {
          client.setQueryData(meKey(next.session), next.session);
          setState({
            ...next,
            storage: openShellStorage(next.session),
          });
        } else {
          if (next.route.kind === "workspace-model") {
            openShellStorage(next.route.session);
            const bridge = window.workSystemWorkspaces;
            if (
              bridge &&
              "isIntegratedServer" in bridge &&
              bridge.isIntegratedServer === true
            ) {
              const { member, workspace } = next.route.session;
              window.dispatchEvent(
                new CustomEvent("work-system:workspace-unread-ready", {
                  detail: {
                    origin: bridge.origin,
                    workspaceId: workspace.id,
                    memberId: member.id,
                  },
                }),
              );
            }
          }
          setState(
            resuming && !attempt && next.route.kind === "sign-in"
              ? { ...next, message: "Your session has ended. Sign in again." }
              : next,
          );
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({
            kind: "error",
            message:
              error instanceof Error ? error.message : "Could not connect.",
          });
      },
    );
    return () => controller.abort();
  }, [attempt, client, resuming]);

  useLayoutEffect(() => {
    report?.(
      state.kind === "loading"
        ? "opening"
        : state.kind === "error"
          ? "failed"
          : state.kind,
    );
  }, [state.kind, report]);

  const hasSession =
    state.kind === "ready" ||
    (state.kind === "account" && state.route.kind === "workspace-model");
  useEffect(() => {
    if (!hasSession) return;
    function expire() {
      history.replaceState(null, "", "/");
      client.clear();
      setState({
        kind: "account",
        route: { kind: "sign-in" },
        message: "Your session has ended. Sign in again.",
      });
    }
    window.addEventListener("work-system:unauthenticated", expire);
    return () =>
      window.removeEventListener("work-system:unauthenticated", expire);
  }, [hasSession, client]);

  function signIn() {
    history.replaceState(null, "", "/");
    client.clear();
    setState({ kind: "account", route: { kind: "sign-in" } });
  }
  if (state.kind === "ready") {
    const stamp = hasLocalRuntime() ? undefined : state.initialReadStamp;
    return (
      <InitialReadStamp.Provider value={stamp}>
        <Workspace
          key={JSON.stringify([
            state.session.workspace.id,
            state.session.member.id,
          ])}
          storage={state.storage}
          initialReadStamp={stamp}
          initialFile={state.file}
          session={state.session}
          features={features}
          onSignOut={signIn}
        />
      </InitialReadStamp.Provider>
    );
  }
  // Keep a live workspace mounted behind the chooser, but discard abandoned credentials.
  if (recovery?.hidden && !hasSession) return null;
  if (state.kind === "account") {
    const Auth = features.find((feature) => feature.authScreen)?.authScreen;
    if (Auth) {
      const form = (
        <Auth
          key={state.route.kind}
          route={state.route}
          command={callCommand}
          message={state.message}
          onSignIn={signIn}
          onAuthenticated={() => {
            if (location.pathname.startsWith("/invite/"))
              history.replaceState(null, "", "/");
            client.clear();
            setState({ kind: "loading" });
            setAttempt((value) => value + 1);
          }}
        />
      );
      return recovery ? <div className="ipad-access">{form}</div> : form;
    }
  }
  return (
    <main
      className="grid min-h-dvh place-content-center gap-3 text-center"
      aria-live="polite"
    >
      {state.kind === "loading"
        ? "Connecting to workspace…"
        : state.kind === "error"
          ? state.message
          : "Account screens are unavailable."}
      {state.kind === "error" && (
        <Button
          onClick={() => {
            setState({ kind: "loading" });
            setAttempt(attempt + 1);
          }}
        >
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      )}
    </main>
  );
}
