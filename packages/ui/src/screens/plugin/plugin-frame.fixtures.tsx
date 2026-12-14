import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";

const frameDocument =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body class="m-0 flex h-full min-h-0 flex-col overflow-hidden"></body></html>';

/** Storybook only. Production loads the installed package in an isolated iframe and uses its bridge. */
export function PluginStoryFrame({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  return (
    <>
      <iframe
        title={title}
        data-slot="plugin-story-iframe"
        className="block size-full min-h-0 min-w-0 border-0"
        sandbox="allow-same-origin"
        srcDoc={frameDocument}
        onLoad={async ({ currentTarget: frame }) => {
          const doc = frame.contentDocument;
          if (!doc) return;
          const host = frame.ownerDocument;
          doc.documentElement.className = host.documentElement.className;
          doc.documentElement.classList.add("h-full");
          const pending: Promise<void>[] = [];
          for (const style of host.head.querySelectorAll(
            "style, link[rel=stylesheet]",
          )) {
            const copy = style.cloneNode(true);
            if (copy instanceof HTMLLinkElement) {
              if (style instanceof HTMLLinkElement) copy.href = style.href;
              pending.push(
                new Promise((resolve) => {
                  copy.onload = () => resolve();
                  copy.onerror = () => resolve();
                }),
              );
            }
            doc.head.append(copy);
          }
          await Promise.all(pending);
          if (frame.isConnected && frame.contentDocument === doc)
            setBody(doc.body);
        }}
      />
      {body && createPortal(children, body)}
    </>
  );
}
