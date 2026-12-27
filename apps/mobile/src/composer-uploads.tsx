import { maxAttachmentBytes } from "@work-system/protocol/conversations";
import { FileIcon, RotateCwIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { messageOf, type Workspace } from "./api";
import type { Draft } from "./drafts";
import { randomId } from "./native";
import { fileSize, type Upload, upload } from "./transfer";
import { IconButton } from "./ui";
import { useApp } from "./workspace";

type Attachment = Draft["files"][number];
function Thumbnail({ file, percent }: { file?: File; percent?: number }) {
  const [url, set] = useState<string>();
  useEffect(() => {
    if (!file || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return;
    const src = URL.createObjectURL(file);
    set(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return (
    <span aria-hidden className="m-upload-preview">
      {url ? <img alt="" src={url} /> : <FileIcon size={20} />}
      {percent !== undefined && (
        <svg aria-hidden="true" width="28" height="28" viewBox="0 0 28 28">
          <circle
            cx="14"
            cy="14"
            r="11"
            pathLength="100"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray={`${percent} 100`}
          />
        </svg>
      )}
    </span>
  );
}

export function UploadStrip({
  files,
  jobs,
  remove,
  retry,
  disabled,
}: {
  files: Attachment[];
  jobs: Upload[];
  remove: (id: string) => void;
  retry: (job: Upload) => void;
  disabled: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  const last = jobs.at(-1)?.id ?? files.at(-1)?.id;
  const failed = jobs.find((v) => v.error)?.id;
  useLayoutEffect(() => {
    const el = list.current;
    const tile =
      el && Array.from(el.children).find((v) => v.id === (failed ?? last));
    if (el && tile instanceof HTMLElement)
      el.scrollLeft = tile.offsetLeft + tile.offsetWidth - el.clientWidth;
  }, [last, failed]);
  if (!files.length && !jobs.length) return null;
  return (
    <div ref={list} className="m-upload-list">
      {files.map((f) => (
        <div id={f.id} key={f.id}>
          <Thumbnail />
          <span>
            {f.name}
            <small>{f.size !== undefined && fileSize(f.size)}</small>
          </span>
          <IconButton
            icon={XIcon}
            label={`Remove ${f.name}`}
            disabled={disabled}
            onClick={() => remove(f.id)}
          />
        </div>
      ))}
      {jobs.map((job) => {
        const percent = Math.floor(
          (job.offset / Math.max(1, job.file.size)) * 100,
        );
        return (
          <div id={job.id} key={job.id}>
            <Thumbnail
              file={job.file}
              percent={job.error ? undefined : percent}
            />
            <span>
              {job.file.name}
              <small role={job.error ? "alert" : undefined}>
                {job.error || `Uploading… ${percent}%`}
              </small>
            </span>
            {job.error && (
              <IconButton
                icon={RotateCwIcon}
                label="Retry upload"
                onClick={() => retry(job)}
              />
            )}
            <IconButton
              icon={XIcon}
              label={`Cancel ${job.file.name}`}
              onClick={() => remove(job.id)}
            />
          </div>
        );
      })}
    </div>
  );
}

// A native File belongs to its authenticated session. Keep only interrupted
// transfers in memory while visiting another screen. A newly opened editor
// must never inherit files from an abandoned edit.
const paused = new WeakMap<Workspace, Map<string, Upload[]>>();
export function useUploads(
  place: string | undefined,
  complete: (file: Attachment) => void,
) {
  const ui = useApp();
  const [jobs, setJobs] = useState<Upload[]>(() =>
    place ? (paused.get(ui.api)?.get(place) ?? []) : [],
  );
  const controllers = useRef(new Map<string, AbortController>());
  const current = useRef(jobs);
  function replace(next: Upload[]) {
    current.current = next;
    setJobs(next);
  }
  useLayoutEffect(() => {
    const active = controllers.current;
    if (place) {
      paused.get(ui.api)?.delete(place);
      for (const job of current.current) if (!job.error) void start(job);
    }
    return () => {
      for (const item of active.values()) item.abort();
      active.clear();
      if (place && !ui.api.lifetime.signal.aborted && current.current.length) {
        const entries = paused.get(ui.api) ?? new Map<string, Upload[]>();
        entries.set(place, current.current);
        paused.set(ui.api, entries);
      }
    };
  }, [ui.api, place]);
  function cancel(id: string) {
    controllers.current.get(id)?.abort();
    replace(current.current.filter((v) => v.id !== id));
  }
  async function start(job: Upload) {
    const active = controllers.current;
    if (active.has(job.id)) return;
    const abort = new AbortController();
    active.set(job.id, abort);
    function change(patch: Partial<Upload>) {
      if (!abort.signal.aborted && !ui.api.lifetime.signal.aborted)
        replace(
          current.current.map((v) =>
            v.id === job.id ? { ...v, ...patch } : v,
          ),
        );
    }
    change({ error: undefined });
    try {
      await upload(ui.api, ui.me, job, abort.signal, (offset) =>
        change({ offset }),
      );
      if (abort.signal.aborted || ui.api.lifetime.signal.aborted) return;
      complete({
        id: job.id,
        name: job.file.name,
        size: job.file.size,
        image: /^image\/(png|jpeg|webp|gif)$/.test(job.file.type),
      });
      replace(current.current.filter((v) => v.id !== job.id));
    } catch (error) {
      change({ error: messageOf(error) });
    } finally {
      if (active.get(job.id) === abort) active.delete(job.id);
    }
  }
  function add(files: File[], count: number) {
    for (const file of files) {
      if (file.size > maxAttachmentBytes) {
        ui.toast(`${file.name} is over 100 MB.`);
        continue;
      }
      if (count + current.current.length >= 10) {
        ui.toast("You can attach up to 10 files.");
        break;
      }
      const job = { id: randomId(), file, offset: 0, ready: false };
      replace([...current.current, job]);
      void start(job);
    }
  }
  return {
    jobs,
    cancel,
    start,
    add,
    pending: () => current.current.length > 0,
  };
}
