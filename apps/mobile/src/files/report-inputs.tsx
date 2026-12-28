import type {
  DocumentDropdown,
  DocumentDropdownOption,
} from "@work-system/markdown";
import { ChevronDownIcon, LockIcon, RefreshCwIcon } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useReportMenu } from "./report-screen";

const FirstInput = createContext<HTMLElement | undefined>(undefined);

export function ReportAccess({
  database,
  refresh,
}: {
  database?: string;
  refresh: () => void;
}) {
  const target = useContext(FirstInput);
  const notice = (
    <div className="fr-report-access" role="alert">
      <LockIcon aria-hidden size={20} strokeWidth={1.75} />
      <div>
        <b>
          {database ? `You don't have access to the ${database}` : "No access"}
        </b>
        <p>
          {database && "This report's numbers come from it. "}
          Ask a workspace admin for access, then refresh.
        </p>
        <button type="button" onClick={refresh}>
          <RefreshCwIcon aria-hidden size={16} strokeWidth={1.75} />
          Refresh
        </button>
      </div>
    </div>
  );
  return target ? createPortal(notice, target) : notice;
}

function Choice({
  label,
  options,
  value,
  choose,
}: {
  label: string;
  options?: readonly DocumentDropdownOption[];
  value: DocumentDropdownOption["value"] | null | undefined;
  choose: (option: DocumentDropdownOption) => void;
}) {
  const current = options?.find((item) => item.value === value);
  const menu = useReportMenu(
    label,
    [
      (options ?? []).map((option) => ({
        title: option.label,
        selected: option === current,
        run: () => choose(option),
      })),
    ],
    undefined,
    !!options?.length,
  );
  const detail = !options
    ? "loading options"
    : !options.length
      ? "Unavailable"
      : current?.label;
  return (
    <button
      type="button"
      className="fr-choice"
      data-active={!!current || undefined}
      disabled={!options?.length}
      data-apple-trigger={menu.token}
      aria-label={[label, detail].filter(Boolean).join(", ")}
      onClick={(e) => menu.open(e.currentTarget)}
    >
      <small>{label}</small>
      {!options ? <i /> : <span>{detail}</span>}
      <ChevronDownIcon size={16} aria-hidden />
    </button>
  );
}

// MarkdownView owns parsing and input placement. It has a named input slot,
// but no trigger renderer. Mount the phone control in that slot without
// rewriting source offsets, task positions, links or query declarations.
export function ReportInputs({
  children,
  inputs,
  options,
  displayed,
  choose,
}: {
  children: ReactNode;
  inputs: DocumentDropdown[];
  options: ReadonlyMap<string, readonly DocumentDropdownOption[]>;
  displayed: ReadonlyMap<string, DocumentDropdownOption["value"]>;
  choose: (id: string, option: DocumentDropdownOption) => void;
}) {
  const wrapper = useRef<HTMLDivElement>(null);
  const [slots, set] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const node = wrapper.current;
    if (!node || !inputs.length) return;
    const collect = () => {
      const slots = Array.from(
        node.querySelectorAll<HTMLElement>('[data-slot="evidence-input"]'),
      );
      const matched =
        slots.length === inputs.length &&
        inputs.every(
          (input, i) =>
            slots[i]?.querySelector("label")?.textContent ===
            (input.title ?? input.id),
        );
      set((old) => {
        const next = matched ? slots : [];
        return next.length === old.length &&
          next.every((slot, i) => slot === old[i])
          ? old
          : next;
      });
    };
    collect();
    const observer = new MutationObserver((records) => {
      if (
        records.some((r) =>
          [...r.addedNodes, ...r.removedNodes].some(
            (node) =>
              node instanceof Element &&
              (node.matches('[data-slot="evidence-input"]') ||
                node.querySelector('[data-slot="evidence-input"]')),
          ),
        )
      )
        collect();
    });
    observer.observe(node, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [inputs]);
  return (
    <div className="fr-report" ref={wrapper}>
      <FirstInput.Provider value={slots[0]}>{children}</FirstInput.Provider>
      {inputs.map(({ id, title }, i) => {
        const slot = slots[i];
        return slot
          ? createPortal(
              <Choice
                label={title ?? id}
                options={options.get(id)}
                value={displayed.get(id)}
                choose={(opt) => choose(id, opt)}
              />,
              slot,
              id,
            )
          : null;
      })}
    </div>
  );
}
