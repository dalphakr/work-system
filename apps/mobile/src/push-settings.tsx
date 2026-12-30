import {
  BellIcon,
  BellOffIcon,
  CircleAlertIcon,
  EyeIcon,
  EyeOffIcon,
  LoaderCircleIcon,
  RotateCwIcon,
} from "lucide-react";
import {
  type MouseEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isForeground, observe } from "./native";
import { useLargeReaderText } from "./reader-text";
import { useApp } from "./workspace";
import "./push-settings.css";

const quietInterval = 600;

function usableBottom(scroll: HTMLElement) {
  return (
    scroll.getBoundingClientRect().bottom -
    Number.parseFloat(getComputedStyle(scroll).paddingBottom)
  );
}

// Removing the manual route can move Chromium's scroll anchor. Keep the
// offset for just the replacement frame and allow ordinary scrolling again.
function retainProgress(area: HTMLElement) {
  const scroll = area.closest<HTMLElement>(".m-scroll");
  if (!scroll) return;
  const offset = scroll.scrollTop;
  const anchor = scroll.style.getPropertyValue("overflow-anchor");
  scroll.style.setProperty("overflow-anchor", "none");
  const restore = () => scroll.style.setProperty("overflow-anchor", anchor);
  const frame = requestAnimationFrame(() => {
    const progress = area
      .querySelector(".push-progress")
      ?.getBoundingClientRect();
    if (progress) {
      const y = scroll.scrollTop + progress.top;
      scroll.scrollTop = Math.max(
        y + progress.height - usableBottom(scroll),
        Math.min(offset, y - scroll.getBoundingClientRect().top),
      );
    }
    restore();
  });
  return () => {
    cancelAnimationFrame(frame);
    restore();
  };
}

// Keep the original hit area inert until the request and repeated touches
// have both finished. Other controls, including previews, remain live.
function useActionHold<T extends HTMLElement>(previewRisk: boolean) {
  const area = useRef<T>(null);
  const stop = useRef<(() => void) | null>(null);
  const [hold, setHold] = useState<{
    height: number;
    label: string;
    previewRisk: boolean;
  }>();
  const previous = useRef<DOMRect | undefined>(undefined);
  useLayoutEffect(() => () => stop.current?.(), []);
  useLayoutEffect(() => {
    const before = previous.current;
    const el = area.current;
    const scroll = el?.closest(".m-scroll");
    previous.current = undefined;
    if (!before || !el || !scroll) return;
    const top = scroll.getBoundingClientRect().top;
    const after = el.getBoundingClientRect();
    if (
      before.top < top &&
      before.bottom > top &&
      after.bottom < before.bottom
    ) {
      scroll.scrollTop -= Math.min(
        before.bottom - after.bottom,
        top - before.top,
      );
    }
  }, [hold]);

  function run(
    event: MouseEvent<HTMLButtonElement>,
    label: string,
    task: () => Promise<void>,
    focus: HTMLElement | null,
    keepPosition = false,
  ) {
    const el = area.current;
    if (!el || stop.current) return;
    const restoreScroll = keepPosition ? retainProgress(el) : undefined;
    const action = event.currentTarget;
    const box = action.getBoundingClientRect();
    const hit = Number.parseFloat(getComputedStyle(action, "::after").height);
    const extra = Math.max(0, (hit - box.height) / 2);
    const fingers = new Set<number>();
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    const keyboard = event.detail === 0;
    let until = keyboard ? 0 : performance.now() + quietInterval;
    let timer: number | undefined;
    let complete = false;
    function finish() {
      window.clearTimeout(timer);
      if (events.signal.aborted || !complete || fingers.size || !isForeground())
        return;
      const remaining = until - performance.now();
      if (remaining > 0) {
        timer = window.setTimeout(finish, remaining);
        return;
      }
      stop.current?.();
      previous.current = el?.getBoundingClientRect();
      setHold(undefined);
    }
    function release(e: PointerEvent) {
      if (!fingers.delete(e.pointerId)) return;
      until = performance.now() + quietInterval;
      finish();
    }
    function visibility() {
      if (!isForeground()) fingers.clear();
      else until = performance.now() + quietInterval;
      finish();
    }
    window.addEventListener(
      "pointerdown",
      (e) => {
        if (
          e.clientX < box.left - 1 ||
          e.clientX > box.right + 1 ||
          e.clientY < box.top - extra - 1 ||
          e.clientY > box.bottom + extra + 1
        )
          return;
        fingers.add(e.pointerId);
        window.clearTimeout(timer);
      },
      options,
    );
    window.addEventListener("pointerup", release, options);
    window.addEventListener("pointercancel", release, options);
    document.addEventListener("visibilitychange", visibility, options);
    const unsubscribe = observe(({ event }) => {
      if (event === "resume" || event === "pause") visibility();
    });
    stop.current = () => {
      events.abort();
      unsubscribe();
      restoreScroll?.();
      window.clearTimeout(timer);
      stop.current = null;
    };
    setHold({ height: el.getBoundingClientRect().height, label, previewRisk });
    if (keyboard && document.activeElement === action)
      focus?.focus({ preventScroll: true });
    void task().finally(() => {
      complete = true;
      finish();
    });
  }
  return { area, hold, run };
}

function reveal(action: HTMLElement | null) {
  const scroll = action?.closest<HTMLElement>(".m-scroll");
  if (!action || !scroll) return;
  const edge = usableBottom(scroll);
  const excess = action.getBoundingClientRect().bottom + 12 - edge;
  if (excess > 0) scroll.scrollTop += excess;
}

export function PushSettings() {
  const { api, pushAlerts: push } = useApp();
  const large = useLargeReaderText();
  const ios = api.platform === "ios";
  const device = ios ? "iPhone" : "phone";
  const id = useId();
  const delivery = useActionHold<HTMLFieldSetElement>(push.previewRisk);
  const saving = useActionHold<HTMLDivElement>(push.previewRisk);
  const preview = useRef<HTMLButtonElement>(null);
  const resolve = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const busy = delivery.hold;
  const state = busy ? "pending" : push.state;
  const failed = state === "failed";
  const settingsError = state === "denied" && push.settingsError;
  const status = {
    active: "On",
    prompt: "Off",
    denied: "Off",
    pending: "Checking…",
    unavailable: "Unavailable",
    failed: "",
  }[state];
  const detail = {
    active: `Even when the app is closed or your ${device} is locked.`,
    prompt: `Get alerts when the app is closed or your ${device} is locked.`,
    denied: "You’ll still see updates in the app.",
    pending: "Activity and DMs still update in the app.",
    failed: "Couldn’t set up push alerts.",
    unavailable: `This workspace can’t send alerts to this ${device}. Open the app to catch up.`,
  }[state];
  const action =
    state === "denied"
      ? ios
        ? "Open iPhone Settings"
        : "Open Android settings"
      : state === "prompt"
        ? "Allow notifications"
        : failed
          ? "Try again"
          : undefined;
  const progress =
    state === "denied"
      ? "Opening settings…"
      : state === "prompt"
        ? "Requesting access…"
        : "Checking…";
  const Icon = busy
    ? BellIcon
    : failed
      ? CircleAlertIcon
      : state === "pending"
        ? LoaderCircleIcon
        : state === "denied" || state === "unavailable"
          ? BellOffIcon
          : BellIcon;
  const Eye = push.previews ? EyeIcon : EyeOffIcon;
  // A storage error and an unconfirmed remote opt-out can coexist. The
  // delivery retry covers enrollment, even if this is a restored warning.
  const issue = saving.hold ? "sending" : push.issue;
  const risk =
    push.previewRisk ||
    (!push.previews && (busy?.previewRisk || saving.hold?.previewRisk));
  const retrySetting = issue && issue !== "sending" && state === "active";
  const issueText = {
    local: risk ? "Couldn’t turn on previews." : "Couldn’t save this setting.",
    sync: "Couldn’t sync this setting.",
    sending: "Updating push alerts…",
  };
  const hint = push.previews
    ? "Names, channels and messages may appear on the lock screen."
    : risk
      ? `Saved on this ${device}.`
      : "Alerts say “You have a new notification.”";
  const deliveryDescription = [
    `${id}-detail`,
    settingsError && `${id}-error ${id}-manual`,
    risk && `${id}-risk`,
  ]
    .filter(Boolean)
    .join(" ");
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (busy) return;
    if (settingsError) reveal(resolve.current);
    if (
      restore.current &&
      document.activeElement === delivery.area.current &&
      document.documentElement.dataset.input === "keyboard"
    )
      (resolve.current ?? preview.current)?.focus({ preventScroll: true });
    restore.current = false;
  }, [busy, settingsError, delivery.area]);
  useLayoutEffect(() => {
    if (retrySetting) reveal(retry.current);
  }, [retrySetting, issue]);

  return (
    <div
      className="push-settings"
      data-large-text={large || undefined}
      data-state={state}
    >
      <fieldset
        className="push-group"
        ref={delivery.area}
        tabIndex={-1}
        aria-labelledby={`${id}-title ${id}-state`}
        aria-describedby={deliveryDescription}
      >
        {/* Chromium lays out a fieldset's children in an anonymous box.
            Put the held height directly on the grid that places the action. */}
        <div
          className="push-delivery"
          style={{ minHeight: busy?.height }}
          data-holding={busy ? "" : undefined}
        >
          <span className={failed ? "push-marker push-problem" : "push-marker"}>
            <Icon
              size={20}
              strokeWidth={1.75}
              className={Icon === LoaderCircleIcon ? "spin" : undefined}
              aria-hidden
            />
          </span>
          <span className="push-title" id={`${id}-title`}>
            Push alerts
          </span>
          <span
            className="push-value"
            id={`${id}-state`}
            hidden={!status || !!busy}
          >
            {status}
          </span>
          <p
            className={failed ? "push-detail push-problem" : "push-detail"}
            id={`${id}-detail`}
          >
            {detail}
          </p>
          {settingsError && (
            <>
              <p
                role="alert"
                className="push-detail push-problem"
                id={`${id}-error`}
              >
                Couldn’t open Settings.
              </p>
              <p className="push-detail" id={`${id}-manual`}>
                {ios
                  ? "Go to Settings ›\u00a0Notifications ›\u00a0Work\u00a0System."
                  : "Go to Settings ›\u00a0Apps ›\u00a0Work\u00a0System ›\u00a0Notifications."}
              </p>
            </>
          )}
          {(action || busy) && (
            <div className="push-action">
              {busy ? (
                <span className="push-progress" aria-hidden>
                  <LoaderCircleIcon size={16} className="spin" />
                  {busy.label}
                </span>
              ) : (
                <button
                  type="button"
                  className="f-btn outlined sm"
                  ref={resolve}
                  aria-describedby={deliveryDescription}
                  onClick={(event) => {
                    restore.current = event.detail === 0;
                    delivery.run(
                      event,
                      progress,
                      push.resolve,
                      delivery.area.current,
                      !ios && large && settingsError,
                    );
                  }}
                >
                  {failed && <RotateCwIcon size={16} aria-hidden />}
                  {action}
                </button>
              )}
            </div>
          )}
        </div>
      </fieldset>
      {state !== "unavailable" && (
        <button
          ref={preview}
          type="button"
          role="switch"
          aria-checked={push.previews}
          aria-labelledby={`${id}-label`}
          aria-describedby={risk ? `${id}-hint ${id}-risk` : `${id}-hint`}
          className="push-privacy"
          onClick={() => void push.setPreviews(!push.previews)}
        >
          <span className="push-marker">
            <Eye size={20} strokeWidth={1.75} aria-hidden />
          </span>
          <span className="push-title" id={`${id}-label`}>
            Show message previews
          </span>
          <span className="push-track" aria-hidden />
          <span className="push-detail" id={`${id}-hint`}>
            {hint}
          </span>
        </button>
      )}
      {(issue || risk) && (
        <div
          className="push-privacy-error"
          ref={saving.area}
          style={{ minHeight: saving.hold?.height }}
        >
          <div
            id={`${id}-issue`}
            role={issue === "sending" ? "status" : "alert"}
          >
            {issue && (
              <p
                className={issue === "sending" ? "push-detail" : "push-problem"}
              >
                {issueText[issue]}
              </p>
            )}
            {risk && (
              <p className="push-detail" id={`${id}-risk`}>
                Alerts may still show names and messages.
              </p>
            )}
          </div>
          {retrySetting && (
            <div className="push-action">
              <button
                ref={retry}
                type="button"
                className="f-btn outlined sm"
                aria-describedby={`${id}-issue`}
                onClick={(event) =>
                  saving.run(
                    event,
                    "Updating push alerts…",
                    push.retryPreview,
                    preview.current,
                  )
                }
              >
                <RotateCwIcon size={16} aria-hidden />
                Try again
              </button>
            </div>
          )}
        </div>
      )}
      <p className="push-channel">Choose alerts in each channel’s menu.</p>
      <div className="sr-only" role="status">
        {["Push alerts", busy?.label ?? status, detail]
          .filter(Boolean)
          .join(". ")}
      </div>
    </div>
  );
}
