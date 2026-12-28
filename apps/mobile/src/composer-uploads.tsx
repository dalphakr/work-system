import { maxAttachmentBytes } from "@work-system/protocol/conversations";
import {
  CheckIcon,
  FileTextIcon,
  PaperclipIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { messageOf, type Workspace } from "./api";
import { FileLabel } from "./composer-file-lines";
import { uploadInset } from "./composer-layout";
import {
  inPickerOrder,
  uploadBlocker,
  uploadFailure,
  uploadPercent,
} from "./composer-uploads-state";
import type { Draft } from "./drafts";
import { randomId } from "./native";
import { fileSize, type Upload as Transfer, upload } from "./transfer";
import { IconButton } from "./ui";
import { useApp } from "./workspace";

type Attachment = Draft["files"][number];
type Upload = Transfer & { preceding: ReadonlySet<string> };
// A transfer can finish while another editor is mounted. Hold the local
// preview only for the lifetime of its in-memory draft attachment.
const previews = new WeakMap<Attachment, File>();
function Thumbnail({ file, percent }: { file?: File; percent?: number }) {
  const source =
    file && /^image\/(png|jpeg|webp|gif)$/.test(file.type) ? file : undefined;
  const preview = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!source || !preview.current) return;
    const src = URL.createObjectURL(source);
    preview.current.src = src;
    return () => URL.revokeObjectURL(src);
  }, [source]);
  return (
    <span aria-hidden className="m-upload-preview">
      {source ? <img alt="" ref={preview} /> : <FileTextIcon size={20} />}
      {percent !== undefined && (
        <svg aria-hidden="true" className="m-upload-ring" viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="9" pathLength="100" />
          <circle
            cx="12"
            cy="12"
            r="9"
            pathLength="100"
            strokeDasharray={`${percent} 100`}
          />
        </svg>
      )}
    </span>
  );
}

type Attention = NonNullable<ReturnType<typeof uploadBlocker>> & {
  press: number;
};

// Only move the attachment strip and card, never the timeline or the page.
function revealUpload(tile: HTMLElement) {
  const strip = tile.closest<HTMLElement>(".m-upload-list");
  const card = tile.closest<HTMLElement>(".m-compose-card");
  if (strip && strip.scrollWidth > strip.clientWidth) {
    const item = tile.getBoundingClientRect();
    const box = strip.getBoundingClientRect();
    if (item.left < box.left) strip.scrollLeft += item.left - box.left - 10;
    else if (item.right > box.right)
      strip.scrollLeft += item.right - box.right + 10;
  }
  if (!card || card.scrollHeight <= card.clientHeight) return;
  if (card.hasAttribute("data-pin-upload") && tile.closest(".m-upload-pin")) {
    if (card.hasAttribute("data-more-below"))
      card.scrollTop = card.scrollHeight;
    return;
  }
  const top = card.getBoundingClientRect().top + uploadInset(card);
  const bottom = card
    .querySelector(
      card.hasAttribute("data-wrap-fields")
        ? ".m-compose-tools"
        : ".m-compose-actions",
    )
    ?.getBoundingClientRect().top;
  if (bottom === undefined) return;
  const item = tile.getBoundingClientRect();
  if (item.top < top || item.height > bottom - top)
    card.scrollTop += item.top - top - 10;
  else if (item.bottom > bottom) card.scrollTop += item.bottom - bottom + 8;
}

export function UploadStrip({
  files,
  jobs,
  remove,
  retry,
  disabled,
  attention,
}: {
  files: Attachment[];
  jobs: Upload[];
  remove: (id: string) => void;
  retry: (job: Upload) => void;
  disabled: boolean;
  attention?: Attention;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [pinned, ...failed] = jobs.filter((v) => v.error);
  const strip = jobs.reduce<(Attachment | Upload)[]>(
    (list, job) => (job.error ? list : inPickerOrder(list, job, job.preceding)),
    files,
  );
  const last = strip.at(-1)?.id;
  const firstError = pinned?.id;
  const listId = useId();
  const [openFor, setOpenFor] = useState<string>();
  const expanded = !!firstError && openFor === firstError;
  useLayoutEffect(() => {
    if (!firstError || !last) setOpenFor(undefined);
  }, [firstError, last]);
  const previousError = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const showError = firstError && previousError.current !== firstError;
    previousError.current = firstError;
    const tile = root.current?.querySelector<HTMLElement>(
      showError ? ".m-upload-pin > li" : ".m-upload-list > li:last-child",
    );
    if (tile && (expanded || tile.offsetHeight)) revealUpload(tile);
  }, [last, firstError, expanded]);
  useLayoutEffect(() => {
    if (!attention || !root.current) return;
    setOpenFor(undefined);
    const tile = Array.from(
      root.current.querySelectorAll<HTMLElement>(".m-upload-tile"),
    ).find((item) => attention.ids.includes(item.id));
    if (tile) revealUpload(tile);
  }, [attention]);

  function tile(item: Attachment | Upload) {
    const job = "file" in item ? item : undefined;
    const file = "file" in item ? item.file : item;
    const error = job?.error;
    const percent =
      job && !error ? uploadPercent(job.offset, job.file.size) : undefined;
    const hint =
      job && attention?.ids.includes(job.id) ? (
        <strong className="m-upload-next">{attention.hint}</strong>
      ) : null;
    const removeButton = (
      <IconButton
        className="m-upload-remove"
        icon={XIcon}
        label={`Remove ${file.name}`}
        disabled={disabled}
        onClick={() => remove(item.id)}
      />
    );
    return (
      <li
        key={item.id}
        id={item.id}
        className="m-upload-tile"
        aria-label={file.name}
      >
        <Thumbnail
          file={"file" in item ? item.file : previews.get(item)}
          percent={percent}
        />
        {job && error ? (
          <>
            <span className="m-upload-name" dir="auto">
              <FileLabel name={file.name} />
            </span>
            <small
              className="m-upload-reason"
              id={`upload-error-${item.id}`}
              role="alert"
            >
              {uploadFailure(error)}
            </small>
            {hint}
            <div className="m-upload-actions">
              <button
                type="button"
                className="m-icon m-upload-retry"
                aria-label={`Try again, ${file.name}`}
                aria-describedby={`upload-error-${item.id}`}
                disabled={disabled}
                onClick={() => retry(job)}
              >
                <RotateCwIcon aria-hidden size={18} />
                <span>Try again</span>
              </button>
              {removeButton}
            </div>
          </>
        ) : (
          <>
            <span className="m-upload-text">
              <span dir="auto">
                <FileLabel name={file.name} />
              </span>
              {percent !== undefined ? (
                <small>Uploading… {percent}%</small>
              ) : (
                <small className="m-upload-ready">
                  <CheckIcon aria-hidden size="1em" />
                  <span className="sr-only">Uploaded </span>
                  {file.size !== undefined && fileSize(file.size)}
                </small>
              )}
              {hint}
            </span>
            {removeButton}
          </>
        )}
      </li>
    );
  }
  return (
    <div className="m-uploads" ref={root}>
      <div className="m-upload-announcement" role="status" aria-atomic="true">
        {attention && <span key={attention.press}>{attention.message}</span>}
      </div>
      {pinned && (
        <ul
          aria-label="Attachments that need attention"
          className="m-upload-errors m-upload-pin"
        >
          {tile(pinned)}
        </ul>
      )}
      {!!failed.length && (
        <ul
          aria-label="More attachments that need attention"
          className="m-upload-errors"
        >
          {failed.map(tile)}
        </ul>
      )}
      {firstError && !!strip.length && (
        <button
          type="button"
          className="m-upload-count"
          aria-controls={listId}
          aria-expanded={expanded}
          onClick={() => setOpenFor(expanded ? undefined : firstError)}
        >
          <PaperclipIcon size={12} aria-hidden />+{strip.length}{" "}
          {strip.length === 1 ? "attachment" : "attachments"}
        </button>
      )}
      {!!strip.length && (
        <ul id={listId} aria-label="Attachments" className="m-upload-list">
          {strip.map(tile)}
        </ul>
      )}
    </div>
  );
}

// A native File belongs to its authenticated session. Keep only interrupted
// transfers in memory while visiting another screen. A newly opened editor
// must never inherit files from an abandoned edit.
const paused = new WeakMap<Workspace, Map<string, Upload[]>>();
export function useUploads(
  place: string | undefined,
  complete: (file: Attachment, preceding: ReadonlySet<string>) => void,
) {
  const ui = useApp();
  const [jobs, setJobs] = useState<Upload[]>(() =>
    place ? (paused.get(ui.api)?.get(place) ?? []) : [],
  );
  const [attention, notify] = useState<Attention>();
  const controllers = useRef(new Map<string, AbortController>());
  const current = useRef(jobs);
  function replace(next: Upload[]) {
    const previous = current.current;
    current.current = next;
    // Save every acknowledged offset for resume. Only repaint the editor
    // when a visible percentage, error or attachment actually changes.
    if (
      previous.length !== next.length ||
      next.some(
        (job, i) =>
          job.id !== previous[i]?.id || job.error !== previous[i]?.error,
      )
    ) {
      // A completed sibling or a retry must not erase the reason why
      // an earlier Send was refused while another upload still blocks it.
      notify((previous) => {
        if (!previous) return;
        const blocker = uploadBlocker(next);
        return blocker ? { ...blocker, press: previous.press } : undefined;
      });
    } else if (
      next.every(
        (job, i) =>
          uploadPercent(job.offset, job.file.size) ===
          uploadPercent(previous[i]?.offset ?? 0, job.file.size),
      )
    )
      return;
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
      const attachment = {
        id: job.id,
        name: job.file.name,
        size: job.file.size,
        image: /^image\/(png|jpeg|webp|gif)$/.test(job.file.type),
      };
      if (attachment.image) previews.set(attachment, job.file);
      complete(attachment, job.preceding);
      replace(current.current.filter((v) => v.id !== job.id));
    } catch (error) {
      change({ error: messageOf(error) });
    } finally {
      if (active.get(job.id) === abort) active.delete(job.id);
    }
  }
  function add(files: File[], existing: Attachment[], inlineCount: number) {
    const count = existing.length + inlineCount;
    for (const file of files) {
      if (file.size > maxAttachmentBytes) {
        ui.toast(`${file.name} is over 100 MB.`);
        continue;
      }
      if (count + current.current.length >= 10) {
        ui.toast("You can attach up to 10 files.");
        break;
      }
      const preceding = new Set(
        [...existing, ...current.current].map((item) => item.id),
      );
      const job = { id: randomId(), file, offset: 0, ready: false, preceding };
      replace([...current.current, job]);
      void start(job);
    }
  }
  return {
    jobs,
    cancel,
    start,
    add,
    attention,
    blockedWhy: uploadBlocker(jobs)?.message,
    warnIfPending() {
      const blocker = uploadBlocker(current.current);
      if (!blocker) return false;
      notify((last) => ({ ...blocker, press: (last?.press ?? 0) + 1 }));
      return true;
    },
  };
}
