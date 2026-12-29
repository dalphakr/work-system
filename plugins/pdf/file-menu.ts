import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { app, host } from "./bridge";
import { type Controls, headerActions } from "./commands";

const capabilities = z.object({
  readerLayout: z.literal("ipad").optional(),
  fileMenu: z.boolean().optional(),
  printPdf: z.boolean().optional(),
});
const action = z.object({
  id: z.string(),
  revision: z.int().positive(),
  value: z.int().positive().optional(),
});
let revision = 0;

export function tabletReader() {
  return (
    capabilities.safeParse(app.getHostContext()?.["work-system/context"]).data
      ?.readerLayout === "ipad"
  );
}

export function useFileMenu(
  doc: PDFDocumentProxy,
  name: string | undefined,
  tools: Controls,
  width: number,
  tablet: boolean,
) {
  const [scope] = useState(
    () =>
      capabilities.safeParse(app.getHostContext()?.["work-system/context"])
        .data,
  );
  const [failed, setFailed] = useState(false);
  const [printing, setPrinting] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  const enabled = !!scope?.fileMenu && !failed;
  const items = headerActions(tools, tablet || width < 800, width < 900);
  // Only the serializable presentation changes the host menu revision.
  const payload = JSON.stringify({
    copy: false,
    print: !!scope?.printPdf,
    printing,
    items: items.map(({ run: _run, ...item }) => item),
  });
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
  });

  async function print() {
    if (!scope?.printPdf || active.current) return false;
    const request = new AbortController();
    active.current = request;
    setPrinting(true);
    try {
      const data = await doc.getData();
      request.signal.throwIfAborted();
      const file = new File([new Uint8Array(data)], name || "Document.pdf", {
        type: "application/pdf",
      });
      await host.request(
        { method: "work-system/files/print", params: { file } },
        z.object({ accepted: z.boolean() }),
        { signal: request.signal, timeout: 120000 },
      );
      return true;
    } finally {
      active.current = undefined;
      if (!request.signal.aborted) setPrinting(false);
    }
  }
  useEffect(
    () => () => {
      active.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (!enabled) return;
    const current = ++revision;
    app.fallbackRequestHandler = async (request) => {
      const params = action.safeParse(request.params).data;
      if (
        request.method !== "work-system/files/action" ||
        params?.revision !== current
      )
        return { accepted: false };
      if (params.id === ":print") return { accepted: await print() };
      const item = latest.current.find((item) => item.id === params.id);
      if (
        !item ||
        item.disabled ||
        (item.counter && (!params.value || params.value > item.counter.total))
      )
        return { accepted: false };
      item.run(params.value);
      return { accepted: true };
    };
    void host
      .request(
        {
          method: "work-system/files/menu",
          params: { ...JSON.parse(payload), revision: current },
        },
        z.object({}),
      )
      .catch(() => {
        if (revision === current) setFailed(true);
      });
    return () => {
      app.fallbackRequestHandler = undefined;
    };
  }, [enabled, payload]);
  useEffect(
    () => () => {
      if (!enabled) return;
      void host
        .request(
          {
            method: "work-system/files/menu",
            params: {
              revision: ++revision,
              print: false,
              copy: false,
              printing: false,
              items: [],
            },
          },
          z.object({}),
        )
        .catch(() => {});
    },
    [enabled],
  );
  return { enabled, print: scope?.printPdf ? print : undefined };
}
