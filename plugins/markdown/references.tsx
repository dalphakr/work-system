import type { MarkdownReference } from "@work-system/markdown";
import {
  pluginBridge,
  pluginBridgeResults,
} from "@work-system/protocol/plugins";
import { Button } from "@work-system/ui/components/ui/button";
import { FileMentionChip } from "@work-system/ui/patterns/files/file-picker";
import {
  BlocksIcon,
  FileAudioIcon,
  FileIcon,
  FileImageIcon,
  FileTextIcon,
  FileVideoIcon,
  FolderIcon,
  LockIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { type connectHost, HostError } from "./bridge";

type Host = Pick<ReturnType<typeof connectHost>, "request">;
const resolveMethod = "work-system/links.resolve";
const embedMethod = "work-system/embed.create";
const openMethod = "work-system/open";
type Link = z.output<
  (typeof pluginBridgeResults)[typeof resolveMethod]
>["items"][number];
type Embed = z.output<(typeof pluginBridgeResults)[typeof embedMethod]>;
type Gesture = z.input<(typeof pluginBridge)[typeof openMethod]>["gesture"];
const icons = new Map([
  ["blocks", BlocksIcon],
  ["file", FileIcon],
  ["file-audio", FileAudioIcon],
  ["file-image", FileImageIcon],
  ["file-text", FileTextIcon],
  ["file-video", FileVideoIcon],
  ["folder", FolderIcon],
]);

export function documentReferences(host: Host) {
  const pending = new Map<string, (link: Link | undefined) => void>();
  const links = new Map<string, Promise<Link | undefined>>();
  const observers = new Map<string, (height: number) => void>();
  const savedListeners = new Set<() => void>();

  async function resolveLinks(targets: string[]) {
    const params = pluginBridge[resolveMethod].parse({ targets });
    const { items } = pluginBridgeResults[resolveMethod].parse(
      await host.request(resolveMethod, params),
    );
    if (items.length !== targets.length)
      throw new Error("Unexpected reference count.");
    return items;
  }

  async function flush() {
    const entries = Array.from(pending.entries());
    pending.clear();
    for (let left = 0; left < entries.length; left += 200) {
      const batch = entries.slice(left, left + 200);
      try {
        const items = await resolveLinks(batch.map(([target]) => target));
        batch.forEach(([, resolve], i) => {
          resolve(items[i]);
        });
      } catch {
        batch.forEach(([target, resolve]) => {
          links.delete(target);
          resolve(undefined);
        });
      }
    }
  }

  return {
    async resolveProjectIssues(identifiers: string[]) {
      const allowed = new Set<string>();
      for (let start = 0; start < identifiers.length; start += 200) {
        const batch = identifiers.slice(start, start + 200);
        const items = await resolveLinks(batch.map((id) => `issue://${id}`));
        for (const [index, identifier] of batch.entries()) {
          const item = items[index];
          if (item?.found && item.kind === "thread") allowed.add(identifier);
        }
      }
      return allowed;
    },
    openChip(target: string, gesture: Gesture) {
      void host
        .request(
          openMethod,
          pluginBridge[openMethod].parse({ target, element: "chip", gesture }),
        )
        .catch(() => {});
    },
    resolve(target: string) {
      const cached = links.get(target);
      if (cached) return cached;
      const link = new Promise<Link | undefined>((resolve) => {
        if (!pending.size) queueMicrotask(() => void flush());
        pending.set(target, resolve);
      });
      links.set(target, link);
      return link;
    },
    async embed(markdown: string) {
      const input = pluginBridge[embedMethod].parse({ markdown });
      const result = pluginBridgeResults[embedMethod].parse(
        await host.request(embedMethod, input),
      );
      const url = new URL(result.url);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
      )
        throw new Error("Invalid Preview address.");
      return result;
    },
    listen(id: string, callback: (height: number) => void) {
      observers.set(id, callback);
      return () => {
        observers.delete(id);
      };
    },
    resize(id: string, height: number) {
      observers.get(id)?.(height);
    },
    // The host embeds only what the saved document declares, so an embed added since the last
    // save loads after the next save.
    documentSaved() {
      for (const listener of savedListeners) listener();
    },
    onDocumentSaved(listener: () => void) {
      savedListeners.add(listener);
      return () => {
        savedListeners.delete(listener);
      };
    },
  };
}

type References = ReturnType<typeof documentReferences>;

export function DocumentReference({
  reference,
  bridge,
}: {
  reference: MarkdownReference;
  bridge: References;
}) {
  if (reference.kind === "link") {
    if (reference.target.startsWith("#")) {
      return (
        <a href={reference.target}>{reference.label ?? reference.target}</a>
      );
    }
    if (reference.directive)
      return (
        <HostDirective
          key={reference.target}
          reference={reference}
          directive={reference.directive}
          bridge={bridge}
        />
      );
    return (
      <HostLink key={reference.target} reference={reference} bridge={bridge} />
    );
  }
  return (
    <HostEmbed key={reference.markdown} reference={reference} bridge={bridge} />
  );
}

function useHostLink(bridge: References, target: string) {
  const [link, setLink] = useState<Link>();
  useEffect(() => {
    let active = true;
    setLink(undefined);
    void bridge.resolve(target).then((result) => {
      if (active) setLink(result);
    });
    return () => {
      active = false;
    };
  }, [bridge, target]);
  return link;
}

// 06 FM-02 (P-313): an app directive shows its card only once the host
// confirms the file or thread for this viewer. Until then it keeps the source.
// A thread the viewer can't see, or one that doesn't exist, shows the Private
// conversation chip in the card (01 D-43, P-317).
function HostDirective({
  reference,
  directive,
  bridge,
}: {
  reference: MarkdownReference;
  directive: NonNullable<MarkdownReference["directive"]>;
  bridge: References;
}) {
  const link = useHostLink(bridge, reference.target);
  const shown = link?.found
    ? link.kind === "file" || link.kind === "thread"
    : link?.conversation === true;
  if (!shown) return directive.fallback;
  return directive.card(
    <HostLink
      reference={{ ...reference, directive: undefined }}
      bridge={bridge}
      confirmed={link}
    />,
  );
}

function HostLink({
  reference,
  bridge,
  confirmed,
}: {
  reference: MarkdownReference;
  bridge: References;
  confirmed?: Link;
}) {
  const resolved = useHostLink(bridge, reference.target);
  const link = confirmed ?? resolved;
  const gesture = useRef<Gesture>("click");
  if (link?.found && (link.kind === "file" || link.kind === "app")) {
    const Icon =
      icons.get(link.icon) ?? (link.kind === "app" ? BlocksIcon : undefined);
    const icon = /^<svg(?:\s|>)/u.test(link.icon.trim()) ? (
      <img
        src={`data:image/svg+xml,${encodeURIComponent(link.icon)}`}
        alt=""
        className="size-3.5 shrink-0"
      />
    ) : Icon ? (
      <Icon aria-hidden />
    ) : undefined;
    return (
      <span
        data-markdown-host-chip={reference.target}
        onClickCapture={(event) => {
          gesture.current =
            event.detail === 0
              ? "keyboard"
              : event.metaKey || event.ctrlKey
                ? "modifierClick"
                : "click";
        }}
        onAuxClickCapture={() => {
          gesture.current = "middleClick";
        }}
      >
        <FileMentionChip
          path={reference.target.replace(/^\[\[|\]\]$/gu, "")}
          label={
            typeof reference.label === "string" && reference.label
              ? reference.label
              : link.name
          }
          icon={icon}
          onLongPress={() => bridge.openChip(reference.target, "longPress")}
          onOpen={() => bridge.openChip(reference.target, gesture.current)}
        />
      </span>
    );
  }
  if (link?.found === false && link.conversation) {
    return (
      <button
        type="button"
        className="inline-flex cursor-pointer items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground align-baseline"
        data-markdown-host-target={reference.target}
        data-markdown-host-element="link"
      >
        <LockIcon className="size-3 shrink-0" aria-hidden="true" />
        <span>Private conversation</span>
      </button>
    );
  }
  const missingWiki =
    link?.found === false && reference.target.startsWith("[[");
  return (
    <button
      type="button"
      className={
        link?.found
          ? "cursor-pointer text-primary underline underline-offset-2"
          : missingWiki
            ? "cursor-pointer text-left text-muted-foreground"
            : "cursor-pointer text-left"
      }
      data-markdown-host-target={reference.target}
      data-markdown-host-element={
        link?.found && link.kind !== "link" ? "chip" : "link"
      }
    >
      {link?.found
        ? link.kind === "thread"
          ? link.name
          : (reference.label ?? link.name)
        : missingWiki
          ? (reference.label ?? reference.target.slice(2, -2))
          : reference.markdown}
    </button>
  );
}

function HostEmbed({
  reference,
  bridge,
}: {
  reference: MarkdownReference;
  bridge: References;
}) {
  const position = useRef<HTMLSpanElement>(null);
  const [embed, setEmbed] = useState<Embed>();
  const [height, setHeight] = useState<number>();
  const [failed, setFailed] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    let stopRetry: (() => void) | undefined;
    const anchor = position.current;
    setEmbed(undefined);
    setHeight(undefined);
    setFailed(false);
    setUnavailable(false);
    if (!anchor) return;
    function load() {
      void bridge
        .embed(reference.markdown)
        .then((result) => {
          if (active) setEmbed(result);
        })
        .catch((error: unknown) => {
          if (!active) return;
          if (
            !(
              error instanceof HostError &&
              ["not_found", "forbidden"].includes(error.code)
            )
          ) {
            setFailed(true);
            return;
          }
          setUnavailable(true);
          if (error.code === "not_found")
            stopRetry = bridge.onDocumentSaved(() =>
              setAttempt((value) => value + 1),
            );
        });
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      load();
    });
    if (attempt) load();
    else observer.observe(anchor);
    return () => {
      active = false;
      observer.disconnect();
      stopRetry?.();
    };
  }, [attempt, bridge, reference.markdown]);
  useEffect(() => {
    if (embed) return bridge.listen(embed.id, setHeight);
  }, [bridge, embed]);
  return (
    <span className="block" ref={position}>
      {embed ? (
        <iframe
          className="block w-full border-0"
          title={
            typeof reference.label === "string" && reference.label
              ? reference.label
              : "Markdown preview"
          }
          src={embed.url}
          sandbox="allow-scripts"
          style={{ height: height ?? 120 }}
        />
      ) : failed ? (
        <span className="flex items-center justify-between gap-2 rounded-lg border p-2">
          <span role="alert" className="text-sm">
            Couldn't load Markdown
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </Button>
        </span>
      ) : unavailable ? (
        <span className="text-muted-foreground">
          {reference.label || reference.markdown}
        </span>
      ) : reference.kind === "image" ? (
        reference.label
      ) : (
        reference.markdown
      )}
    </span>
  );
}
