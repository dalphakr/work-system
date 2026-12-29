import {
  appCreation,
  githubCommands as c,
} from "@work-system/protocol/projects";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ScreenProps } from "../../feature";

function cancelled() {
  return new DOMException("GitHub authorization was cancelled.", "AbortError");
}
export function isCancelled(e: unknown) {
  return e instanceof DOMException && e.name === "AbortError";
}
export async function waitForCallback(
  signal: AbortSignal,
  command: ScreenProps["command"],
  state: string,
) {
  const expires = Date.now() + 600000;
  while (Date.now() < expires) {
    signal.throwIfAborted();
    const result = await command(c.callback, { state }, signal);
    signal.throwIfAborted();
    if (result.ready) {
      if (result.error) throw new Error(result.error);
      return result;
    }
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(cancelled());
      };
      const timer = window.setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, 800);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  }
  throw new Error("GitHub authorization timed out.");
}
type SetupStep = "create-app" | "install";
type GitHubHandle = {
  open(address: string): Promise<void>;
  cancel(): void;
  onDismiss?(cancel: () => void): void;
};
declare global {
  interface Window {
    workSystemGitHub?: {
      begin?(): GitHubHandle;
      beginAppSetup?(step: SetupStep): GitHubHandle;
    };
  }
}

// The desktop workspace window refuses new windows, so its bridge opens
// GitHub in the system browser. Browsers keep the popup.
function reserveDesktopHandle(step?: SetupStep) {
  const bridge = window.workSystemGitHub;
  if (step) return bridge?.beginAppSetup?.(step);
  return bridge?.begin?.();
}

function reserveGitHubWindow(step?: SetupStep) {
  const controller = new AbortController();
  const signal = controller.signal;
  const handle = reserveDesktopHandle(step);
  handle?.onDismiss?.(() => controller.abort());
  const popup = handle
    ? null
    : window.open(
        "about:blank",
        "work-system-github",
        "popup,width=720,height=740",
      );
  if (!handle && !popup)
    throw new Error("Allow the GitHub popup and try again.");
  return {
    signal,
    async open(address: string, manifest?: string) {
      signal.throwIfAborted();
      if (handle) await handle.open(address);
      else if (popup && manifest !== undefined) {
        const form = popup.document.createElement("form");
        form.method = "POST";
        form.action = address;
        const field = popup.document.createElement("input");
        field.type = "hidden";
        field.name = "manifest";
        field.value = manifest;
        form.append(field);
        popup.document.body.append(form);
        form.submit();
      } else if (popup) popup.location.href = address;
    },
    cancel() {
      if (signal.aborted) return;
      controller.abort();
      handle?.cancel();
      popup?.close();
    },
  };
}

type GitHubWindow = ReturnType<typeof reserveGitHubWindow>;
type GitHubWork = (target: GitHubWindow, signal: AbortSignal) => Promise<void>;
export function startGitHubFlow(work: GitHubWork, step?: SetupStep) {
  const target = reserveGitHubWindow(step);
  const finished = (async () => {
    try {
      await work(target, target.signal);
      return !target.signal.aborted;
    } finally {
      target.cancel();
    }
  })();
  return { finished, cancel: target.cancel };
}

export function useGitHubPopup() {
  const current = useRef<ReturnType<typeof startGitHubFlow> | null>(null);
  const [waiting, setWaiting] = useState(false),
    [error, setError] = useState<string>(),
    // The failure itself, so a form can place an input refusal under its field.
    [failure, setFailure] = useState<unknown>();
  const dispose = useCallback(() => {
    const run = current.current;
    current.current = null;
    run?.cancel();
  }, []);
  const cancel = useCallback(() => {
    dispose();
    setWaiting(false);
    setError(undefined);
    setFailure(undefined);
  }, [dispose]);
  useEffect(() => dispose, [dispose]);
  const launch = async (work: GitHubWork, step?: SetupStep) => {
    if (current.current) return false;
    let run: ReturnType<typeof startGitHubFlow> | undefined;
    try {
      run = startGitHubFlow(work, step);
      current.current = run;
      setError(undefined);
      setFailure(undefined);
      setWaiting(true);
      return await run.finished;
    } catch (e) {
      if ((!run || current.current === run) && !isCancelled(e)) {
        setError(e instanceof Error ? e.message : "GitHub connection failed.");
        setFailure(e);
      }
      return false;
    } finally {
      if (run && current.current === run) {
        dispose();
        setWaiting(false);
      }
    }
  };
  return { launch, cancel, waiting, error, failure, setError };
}

export async function setUpGitHubApp(
  command: ScreenProps["command"],
  step: SetupStep,
  input: { organization: string; workspaceName: string },
  target: GitHubWindow,
  onInstallationRequested?: () => void,
) {
  const { signal } = target;
  if (step === "create-app") {
    const result = await command(appCreation.begin, input, signal);
    const state = new URL(result.url).searchParams.get("state");
    if (!state) throw new Error("Missing GitHub setup state.");
    await target.open(result.url, result.manifest);
    const callback = await waitForCallback(signal, command, state);
    signal.throwIfAborted();
    await command(
      appCreation.created,
      { state, code: callback.code ?? "" },
      signal,
    );
  } else {
    const result = await command(
      appCreation.install,
      { recoverExisting: true },
      signal,
    );
    signal.throwIfAborted();
    if (result.installationId) {
      await command(
        appCreation.installed,
        { state: result.state, installationId: result.installationId },
        signal,
      );
      return;
    }
    await target.open(result.url);
    const callback = await waitForCallback(signal, command, result.state);
    signal.throwIfAborted();
    if (callback.installationRequested) {
      onInstallationRequested?.();
      return;
    }
    if (!callback.installationId)
      throw new Error("The installation wasn't finished on GitHub.");
    await command(
      appCreation.installed,
      { state: result.state, installationId: callback.installationId },
      signal,
    );
  }
}

export async function connectAccount(
  command: ScreenProps["command"],
  target: GitHubWindow,
  signal: AbortSignal,
) {
  const { url } = await command(c.authorize, {}, signal);
  signal.throwIfAborted();
  await target.open(url);
  const state = new URL(url).searchParams.get("state");
  if (!state) throw new Error("Missing authorization state.");
  const result = await waitForCallback(signal, command, state);
  signal.throwIfAborted();
  await command(c.connect, { state, code: result.code ?? "" }, signal);
}
