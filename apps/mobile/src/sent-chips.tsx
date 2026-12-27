import { useQueries, useQuery } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  FileCodeIcon,
  FileTextIcon,
  ImageIcon,
  MusicIcon,
  VideoIcon,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { unavailable } from "./api";
import { useBlobUrl } from "./body";
import { inspect } from "./files/kinds";
import { readSlots } from "./read-slots";
import {
  fileDescription,
  type SentFile,
  splitFileName,
  visibleFiles,
} from "./sent-files";
import { type AttachmentBytes, download } from "./transfer";
import { useApp } from "./workspace";

const metadata = readSlots(2);

type FileChip = SentFile & { thumbnail: boolean };

// Use the same permission-checked metadata and image cache as the thread.
// Older servers without attachment states must authorize even the label.
function useSentFiles(files: readonly SentFile[], visible: boolean) {
  const { api } = useApp();
  const results = useQueries({
    queries: files.map(({ id }) => ({
      queryKey: ["files", c.attachment.name, { id }],
      enabled: visible,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        metadata(api, signal, () => api.call(c.attachment, { id }, signal)),
    })),
  });
  const chips: FileChip[] = [];
  for (const [i, file] of files.entries()) {
    const result = results[i];
    if (unavailable(result?.error)) continue;
    const info = result?.data;
    if (info && (!info.ready || info.id !== file.id)) continue;
    const name = info?.name || file.name;
    if (name)
      chips.push({
        id: file.id,
        name,
        thumbnail: !!(
          visible &&
          result?.isSuccess &&
          info?.preview &&
          info.size <= 5242880
        ),
      });
  }
  return chips;
}

function Thumbnail({ id }: { id: string }) {
  const { api } = useApp();
  const image = useQuery({
    queryKey: ["files", "inline", id],
    queryFn: ({ signal, client, queryKey }) =>
      download(
        api,
        id,
        signal,
        undefined,
        client.getQueryData<AttachmentBytes>(queryKey),
      ),
    gcTime: 15000,
    staleTime: 60000,
  });
  const url = useBlobUrl(
    image.isSuccess ? image.data.bytes : undefined,
    image.data?.preview,
  );
  const [broken, setBroken] = useState<string>();
  return url && url !== broken ? (
    <img src={url} alt="" onError={() => setBroken(url)} />
  ) : (
    <ImageIcon size={16} />
  );
}

function fileIcon(name: string) {
  const kind = inspect(name).kind;
  if (kind === "image") return ImageIcon;
  if (kind === "audio") return MusicIcon;
  if (kind === "video") return VideoIcon;
  if (/\.(?:tsx?|js|py|json)$/i.test(name)) return FileCodeIcon;
  return FileTextIcon;
}

export function SentFileLink({
  files,
  visible,
  label,
  body,
  open,
  children,
}: {
  files: SentFile[];
  visible: boolean;
  label: string;
  body: string;
  open: () => void;
  children: ReactNode;
}) {
  const chips = useSentFiles(files, visible);
  return (
    <button
      type="button"
      className="feed-link"
      aria-label={[label, fileDescription(chips)].filter(Boolean).join(", ")}
      aria-description={body || undefined}
      onClick={open}
    >
      {children}
      {chips.length > 0 && <SentChips files={chips} first={!body} />}
    </button>
  );
}

function SentChips({ files, first }: { files: FileChip[]; first: boolean }) {
  const line = useRef<HTMLSpanElement>(null);
  const sizes = useRef<HTMLSpanElement>(null);
  const [count, setCount] = useState(1);
  useLayoutEffect(() => {
    const row = line.current;
    const measure = sizes.current;
    if (!row || !measure || !files.length) return;
    const fit = () => {
      const widths: number[] = [];
      const overflow: number[] = [];
      for (const chip of measure.children) {
        const list = chip.classList.contains("more") ? overflow : widths;
        list.push(chip.getBoundingClientRect().width);
      }
      setCount(
        visibleFiles(
          row.getBoundingClientRect().width,
          parseFloat(getComputedStyle(row).columnGap),
          widths,
          overflow,
        ),
      );
    };
    fit();
    // The inner widths also change on font load and Dynamic Type changes.
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [files]);

  return (
    <span
      className={first ? "att-line first" : "att-line"}
      aria-hidden
      ref={line}
    >
      <span className="att-sizes" ref={sizes}>
        {files.map((file) => (
          <span className="att-size" key={file.id} data-label={file.name}>
            <span className="icon" />
          </span>
        ))}
        {files.slice(1).map((file, i) => (
          <span
            className="att-size more"
            key={file.id}
            data-label={`+${files.length - i - 1}`}
          />
        ))}
      </span>
      {files.slice(0, count).map(({ id, name, thumbnail }) => {
        const [stem, extension] = splitFileName(name);
        const Icon = fileIcon(name);
        return (
          <span className="att-chip" key={id}>
            <span className="icon">
              {thumbnail ? (
                <Thumbnail id={id} />
              ) : (
                <Icon size={16} strokeWidth={2} />
              )}
            </span>
            <span className="name">
              <span className="stem">{stem}</span>
              <span className="ext">{extension}</span>
            </span>
          </span>
        );
      })}
      {files.length > count && (
        <span className="att-chip more">+{files.length - count}</span>
      )}
    </span>
  );
}
