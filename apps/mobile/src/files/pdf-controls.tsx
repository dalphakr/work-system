import {
  ArrowDownIcon,
  ArrowUpIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  LockIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconButton } from "../ui";
import { pageNumber } from "./pdf-layout";

export function Password({
  wrong,
  unlock,
}: {
  wrong: boolean;
  unlock: (password: string) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <form
      className="fr-password"
      onSubmit={(event) => {
        event.preventDefault();
        const field = input.current;
        if (!field?.value) return;
        unlock(field.value);
        field.value = "";
      }}
    >
      <div className="fr-lock">
        <LockIcon size={24} strokeWidth={1.75} aria-hidden />
      </div>
      <b>This PDF is protected</b>
      <p>Enter its password to open it.</p>
      <label>
        Password
        <input
          ref={input}
          type="password"
          required
          className="m-focus-field"
          autoComplete="off"
          enterKeyHint="go"
          aria-invalid={wrong}
          data-invalid={wrong || undefined}
          aria-describedby={wrong ? id : undefined}
        />
      </label>
      {wrong && (
        <div id={id} role="alert">
          <CircleAlertIcon size={16} aria-hidden />
          Incorrect password.
        </div>
      )}
      <button type="submit" className="m-primary">
        Open PDF
      </button>
    </form>
  );
}

export function GoToPage({
  current,
  count,
  jump,
  close,
}: {
  current: number;
  count: number;
  jump: (n: number) => void;
  close: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const [invalid, setInvalid] = useState(false);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, []);
  return (
    <form
      className="fr-dock"
      aria-label="Go to page"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const page = pageNumber(field.current?.value ?? "", count);
        if (!page) {
          setInvalid(true);
          field.current?.focus();
          return;
        }
        close();
        jump(page);
      }}
    >
      <label htmlFor={id}>Go to page</label>
      <div
        className="fr-dock-field m-focus-field"
        data-invalid={invalid || undefined}
      >
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={1}
          max={count}
          aria-invalid={invalid}
          aria-label="Page number"
          defaultValue={current}
          ref={field}
          enterKeyHint="go"
          onInput={() => setInvalid(false)}
        />
      </div>
      <span>of {count}</span>
      <button type="submit">Go</button>
      <IconButton icon={XIcon} label="Close" onClick={close} />
    </form>
  );
}

export function FindDock({
  change,
  count,
  index,
  move,
  pending,
  failed,
  close,
}: {
  change: (s: string) => void;
  count: number;
  index: number;
  move: (by: number) => void;
  pending: boolean;
  failed: boolean;
  close: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [composing, setComposing] = useState(false);
  const [empty, setEmpty] = useState(true);
  const waiting = pending || (!empty && composing && !count);
  const none = !empty && !waiting && !count && !failed;
  function step(by: number) {
    // Wait for the tap to land before the dock moves. Return and Shift+Return
    // use move directly so the field stays focused for further typing.
    move(by);
    field.current?.blur();
  }
  function edit(input: HTMLInputElement) {
    setEmpty(!input.value.trim());
    change(input.value);
  }
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, []);
  return (
    <form
      className="fr-dock m-pdf-find"
      aria-label="Find in PDF"
      onSubmit={(e) => {
        e.preventDefault();
        if (!composing && !pending) move(1);
      }}
    >
      <label className="fr-dock-field m-focus-field">
        <SearchIcon size={17} aria-hidden />
        <input
          ref={field}
          type="search"
          aria-label="Find in PDF"
          placeholder={composing ? "" : "Find in PDF"}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          enterKeyHint="search"
          spellCheck={false}
          onInput={(e) => edit(e.currentTarget)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(e) => {
            edit(e.currentTarget);
            setComposing(false);
          }}
          onKeyDown={(e) => {
            if (
              e.key !== "Enter" ||
              e.nativeEvent.isComposing ||
              e.nativeEvent.keyCode === 229
            )
              return;
            e.preventDefault();
            if (!composing && !pending) move(e.shiftKey ? -1 : 1);
          }}
        />
        <small aria-live="polite" data-none={none || undefined}>
          {waiting ? (
            <LoaderCircleIcon
              className="spin"
              aria-label="Searching"
              role="img"
              size={16}
            />
          ) : count ? (
            `${index + 1} of ${count}`
          ) : none ? (
            "No results"
          ) : null}
        </small>
      </label>
      <IconButton
        icon={ArrowUpIcon}
        label="Previous result"
        disabled={!count}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => step(-1)}
      />
      <IconButton
        icon={ArrowDownIcon}
        label="Next result"
        disabled={!count}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => step(1)}
      />
      <IconButton icon={XIcon} label="Close find" onClick={close} />
    </form>
  );
}

export function PagePill({
  port,
  current,
  count,
  zoom,
  reset,
  find,
  go,
}: {
  port: RefObject<HTMLDivElement | null>;
  current: number;
  count: number;
  zoom: number;
  reset: () => void;
  find: () => void;
  go: () => void;
}) {
  const controls = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = controls.current;
    const frame = port.current;
    const stack = frame?.querySelector(".fr-pdf-stack");
    if (!frame || !nav || !stack) return;
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      clearTimeout(timer);
      nav.removeAttribute("data-idle");
      timer = setTimeout(() => {
        if (nav.contains(document.activeElement) || nav.matches(":active"))
          return;
        // The end margin is outside the stack. Measure only at rest, never
        // on the scroll path, and leave the controls up in that margin.
        if (
          stack.getBoundingClientRect().bottom > nav.getBoundingClientRect().top
        )
          nav.setAttribute("data-idle", "");
      }, 3000);
    };
    const events = new AbortController();
    const options = { signal: events.signal, passive: true };
    // Reveal on the completed tap. Restoring hit targets on touchstart can
    // send that same tap to a previously hidden button.
    for (const event of ["click", "scroll", "focusin"])
      frame.addEventListener(event, wake, options);
    frame.addEventListener(
      "touchstart",
      (event) => {
        if (event.touches.length === 2) wake();
      },
      options,
    );
    for (const event of ["focusin", "focusout", "pointerdown", "pointerup"])
      nav.addEventListener(event, wake, options);
    const observer = new ResizeObserver(wake);
    observer.observe(stack);
    observer.observe(frame);
    observer.observe(nav);
    wake();
    return () => {
      clearTimeout(timer);
      events.abort();
      observer.disconnect();
    };
  }, [port]);
  const percent = Math.round(zoom * 100);
  return (
    <nav ref={controls} className="fr-pdf-float" aria-label="PDF controls">
      <div>
        <button type="button" aria-label="Find in PDF" onClick={find}>
          <SearchIcon size={18} aria-hidden />
        </button>
        <i aria-hidden />
        <button
          type="button"
          aria-label={`Page ${current} of ${count}. Go to page`}
          onClick={go}
        >
          <span>
            {current} / {count}
          </span>
        </button>
      </div>
      {zoom > 1 && (
        <button
          type="button"
          aria-label={`Zoom ${percent} percent. Fit width`}
          onClick={reset}
        >
          <span>{percent}%</span>
          <XIcon size={14} strokeWidth={2.4} aria-hidden />
        </button>
      )}
    </nav>
  );
}
