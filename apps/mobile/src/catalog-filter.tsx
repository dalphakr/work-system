import { ArrowLeftIcon, ListFilterIcon } from "lucide-react";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Filter } from "./ui";

function watchSize(notify: () => void) {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

function compactScreen() {
  const landscape =
    window.screen.orientation?.type.startsWith("landscape") ??
    innerWidth > innerHeight;
  return landscape || window.screen.height <= 667;
}

export function CatalogFilter({
  value,
  onChange,
  placeholder,
  root = false,
  disabled = false,
}: {
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  root?: boolean;
  disabled?: boolean;
}) {
  const field = useRef<HTMLFieldSetElement>(null);
  const compact = useSyncExternalStore(watchSize, compactScreen);
  const android = document.documentElement.dataset.platform === "android";
  const close = () => {
    onChange("");
    field.current?.querySelector("input")?.blur();
  };
  useLayoutEffect(() => {
    function back(event: Event) {
      if (
        event.defaultPrevented ||
        disabled ||
        document.querySelector("dialog[open]")
      )
        return;
      const focused = field.current?.contains(document.activeElement);
      if (!(compact && (focused || value))) return;
      event.preventDefault();
      onChange("");
      field.current?.querySelector("input")?.blur();
    }
    function onEscape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        !field.current?.contains(document.activeElement)
      )
        return;
      event.preventDefault();
      onChange("");
      field.current.querySelector("input")?.blur();
    }
    window.addEventListener("reader-back", back);
    window.addEventListener("keydown", onEscape, true);
    return () => {
      window.removeEventListener("reader-back", back);
      window.removeEventListener("keydown", onEscape, true);
    };
  }, [compact, value, disabled, onChange]);
  return (
    <fieldset
      ref={field}
      disabled={disabled}
      className={root ? "dr-find fr-filter" : "dr-find"}
      data-compact={compact || undefined}
    >
      {compact && android && (
        <button
          className="dr-close-search"
          aria-label="Close search"
          type="button"
          onPointerDown={(e) => e.preventDefault()}
          onClick={close}
        >
          <ArrowLeftIcon size={20} aria-hidden />
        </button>
      )}
      {root && <ListFilterIcon size={17} strokeWidth={2} aria-hidden />}
      <Filter
        placeholder={placeholder}
        value={disabled ? "" : value}
        onChange={onChange}
        enterKeyHint={root ? "done" : "search"}
        onSubmit={
          root ? undefined : () => field.current?.querySelector("input")?.blur()
        }
      />
    </fieldset>
  );
}
