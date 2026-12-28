import {
  authScrollDelta,
  compactInvite,
  invitePosition,
  signInPosition,
} from "./auth-layout";
import { observe } from "./native";

type Bounds = Pick<DOMRect, "top" | "bottom">;

// Reveal the warning and Continue together when possible. If the keyboard
// leaves less space, never push the active input above the visible edge.
export function httpScrollDelta(
  view: Bounds,
  start: Bounds,
  input: Bounds,
  submit: Bounds,
) {
  return Math.min(
    authScrollDelta(view, start, submit, true),
    Math.floor(input.top - view.top - 12),
  );
}

export function watchAuthFields(panel: HTMLDivElement | null) {
  const form = panel?.querySelector("form");
  const submit = form?.querySelector('button[type="submit"]');
  if (!panel || !form || !submit) return;
  const signIn = panel.hasAttribute("data-sign-in");
  const ios = document.documentElement.dataset.platform === "ios";
  const viewport = window.visualViewport;
  const events = new AbortController();
  const { signal } = events;
  let tapped: EventTarget | null = null;
  let caretFrame = 0;
  let layoutFrame = 0;
  let covered = 0;
  const fields =
    ios && panel.hasAttribute("data-invite")
      ? Array.from(form.querySelectorAll(".f-field"))
      : null;
  const clearEdge = ios && (signIn || !!fields);

  function fit() {
    if (!panel || !form || !submit) return;
    const view = panel.getBoundingClientRect();
    // Only add scroll room for any visual overlap left by the host.
    const bottom = viewport
      ? Math.min(view.bottom, viewport.offsetTop + viewport.height)
      : view.bottom;
    const overlap = view.bottom - bottom;
    if (overlap !== covered) {
      covered = overlap;
      panel.style.setProperty("--auth-covered", `${overlap}px`);
    }
    const field = document.activeElement;
    if (!(field instanceof HTMLInputElement) || !panel.contains(field)) {
      if (fields) panel.removeAttribute("data-compact-invite");
      if (clearEdge && !panel.matches(":focus-within")) {
        panel.style.setProperty("--auth-covered", `${overlap}px`);
        panel.scrollTop = 0;
      }
      return;
    }
    const active = field.closest(".f-field") ?? field;
    if (fields) {
      const visible = {
        top: Math.max(view.top, viewport?.offsetTop ?? 0),
        bottom,
      };
      const [, name, password] = fields;
      if (name && password) {
        panel.toggleAttribute(
          "data-compact-invite",
          compactInvite(
            visible,
            name.getBoundingClientRect(),
            password.getBoundingClientRect(),
            submit.getBoundingClientRect(),
          ),
        );
      }
      const offset = invitePosition(
        visible,
        fields.map((item) => item.getBoundingClientRect()),
        active.getBoundingClientRect(),
        submit.getBoundingClientRect(),
        panel.scrollTop,
      );
      // A wrapped address can move the start to Name even on a tall
      // screen. Add only the travel missing below the form's 24pt inset.
      const end =
        form.getBoundingClientRect().bottom + panel.scrollTop - offset;
      const extra = offset ? Math.max(0, Math.ceil(bottom - end - 24)) : 0;
      panel.style.setProperty("--auth-covered", `${overlap + extra}px`);
      if (panel.scrollTop !== offset) panel.scrollTop = offset;
      return;
    }
    if (clearEdge) {
      // Inline feedback can push just the bottom of the wordmark into
      // the dissolve. Clear the whole brand row along with the other lines.
      const lines = panel.querySelectorAll(
        ".auth-brand, .auth-head > *, .auth-note, .f-field > label, .f-field > .lbl",
      );
      const { offset, extra } = signInPosition(
        { top: view.top, bottom },
        active.getBoundingClientRect(),
        submit.getBoundingClientRect(),
        Array.from(lines, (line) => line.getBoundingClientRect()),
        panel.scrollTop,
      );
      // The form's trailing spacer already includes 12pt. Allow the
      // additional travel before assigning scrollTop, or WebKit clamps it.
      panel.style.setProperty("--auth-covered", `${overlap + extra}px`);
      if (panel.scrollTop !== offset) panel.scrollTop = offset;
      return;
    }
    const risk = !signIn && panel.querySelector("#http-risk");
    if (risk) {
      const start = field.type === "checkbox" ? risk : active;
      const delta = httpScrollDelta(
        { top: Math.max(view.top, viewport?.offsetTop ?? 0), bottom },
        start.getBoundingClientRect(),
        field.getBoundingClientRect(),
        submit.getBoundingClientRect(),
      );
      if (delta) panel.scrollTop += delta;
      return;
    }
    const delta = authScrollDelta(
      { top: view.top, bottom },
      active.getBoundingClientRect(),
      submit.getBoundingClientRect(),
      signIn,
    );
    if (delta) panel.scrollTop += delta;
  }
  function schedule() {
    cancelAnimationFrame(layoutFrame);
    layoutFrame = requestAnimationFrame(fit);
  }

  // Pointer placement belongs to the text control. For tabbing and the
  // system Previous/Next actions WebKit can select everything after focus.
  function resetCaret() {
    tapped = null;
    cancelAnimationFrame(caretFrame);
  }
  panel.addEventListener(
    "pointerdown",
    (event) => {
      resetCaret();
      tapped = event.target;
    },
    { signal },
  );
  for (const event of [
    "pointercancel",
    "click",
    "keydown",
    "beforeinput",
    "compositionstart",
  ])
    panel.addEventListener(event, resetCaret, { signal });
  panel.addEventListener(
    "focusin",
    (event) => {
      const field = event.target;
      const pointer = field === tapped;
      resetCaret();
      if (!(field instanceof HTMLInputElement)) return;
      if (field.type === "checkbox") return schedule();
      // The address can arrive prefilled after sign-out. Pasting over a
      // selected URL must not collapse the selection and append a second URL.
      if (signIn && !pointer) {
        const end = () => {
          if (document.activeElement === field && field.selectionStart !== null)
            field.setSelectionRange(field.value.length, field.value.length);
        };
        end();
        caretFrame = requestAnimationFrame(end);
      }
      schedule();
    },
    { signal },
  );

  // The Android shell handles mousedown globally. On iOS a button tap
  // must also finish before blur changes the scroll position underneath it.
  if (ios) {
    panel.addEventListener(
      "mousedown",
      (event) => {
        if (
          event.button === 0 &&
          event.target instanceof Element &&
          event.target.closest("button:not(:disabled)") &&
          document.activeElement instanceof HTMLInputElement &&
          document.activeElement.type !== "checkbox"
        )
          event.preventDefault();
      },
      { signal },
    );
  }
  if (clearEdge) {
    panel.addEventListener("focusout", schedule, { signal });
    panel.addEventListener(
      "scroll",
      () => {
        const strength = Math.max(0, Math.min(panel.scrollTop / 12, 1));
        panel.style.setProperty("--auth-fade", String(strength));
      },
      { passive: true, signal },
    );
  }
  const detach = observe((event) => {
    if (event.event === "insets" || event.event === "resume") schedule();
  });
  const size = new ResizeObserver(schedule);
  size.observe(panel);
  size.observe(form);
  viewport?.addEventListener("resize", schedule, { signal });
  viewport?.addEventListener("scroll", schedule, { signal });
  return () => {
    events.abort();
    resetCaret();
    cancelAnimationFrame(layoutFrame);
    detach();
    size.disconnect();
  };
}
