import { Button } from "@work-system/ui/components/ui/button";
import { FieldError } from "@work-system/ui/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@work-system/ui/components/ui/native-select";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";

const areas = [
  ["main", "Main frame"],
  ["mainSplitLeft", "First split frame"],
  ["mainSplitRight", "Second split frame"],
  ["floating", "Floating tab"],
  ["drawer", "Drawer"],
] as const;
const gestures = [
  ["button", "Button"],
  ["thread", "Thread"],
  ["link", "Link"],
  ["file", "File"],
  ["longPress", "Long press"],
] as const;
const actions = [
  ["newTab", "Open in new tab"],
  ["split", "Open in split view"],
  ["inPlace", "Open in place"],
  ["drawer", "Open in drawer"],
  ["floating", "Open in floating tab"],
  ["none", "Do nothing"],
] as const;
const drawerActions = actions.filter(([action]) => action !== "drawer");
const sidebarOptions = [
  ["preview", "Reuse a preview tab"],
  ["current_tab", "Open in current tab"],
  ["tab_per_item", "Open a tab for each item"],
] as const;
const outsideOptions = [
  ["keepOpen", "Keep open"],
  ["minimize", "Minimize"],
] as const;

type Area = (typeof areas)[number][0];
type Gesture = (typeof gestures)[number][0];
type Action = (typeof actions)[number][0];
type SidebarMode = (typeof sidebarOptions)[number][0];
type Outside = (typeof outsideOptions)[number][0];
export type NavigationEdit =
  | { field: "sidebar-mode"; value: SidebarMode }
  | { field: "floating-click-outside"; value: Outside }
  | { field: `${Area}.${Gesture}`; value: Action }
  | { field: "reset" };
type NavigationField = NavigationEdit["field"];
export interface NavigationSettingsContentProps {
  sidebarMode: SidebarMode;
  floatingClickOutside: Outside;
  actionFor: (area: Area, gesture: Gesture) => Action;
  onChange: (edit: NavigationEdit) => void;
  pending?: boolean;
  error?: { field: NavigationField; message: string };
}

function NavigationChoice<T extends string>({
  field,
  label,
  description,
  value,
  options,
  onChange,
  disabled,
  error,
}: {
  field: NavigationField;
  label: string;
  description?: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  disabled?: boolean;
} & Pick<NavigationSettingsContentProps, "error">) {
  const errorId = useId();
  const message = error?.field === field ? error.message : undefined;
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex grow basis-36 flex-col gap-1">
          <label
            htmlFor={field}
            className={
              field === "sidebar-mode" || field === "floating-click-outside"
                ? "text-sm font-medium"
                : "text-sm"
            }
          >
            {label}
          </label>
          {description && (
            <p className="text-caption/5 tracking-normal text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        <NativeSelect
          className="w-52 min-w-0 max-w-full"
          id={field}
          value={value}
          disabled={disabled}
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? errorId : undefined}
          onChange={(event) => {
            const selected = options.find(
              ([key]) => key === event.target.value,
            );
            if (selected) onChange(selected[0]);
          }}
        >
          {options.map(([key, title]) => (
            <NativeSelectOption key={key} value={key}>
              {title}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {message && (
        <FieldError className="wrap-anywhere" id={errorId}>
          {message}
        </FieldError>
      )}
    </div>
  );
}

function FrameSettings({
  actionFor,
  onChange,
  pending,
  error,
}: Pick<
  NavigationSettingsContentProps,
  "actionFor" | "onChange" | "pending" | "error"
>) {
  const errorArea = areas.find(([area]) =>
    error?.field.startsWith(`${area}.`),
  )?.[0];
  const [frame, setFrame] = useState<Area>(errorArea ?? "main");
  const strip = useRef<HTMLDivElement>(null);

  // A fresh failure reveals its frame once. The caller recreates error on render.
  useLayoutEffect(() => {
    if (!errorArea || !error?.field || !error.message) return;
    setFrame(errorArea);
    const viewport = strip.current;
    if (viewport?.contains(viewport.ownerDocument.activeElement)) {
      viewport
        .querySelector<HTMLElement>(`[data-frame="${errorArea}"]`)
        ?.focus({ preventScroll: true });
    }
  }, [errorArea, error?.field, error?.message]);

  const centerSelected = useCallback(() => {
    const list = strip.current;
    if (!list || list.scrollWidth <= list.clientWidth) return;
    const tab = list.querySelector<HTMLElement>(`[data-frame="${frame}"]`);
    if (!tab) return;
    // Scroll just the list. The browser clamps the first and last tabs to its edges.
    const row = list.getBoundingClientRect();
    const selected = tab.getBoundingClientRect();
    list.scrollLeft +=
      (selected.left + selected.right - row.left - row.right) / 2;
  }, [frame]);

  useLayoutEffect(() => {
    centerSelected();
    const list = strip.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(centerSelected);
    observer.observe(list);
    // An error dot can shift the selection without changing the list width.
    for (const tab of list.children) observer.observe(tab);
    return () => observer.disconnect();
  }, [centerSelected]);

  return (
    <div className="flex min-w-0 flex-col gap-2 border-t pt-4">
      <h3 className="text-sm font-medium">Open links and items</h3>
      <Tabs
        value={frame}
        className="min-w-0 gap-3"
        onValueChange={(value) => {
          const next = areas.find(([area]) => area === value);
          if (next) setFrame(next[0]);
        }}
      >
        <TabsList
          ref={strip}
          variant="default"
          aria-label="Frame"
          activateOnFocus
          className="no-scrollbar relative w-full min-w-0 justify-start overflow-x-auto overflow-y-hidden"
        >
          {areas.map(([area, label]) => (
            <TabsTrigger
              key={area}
              value={area}
              data-frame={area}
              className="h-full shrink-0 basis-auto after:hidden"
              onFocus={area === frame ? centerSelected : undefined}
              onClick={area === frame ? centerSelected : undefined}
            >
              {label}
              {area === errorArea && (
                <>
                  <span
                    aria-hidden
                    className="size-1.5 shrink-0 rounded-full bg-destructive"
                  />
                  <span className="sr-only">, has an error</span>
                </>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent
          key={frame}
          value={frame}
          tabIndex={-1}
          className="grid min-w-0 gap-2"
        >
          {gestures.map(([gesture, name]) => {
            const field: NavigationField = `${frame}.${gesture}`;
            return (
              <NavigationChoice
                key={gesture}
                field={field}
                label={name}
                value={actionFor(frame, gesture)}
                options={frame === "drawer" ? drawerActions : actions}
                onChange={(value) => onChange({ field, value })}
                disabled={
                  pending || (frame === "drawer" && gesture === "longPress")
                }
                error={error}
              />
            );
          })}
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** Settings › Preferences › Navigation. The caller supplies the saved values and S-61 defaults. */
export function NavigationSettingsContent({
  sidebarMode,
  floatingClickOutside,
  actionFor,
  onChange,
  pending,
  error,
}: NavigationSettingsContentProps) {
  const resetScope = useId();
  const resetFailure = useId();
  const resetError = error?.field === "reset" ? error.message : undefined;

  return (
    <section
      aria-label="Navigation preferences"
      className="flex flex-col gap-4"
    >
      <NavigationChoice
        field="sidebar-mode"
        label="Open sidebar items"
        description={
          sidebarMode === "preview"
            ? "Double-click a preview or start writing to keep it open."
            : undefined
        }
        value={sidebarMode}
        options={sidebarOptions}
        onChange={(value) => onChange({ field: "sidebar-mode", value })}
        disabled={pending}
        error={error}
      />
      <NavigationChoice
        field="floating-click-outside"
        label="Click outside a floating tab"
        value={floatingClickOutside}
        options={outsideOptions}
        onChange={(value) =>
          onChange({ field: "floating-click-outside", value })
        }
        disabled={pending}
        error={error}
      />
      <FrameSettings
        actionFor={actionFor}
        onChange={onChange}
        pending={pending}
        error={error}
      />
      <div className="flex flex-wrap items-start gap-3 border-t pt-4">
        <p
          id={resetScope}
          className="grow basis-56 text-caption/5 tracking-normal text-muted-foreground"
        >
          Reset how sidebar items open, what happens when you click outside a
          floating tab, and how links and items open in all frames, floating
          tabs, and drawers.
        </p>
        <Button
          variant="outline"
          size="sm"
          aria-describedby={
            resetError ? `${resetScope} ${resetFailure}` : resetScope
          }
          disabled={pending}
          onClick={() => onChange({ field: "reset" })}
        >
          Reset to defaults
        </Button>
        {resetError && (
          <FieldError id={resetFailure} className="basis-full wrap-anywhere">
            {resetError}
          </FieldError>
        )}
      </div>
    </section>
  );
}
