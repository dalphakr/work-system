import { Button } from "@work-system/ui/components/ui/button";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import {
  PluginToolResultWidget,
  PluginWidget,
} from "@work-system/ui/patterns/plugin/plugin-widget";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { isIPad } from "../../ipad/platform.ts";
import type * as DocumentPreview from "./document-preview";
import type {
  DeviceAllowWidget,
  ProjectDocumentStart,
  SavedWidgetStart,
  WidgetAction,
  WidgetStart,
} from "./embed-presentation";
import { PluginImage } from "./plugin-image";
import "./embed-widget.css";

declare global {
  interface Window {
    WorkSystemDocumentPreview?: typeof DocumentPreview;
  }
}

/** Only the verified wrapper owns the port; its guest remains a separate opaque iframe. */
export function bind(host: Window, proof: string) {
  const channel = new MessageChannel();
  const port = channel.port1;
  const container = document.createElement("main");
  document.body.append(container);
  const root = createRoot(container);
  let fileChip: string | undefined;
  let deviceAllow: DeviceAllowWidget | undefined;
  let unavailableFile: SavedWidgetStart | undefined;
  let projectDocument: ProjectDocumentStart | undefined;
  let documentContainer: HTMLElement | undefined;
  const reads = new Map<
    number,
    { resolve: (text: string) => void; reject: (cause: unknown) => void }
  >();
  let nextRead = 0;
  let widget: WidgetStart | undefined;
  let saved: SavedWidgetStart | undefined;
  let phase: "checking" | "opening" | "ready" | "unavailable" = "checking";
  let resultPort: MessagePort | undefined;
  let html: string | undefined;
  let height: number | undefined;
  let initialized = false;
  let guest: HTMLIFrameElement | null = null;
  let started = false;
  let retired = false;
  const action = (widgetAction: WidgetAction) =>
    port.postMessage({ widgetAction });
  function readProjectText(path: string, signal: AbortSignal) {
    return new Promise<string>((resolve, reject) => {
      const id = nextRead++;
      reads.set(id, { resolve, reject });
      signal.addEventListener(
        "abort",
        () => {
          reads.delete(id);
          reject(signal.reason);
        },
        { once: true },
      );
      port.postMessage({ readProjectText: { id, path } });
    });
  }
  function receiveProjectText(answer: { id?: unknown; text?: unknown }) {
    if (typeof answer.id !== "number") return;
    const read = reads.get(answer.id);
    if (!read) return;
    reads.delete(answer.id);
    if (typeof answer.text === "string") read.resolve(answer.text);
    else read.reject(new Error("Couldn't read the document."));
  }
  // The preview bundle is large, so only .canvas and .base embeds load it.
  function showProjectDocument(start: ProjectDocumentStart) {
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = "/build/document-preview/preview.css";
    document.head.append(style);
    const target = document.createElement("div");
    container.append(target);
    documentContainer = target;
    const script = document.createElement("script");
    script.src = "/build/document-preview/preview.js";
    script.onload = () => {
      if (!retired)
        window.WorkSystemDocumentPreview?.render(
          target,
          start,
          readProjectText,
        );
    };
    script.onerror = () => {
      target.textContent = "Preview unavailable";
    };
    document.body.append(script);
  }
  function render() {
    if (retired || !started) return;
    if (unavailableFile) {
      const { name, source, frame } = unavailableFile;
      root.render(
        <PluginWidget
          plugin={{ name, displayName: name }}
          frame={frame}
          content={{ state: "unavailable", source }}
        />,
      );
      return;
    }
    if (deviceAllow) {
      const { name, displayName, fileName, header, frame } = deviceAllow;
      root.render(
        <PluginWidget
          plugin={{ name, displayName }}
          header={header}
          frame={frame}
          file={{ name: fileName, onOpen: () => action("default") }}
          content={{
            state: "allow",
            onReview: () => port.postMessage({ reviewDevicePermission: true }),
          }}
          onExpand={() => action("split")}
          onOpen={action}
          onCopyLink={() => action("copy")}
          onReload={() => action("reload")}
        />,
      );
      return;
    }
    if (fileChip !== undefined) {
      root.render(
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-5 max-w-full gap-1 rounded-sm bg-muted px-1 text-sm hover:bg-accent"
          onClick={() => action("default")}
        >
          <FileIcon path={fileChip} className="size-3.5 shrink-0" />
          <span className="truncate">{fileChip}</span>
        </Button>,
      );
      return;
    }
    const body = html !== undefined && (
      <iframe
        ref={(node) => {
          guest = node;
        }}
        title={saved?.name ?? "Plugin preview"}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
        srcDoc={html}
      />
    );
    if (saved) {
      const plugin = { name: saved.name, displayName: saved.name };
      if (phase === "checking")
        root.render(<PluginToolResultWidget state="checking" />);
      else if (phase === "unavailable")
        root.render(
          <PluginToolResultWidget
            state="unavailable"
            plugin={plugin}
            frame={saved.frame}
            source={saved.source}
          />,
        );
      else
        root.render(
          <PluginToolResultWidget
            state="verified"
            scope="saved"
            instanceKey={saved.source}
            plugin={plugin}
            frame={saved.frame}
            content={
              phase === "ready"
                ? { state: "ready", height }
                : { state: "loading" }
            }
          >
            {body}
          </PluginToolResultWidget>,
        );
      return;
    }
    if (!widget) {
      root.render(body);
      return;
    }
    const { name, header, frame, icon, size } = widget;
    root.render(
      <PluginWidget
        plugin={{
          name,
          displayName: widget.displayName ?? name,
          icon: icon && <PluginImage src={icon} className="size-full" />,
        }}
        header={header}
        frame={frame}
        size={size}
        file={{ name, onOpen: () => action("default") }}
        content={
          initialized ? { state: "ready", height } : { state: "loading" }
        }
        onExpand={() => action("split")}
        onOpen={action}
        onCopyLink={() => action("copy")}
        onReload={() => action("reload")}
        onDownload={initialized ? () => action("download") : undefined}
      >
        {body}
      </PluginWidget>,
    );
  }
  const observer = new ResizeObserver(() => {
    if (
      !started ||
      retired ||
      document.body.hidden ||
      (!widget &&
        !saved &&
        !unavailableFile &&
        !projectDocument &&
        !deviceAllow &&
        fileChip === undefined)
    )
      return;
    const outerHeight = Math.ceil(container.getBoundingClientRect().height);
    if (outerHeight > 0) port.postMessage({ widgetHeight: outerHeight });
  });
  observer.observe(container);
  function receiveGuestMessage({ data }: MessageEvent) {
    if (retired) return;
    // The host replaces a started Preview with the chip when its file needs a local folder.
    if (
      typeof data?.fileChip === "string" &&
      !saved &&
      !unavailableFile &&
      !deviceAllow
    ) {
      started = true;
      fileChip = data.fileChip;
      html = undefined;
      guest = null;
      document.documentElement.classList.toggle("dark", data.dark === true);
      flushSync(render);
      return;
    }
    if (widget && data?.widgetInitialized === true) {
      initialized = true;
      render();
      return;
    }
    if (saved && data?.resultReady) {
      phase = "ready";
      render();
      return;
    }
    if (typeof data?.contentHeight === "number") {
      height = data.contentHeight;
      render();
      return;
    }
    if (data?.jsonrpc !== "2.0") return;
    if (data.method === "ui/notifications/sandbox-resource-ready") {
      if (html !== undefined || typeof data.params?.html !== "string") return;
      html = data.params.html;
      flushSync(render);
    } else guest?.contentWindow?.postMessage(data, "*");
  }
  function proxyReady(channel: MessagePort) {
    channel.postMessage({
      jsonrpc: "2.0",
      method: "ui/notifications/sandbox-proxy-ready",
      params: {},
    });
  }
  port.onmessage = (event) => {
    const { data } = event;
    if (typeof data?.hidden === "boolean") {
      document.body.hidden = data.hidden;
      return;
    }
    if (data?.clear || typeof data?.label === "string") {
      retired = true;
      resultPort?.close();
      observer.disconnect();
      documentContainer?.remove();
      root.render(typeof data.label === "string" ? data.label : null);
      return;
    }
    if (retired) return;
    if (isIPad() && (data?.savedWidget || data?.deviceAllow)) {
      retired = true;
      event.ports[0]?.close();
      return;
    }
    if (!started && data?.projectDocument) {
      started = true;
      projectDocument = data.projectDocument;
      document.documentElement.classList.toggle(
        "dark",
        projectDocument?.dark === true,
      );
      if (projectDocument) showProjectDocument(projectDocument);
      return;
    }
    if (projectDocument) {
      if (data?.projectText) receiveProjectText(data.projectText);
      return;
    }
    if (!started && data?.unavailableFile) {
      started = true;
      unavailableFile = data.unavailableFile;
      document.documentElement.classList.toggle(
        "dark",
        unavailableFile?.dark === true,
      );
      flushSync(render);
      return;
    }
    if (!started && data?.deviceAllow) {
      started = true;
      deviceAllow = data.deviceAllow;
      document.documentElement.classList.toggle(
        "dark",
        deviceAllow?.dark === true,
      );
      flushSync(render);
      return;
    }
    if (data?.savedWidget) {
      resultPort?.close();
      resultPort = event.ports[0];
      saved = data.savedWidget;
      phase = data.state;
      html = undefined;
      height = undefined;
      started = true;
      document.documentElement.classList.toggle("dark", saved?.dark === true);
      flushSync(render);
      if (resultPort) {
        const activePort = resultPort;
        activePort.onmessage = (message) => {
          if (activePort === resultPort) receiveGuestMessage(message);
        };
        proxyReady(activePort);
      }
      return;
    }
    if (data?.start && !started) {
      started = true;
      widget = data.widget;
      if (!widget) document.documentElement.classList.add("legacy-preview");
      document.documentElement.classList.toggle("dark", widget?.dark === true);
      flushSync(render);
      proxyReady(port);
      return;
    }
    if (!saved) receiveGuestMessage(event);
  };
  addEventListener("message", ({ source, origin, data }) => {
    if (
      !guest ||
      source !== guest.contentWindow ||
      origin !== "null" ||
      data?.jsonrpc !== "2.0" ||
      data.method?.startsWith?.("ui/notifications/sandbox-")
    )
      return;
    (resultPort ?? port).postMessage(data);
  });
  addEventListener(
    "pagehide",
    () => {
      observer.disconnect();
      resultPort?.close();
      port.postMessage({ closed: true });
      port.close();
    },
    { once: true },
  );
  host.postMessage({ embedBind: proof }, location.origin, [channel.port2]);
}
