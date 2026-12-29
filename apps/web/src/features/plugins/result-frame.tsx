import { PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { PluginToolResultWidget } from "@work-system/ui/patterns/plugin/plugin-widget";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Session } from "../../feature";
import { useFramePlacement } from "../../frame-header";
import { isIPad } from "../../ipad/platform.ts";
import { answerWidgetFiles } from "./answer-widget-files";
import { openaiCompatScript } from "./openai-compat-script";
import { connectResultGuest, type OpenedWidget } from "./result-guest";
import { loadSandboxProxy } from "./sandbox";
import proxy from "./sandbox-proxy.html?raw";
import type { WidgetStateStore } from "./widget-state";
export function ResultFrame({
  session,
  instance,
  pluginName,
  displayName,
  icon,
  source,
  open,
  onExpired,
  widgetState,
}: {
  session: Session;
  instance: string;
  pluginName: string;
  displayName: string;
  icon?: ReactNode;
  source?: string;
  open(signal: AbortSignal): Promise<OpenedWidget>;
  onExpired?: () => void;
  widgetState?: WidgetStateStore;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const placement = useFramePlacement();
  const [phase, setPhase] = useState<"loading" | "ready" | "hidden">("loading");
  const [height, resize] = useState<number>();
  const hidden = isIPad() || phase === "hidden";
  useLayoutEffect(() => {
    const frame = ref.current,
      peer = frame?.contentWindow;
    if (hidden || !frame || !peer) return;
    const lifetime = new AbortController();
    const signal = lifetime.signal;
    const disconnect = connectResultGuest(
      new PostMessageTransport(peer, peer),
      open,
      signal,
      {
        files: answerWidgetFiles(session),
        startProxy: () => loadSandboxProxy(frame, proxy),
        ready: () => setPhase("ready"),
        resize,
        failed: () => setPhase("hidden"),
        expired: onExpired,
        openaiScript: openaiCompatScript,
        widgetState,
      },
    );
    return () => {
      lifetime.abort();
      disconnect();
    };
  }, [session, open, hidden, onExpired, widgetState]);
  if (hidden)
    return source === undefined ? null : (
      <PluginToolResultWidget
        state="unavailable"
        plugin={{ name: pluginName, displayName }}
        source={source}
        frame={placement === "split" ? "main" : placement}
      />
    );
  return (
    <PluginToolResultWidget
      state="verified"
      scope={source === undefined ? "device" : "saved"}
      instanceKey={instance}
      frame={placement === "split" ? "main" : placement}
      plugin={{
        name: pluginName,
        displayName,
        icon: phase === "ready" ? icon : undefined,
      }}
      content={
        phase === "ready" ? { state: "ready", height } : { state: "loading" }
      }
    >
      <iframe
        ref={ref}
        sandbox="allow-scripts"
        title={displayName}
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
      />
    </PluginToolResultWidget>
  );
}
