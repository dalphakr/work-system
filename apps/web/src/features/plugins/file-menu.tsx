import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Input } from "@work-system/ui/components/ui/input";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import {
  BookOpenIcon,
  ChevronDownIcon,
  CopyPlusIcon,
  DownloadIcon,
  FileIcon,
  FrameIcon,
  ImageIcon,
  LayoutPanelLeftIcon,
  Link2OffIcon,
  LinkIcon,
  MousePointer2Icon,
  PaintbrushIcon,
  PencilIcon,
  PenLineIcon,
  PenToolIcon,
  PlayIcon,
  PlusIcon,
  PrinterIcon,
  RectangleVerticalIcon,
  Redo2Icon,
  RefreshCwIcon,
  ReplaceIcon,
  RotateCwSquareIcon,
  Rows2Icon,
  SaveIcon,
  SearchIcon,
  SettingsIcon,
  SquareIcon,
  TableIcon,
  TextIcon,
  TypeIcon,
  Undo2Icon,
  VideoIcon,
  WrenchIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import {
  Fragment,
  type KeyboardEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { z } from "zod";

import * as commandIcons from "./file-command-icons";

const icons = {
  ...commandIcons,
  layout: LayoutPanelLeftIcon,
  rows: Rows2Icon,
  portrait: RectangleVerticalIcon,
  book: BookOpenIcon,
  rotate: RotateCwSquareIcon,
  image: ImageIcon,
  link: LinkIcon,
  unlink: Link2OffIcon,
  refresh: RefreshCwIcon,
  download: DownloadIcon,
  video: VideoIcon,
  settings: SettingsIcon,
  cancel: XIcon,
  file: FileIcon,
  frame: FrameIcon,
  cursor: MousePointer2Icon,
  rectangle: SquareIcon,
  type: TypeIcon,
  path: PenToolIcon,
  plus: PlusIcon,
  play: PlayIcon,
  undo: Undo2Icon,
  redo: Redo2Icon,
  find: SearchIcon,
  replace: ReplaceIcon,
  format: PaintbrushIcon,
  zoomIn: ZoomInIcon,
  zoomOut: ZoomOutIcon,
  pencil: PencilIcon,
  table: TableIcon,
  text: TextIcon,
  pen: PenLineIcon,
};
const name = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const icon = z.enum(Object.keys(icons) as (keyof typeof icons)[]);
const command = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9][-a-zA-Z0-9_.:]{0,79}$/),
  label: name,
  group: z.enum(["tools", "export"]).optional(),
  placement: z.enum(["toolbar", "center"]).optional(),
  presentation: z.enum(["icon", "label"]).optional(),
  menu: name.max(32).optional(),
  icon: icon.optional(),
  menuIcon: icon.optional(),
  menuCaption: name.optional(),
  menuPath: z
    .array(
      z.strictObject({
        label: name.max(32),
        icon,
        separator: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(2)
    .optional(),
  menuRow: z.literal("icons").optional(),
  menuCell: z
    .strictObject({
      column: z.int().min(1).max(10),
      row: z.int().min(1).max(8),
    })
    .optional(),
  swatch: z
    .string()
    .regex(/^(?:#[\da-fA-F]{6}|none)$/)
    .optional(),
  swatchGroup: name.max(32).optional(),
  disabled: z.boolean().optional(),
  checked: z.boolean().optional(),
  separator: z.boolean().optional(),
  // Display metadata only. A bare tool hint is one uppercase ASCII letter.
  shortcut: z
    .string()
    .regex(/^(?:[A-Z]|[⌘⌥⇧⌃]+[A-Z0-9↩+−=[\]])$/)
    .max(8)
    .optional(),
  menuValue: name.max(32).optional(),
  counter: z
    .strictObject({
      current: z.int().positive(),
      total: z.int().positive(),
    })
    .refine(({ current, total }) => current <= total)
    .optional(),
});
const reserved =
  /^(?:new tab|open in|open with|split (?:view|right)|print|save now|save a copy|open comments|copy (?:path|link)|reveal in finder|open on github|open in default app)(?:…|\.{3})?$/i;
export const fileMenuSchema = z
  .strictObject({
    revision: z.number().int().positive().safe(),
    copy: z.boolean(),
    print: z.boolean(),
    printing: z.boolean(),
    save: z.boolean().optional(),
    items: z.array(command).max(256),
  })
  .refine(
    ({ items }) =>
      items.length <= 256 &&
      new Set(items.map((i) => i.id)).size === items.length &&
      items.every(
        (i, index) =>
          !reserved.test(i.label) &&
          validMenuDetail(i) &&
          (!i.menuIcon || !!i.menu) &&
          (!i.menuCaption ||
            (i.menu &&
              i.group !== "export" &&
              !reserved.test(i.menuCaption) &&
              items.findIndex(
                (row) =>
                  row.group !== "export" &&
                  row.menu === i.menu &&
                  (row.placement === "center") === (i.placement === "center"),
              ) === index)) &&
          (!i.menu || !reserved.test(i.menu)) &&
          !(i.placement === "center" && i.group === "export") &&
          (!i.counter ||
            (i.placement && !i.menu && i.group !== "export") ||
            (i.placement === "center" && i.menu && i.menuValue)) &&
          (!i.menuValue ||
            (i.menu && (i.counter || /^\d{1,5}%?$/.test(i.menuValue)))),
      ) &&
      (!items.some(hasMenuDetail) ||
        groupActions(items).every(
          ({ items }) =>
            !items.some(hasMenuDetail) ||
            (!items.some((row) => row.counter || row.menuValue) &&
              validSections(items, 0)),
        )),
  );
type Action = z.output<typeof command>;
export type DocumentMenu = {
  viewId: string;
  data: z.output<typeof fileMenuSchema>;
  invoke: (id: string, value?: number) => void;
};
type Group = {
  key: string;
  label: string;
  items: Action[];
  dropdown: boolean;
  primary: boolean;
  center: boolean;
};
function groupActions(items: Action[]) {
  const groups = new Map<string, Group>();
  for (const item of items) {
    if (item.group === "export") continue;
    const center = item.placement === "center";
    const key = item.menu
      ? `${center ? "center" : "menu"}:${item.menu}`
      : `action:${item.id}`;
    const group: Group = groups.get(key) ?? {
      key,
      label: item.menu ?? item.label,
      items: [],
      dropdown: !!item.menu,
      center,
      primary: false,
    };
    group.items.push(item);
    group.primary ||= item.placement === "toolbar";
    groups.set(key, group);
  }
  return [...groups.values()];
}

function hasMenuDetail(item: Action) {
  return !!(
    item.menuPath ||
    item.menuRow ||
    item.menuCell ||
    item.swatch ||
    item.swatchGroup
  );
}

function validMenuDetail(item: Action) {
  if (!hasMenuDetail(item)) return true;
  if (!item.menu || item.group === "export" || item.counter || item.menuValue)
    return false;
  if (
    item.menuPath &&
    (item.menuPath.length > 2 ||
      item.menuPath.some(({ label }) => reserved.test(label)))
  )
    return false;
  if (item.menuCell)
    return !(
      item.menuRow ||
      item.icon ||
      item.shortcut ||
      item.swatch ||
      item.swatchGroup
    );
  if (item.menuRow && (!item.icon || item.swatch)) return false;
  if (item.swatch && item.icon) return false;
  return (
    !item.swatchGroup ||
    !!(
      item.swatch &&
      item.swatch !== "none" &&
      !item.shortcut &&
      !reserved.test(item.swatchGroup)
    )
  );
}

// A section contains consecutive leaves, never guest-supplied subtrees. The
// schema limits the only descent (a path segment) to two levels.
function sections(items: Action[], depth: number) {
  const runs: { key?: string; first: Action; items: Action[] }[] = [];
  for (const item of items) {
    const part = item.menuPath?.[depth];
    const key = part
      ? `path:${part.label}`
      : item.swatchGroup
        ? `color:${item.swatchGroup}`
        : item.menuCell
          ? "cells"
          : item.menuRow;
    const previous = runs.at(-1);
    if (key && previous?.key === key && !(key === "icons" && item.separator)) {
      previous.items.push(item);
    } else {
      runs.push({ key, first: item, items: [item] });
    }
  }
  return runs;
}

function dimensions(items: Action[]) {
  return Math.max(...items.map((item) => item.menuCell?.column ?? 0));
}

function validSections(items: Action[], depth: number): boolean {
  const seen = new Set<string>();
  for (const run of sections(items, depth)) {
    if (!run.key || run.key === "icons") continue;
    if (seen.has(run.key)) return false;
    seen.add(run.key);
    const part = run.first.menuPath?.[depth];
    if (part) {
      if (
        !run.items.every((row) => {
          const other = row.menuPath?.[depth];
          return (
            other?.icon === part.icon && (!other.separator || part.separator)
          );
        }) ||
        !validSections(run.items, depth + 1)
      )
        return false;
    } else {
      if (run.items.slice(1).some((row) => row.separator)) return false;
      if (run.first.menuCell) {
        const columns = dimensions(run.items);
        if (
          run.items.length % columns !== 0 ||
          !run.items.every(
            ({ menuCell }, index) =>
              menuCell?.column === (index % columns) + 1 &&
              menuCell.row === Math.floor(index / columns) + 1,
          ) ||
          items.some(
            (item) => !item.menuPath?.[depth] && (item.menuRow || item.swatch),
          )
        )
          return false;
      }
    }
  }
  return true;
}

function Counter({
  item,
  invoke,
}: {
  item: Action;
  invoke: DocumentMenu["invoke"];
}) {
  const [draft, setDraft] = useState<string>();
  const { counter } = item;
  if (!counter) return null;
  return (
    <div
      className={cn(
        "flex items-center gap-1.5 text-sm tabular-nums",
        item.placement === "center" ? "px-1" : "mx-2",
      )}
    >
      <Input
        aria-label={item.label}
        inputMode="numeric"
        className={cn(
          "px-1 text-center",
          item.placement === "center"
            ? "h-7 w-9 rounded-md border-input text-sm"
            : "w-11",
        )}
        value={draft ?? counter.current}
        disabled={item.disabled}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => setDraft(undefined)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          const text = event.currentTarget.value.trim();
          if (event.key === "Enter" && /^-?\d+$/.test(text)) {
            invoke(item.id, Math.max(1, Math.min(counter.total, Number(text))));
          }
          event.currentTarget.blur();
        }}
      />
      <span className="whitespace-nowrap text-muted-foreground">
        / {counter.total}
      </span>
    </div>
  );
}

const standardMenu =
  "w-max min-w-[min(14rem,calc(100vw-1rem))] max-w-[min(20rem,calc(100vw-1rem))] shadow-md [&_svg]:[stroke-width:1.75]";
const heading =
  "flex h-6 items-center px-1.5 py-0 text-xs font-normal text-muted-foreground";

function menuWidth(items: Action[], depth: number) {
  return items.some((item) => item.swatchGroup && !item.menuPath?.[depth])
    ? "w-64 max-w-[calc(100vw-1rem)] shadow-md [&_svg]:[stroke-width:1.75]"
    : standardMenu;
}

function commandItem(
  item: Action,
  invoke: DocumentMenu["invoke"],
  first = false,
  ordinal?: number,
) {
  if (item.counter && !item.menu)
    return <Counter key={item.id} item={item} invoke={invoke} />;
  const Icon = item.icon && icons[item.icon];
  const label = ordinal
    ? item.label.slice(String(ordinal).length + 1)
    : item.label;
  const parts = !ordinal ? label.match(/^(.+?) (\(\*?\.[a-z0-9.]+\))$/i) : null;
  const extension = item.group === "export" && parts?.[2]?.slice(1, -1);
  const content = (
    <>
      {Icon && <Icon aria-hidden />}
      {item.swatch && (
        <span
          aria-hidden
          className={cn(
            "size-4 shrink-0 rounded-[4px] ring-1 ring-input ring-inset",
            item.swatch === "none" &&
              "bg-[linear-gradient(to_top_right,#fff_calc(50%_-_0.75px),#dc2626_calc(50%_-_0.75px)_calc(50%_+_0.75px),#fff_calc(50%_+_0.75px))]",
          )}
          style={
            item.swatch === "none"
              ? undefined
              : { backgroundColor: item.swatch }
          }
        />
      )}
      {ordinal && (
        <span className="w-4 shrink-0 text-center text-xs text-muted-foreground tabular-nums">
          {ordinal}
        </span>
      )}
      <span className="min-w-0 truncate" title={label}>
        {parts?.[1] ?? label}
        {parts && !extension && (
          <span className="text-muted-foreground"> {parts[2]}</span>
        )}
      </span>
      {extension && (
        <span className="ml-auto shrink-0 pl-3 text-xs text-muted-foreground">
          {extension}
        </span>
      )}
      {item.shortcut && (
        <DropdownMenuShortcut className="shrink-0 pl-3">
          {item.shortcut}
        </DropdownMenuShortcut>
      )}
    </>
  );
  const props = { disabled: item.disabled, onClick: () => invoke(item.id) };
  return (
    <Fragment key={item.id}>
      {!first && item.separator && <DropdownMenuSeparator />}
      {item.checked === undefined ? (
        <DropdownMenuItem {...props}>{content}</DropdownMenuItem>
      ) : (
        <DropdownMenuCheckboxItem
          checked={item.checked}
          closeOnClick
          {...props}
        >
          {content}
        </DropdownMenuCheckboxItem>
      )}
    </Fragment>
  );
}

// Keep the menu's normal entry, exit, activation and typeahead behavior. Move
// spatially within a compact group, including between rows of a palette.
function moveChoice(event: KeyboardEvent<HTMLElement>) {
  const { target, key } = event;
  if (!(target instanceof HTMLElement) || !key.startsWith("Arrow")) return;
  const menu = target.closest('[role="menu"]');
  const column = target.dataset.choiceColumn;
  if (!menu || column === undefined) return;
  const choices = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
  const step = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
  let index = choices.indexOf(target) + step;
  if (key === "ArrowLeft" || key === "ArrowRight") {
    // Leave the opening edge to the parent menu's native back navigation.
    if (Number(choices[index]?.dataset.choiceColumn) !== Number(column) + step)
      return;
  } else {
    // Cross the heading between two palettes in the same column. Above or
    // below a grid, stop on the adjacent ordinary menu command.
    while (
      choices[index]?.dataset.choiceColumn !== undefined &&
      choices[index]?.dataset.choiceColumn !== column
    )
      index += step;
  }
  const choice = choices[index];
  if (!choice) return;
  event.preventDefault();
  event.stopPropagation();
  choice.focus();
}

function IconChoice({
  item,
  column,
  invoke,
}: {
  item: Action;
  column: number;
  invoke: DocumentMenu["invoke"];
}) {
  const trigger = useRef<HTMLDivElement>(null);
  const Icon = item.icon && icons[item.icon];
  if (!Icon) return null;
  const props = {
    ref: trigger,
    "aria-label": item.label,
    "data-choice-column": column,
    label: item.label,
    disabled: item.disabled,
    className:
      "size-7 justify-center p-0 aria-checked:bg-accent [&>[data-slot=dropdown-menu-checkbox-item-indicator]]:hidden",
    onClick: () => invoke(item.id),
    children: <Icon aria-hidden />,
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          item.checked === undefined ? (
            <DropdownMenuItem {...props} />
          ) : (
            <DropdownMenuCheckboxItem
              {...props}
              checked={item.checked}
              closeOnClick
            />
          )
        }
      />
      <TooltipContent
        side="left"
        align="center"
        className="[&>div[aria-hidden]]:hidden"
        sideOffset={({ side }) => {
          // Keep the hint outside the whole menu, even for later icons or
          // when the positioner flips to the right at the viewport edge.
          const button = trigger.current;
          const menu = button?.closest('[role="menu"]');
          if (!button || !menu || (side !== "left" && side !== "right"))
            return 10;
          const bounds = menu.getBoundingClientRect();
          const icon = button.getBoundingClientRect();
          const inset =
            side === "left"
              ? icon.left - bounds.left
              : bounds.right - icon.right;
          return Math.max(10, inset + 4);
        }}
      >
        {item.label}
        {item.shortcut && <Kbd>{item.shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

function swatches(items: Action[], invoke: DocumentMenu["invoke"]) {
  return (
    <DropdownMenuGroup onKeyDownCapture={moveChoice}>
      <DropdownMenuLabel className={heading}>
        <span className="truncate">{items[0]?.swatchGroup}</span>
      </DropdownMenuLabel>
      <div className="grid grid-cols-[repeat(10,minmax(0,18px))] justify-between gap-x-1 gap-y-0.5 px-1.5 pt-0.5 pb-1.5">
        {items.map((item, index) => (
          <DropdownMenuCheckboxItem
            key={item.id}
            label={item.label}
            aria-label={item.label}
            data-choice-column={index % 10}
            title={item.label}
            checked={!!item.checked}
            disabled={item.disabled}
            closeOnClick
            className={cn(
              "h-[18px] rounded-[4px] p-0 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--foreground)_12%,transparent)] focus:z-10 focus:outline-1 focus:outline-offset-1 focus:outline-foreground [&>[data-slot=dropdown-menu-checkbox-item-indicator]]:hidden",
              index < 10 && items.length > 10 && "mb-1",
              item.checked &&
                "z-10 shadow-[0_0_0_2px_var(--popover),0_0_0_3px_var(--foreground)]",
            )}
            style={{ backgroundColor: item.swatch }}
            onClick={() => invoke(item.id)}
          />
        ))}
      </div>
    </DropdownMenuGroup>
  );
}

function DimensionPicker({
  items,
  invoke,
}: {
  items: Action[];
  invoke: DocumentMenu["invoke"];
}) {
  const [active, setActive] = useState<string>();
  const selected = items.find((item) => item.id === active && !item.disabled);
  const first = items[0];
  const label = first?.menuPath?.at(-1)?.label ?? first?.menu;
  const columns = dimensions(items);
  return (
    <DropdownMenuGroup
      onKeyDownCapture={moveChoice}
      onMouseLeave={() => setActive(undefined)}
    >
      <DropdownMenuLabel className={heading}>
        <span className="truncate">{selected?.label ?? label}</span>
      </DropdownMenuLabel>
      <div
        className="grid gap-0.5 px-1.5 pt-0.5 pb-1.5"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 18px))` }}
      >
        {items.map((item) => {
          const cell = item.menuCell;
          if (!cell) return null;
          const inside =
            selected?.menuCell &&
            cell.column <= selected.menuCell.column &&
            cell.row <= selected.menuCell.row;
          const highlight = () => setActive(item.id);
          return (
            <DropdownMenuItem
              key={item.id}
              aria-label={item.label}
              label={item.label}
              data-choice-column={cell.column - 1}
              disabled={item.disabled}
              className={cn(
                "h-[18px] rounded-[3px] p-0 ring-1 ring-input ring-inset",
                inside && "ring-(--badge-blue)",
              )}
              style={{
                backgroundColor: inside
                  ? "color-mix(in srgb, var(--badge-blue) 16%, transparent)"
                  : "transparent",
              }}
              onMouseEnter={highlight}
              onFocus={highlight}
              onBlur={() => setActive(undefined)}
              onClick={() => invoke(item.id)}
            />
          );
        })}
      </div>
    </DropdownMenuGroup>
  );
}

function detailedRows(
  items: Action[],
  invoke: DocumentMenu["invoke"],
  depth = 0,
): React.ReactNode {
  return sections(items, depth).map((run, index) => {
    const { first, items } = run;
    const part = first.menuPath?.[depth];
    const Icon = part && icons[part.icon];
    if (!part && !first.swatchGroup && !first.menuRow && !first.menuCell)
      return commandItem(first, invoke, index === 0);
    return (
      <Fragment key={first.id}>
        {index > 0 && (part ? part.separator : first.separator) && (
          <DropdownMenuSeparator />
        )}
        {part && Icon ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Icon aria-hidden />
              <span className="truncate" title={part.label}>
                {part.label}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              sideOffset={4}
              alignOffset={-4}
              className={menuWidth(items, depth + 1)}
            >
              {detailedRows(items, invoke, depth + 1)}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : first.menuCell ? (
          <DimensionPicker items={items} invoke={invoke} />
        ) : first.swatchGroup ? (
          swatches(items, invoke)
        ) : (
          <DropdownMenuGroup
            className="flex flex-wrap gap-0.5 px-0.5"
            onKeyDownCapture={moveChoice}
          >
            {items.map((item, column) => (
              <IconChoice
                key={item.id}
                item={item}
                column={column}
                invoke={invoke}
              />
            ))}
          </DropdownMenuGroup>
        )}
      </Fragment>
    );
  });
}

function menuRows(group: Group, invoke: DocumentMenu["invoke"]) {
  const caption = group.items[0]?.menuCaption;
  // Only split a complete, explicitly checked sequence. A numeric document
  // title, a filtered list or the single chooser fallback remains verbatim.
  const first = group.items[0];
  const counter = first?.counter;
  const numbered = !!(
    counter &&
    first.menu &&
    first.menuValue &&
    counter.total === group.items.length &&
    group.items.every((row, i) => {
      const prefix = `${i + 1} `;
      const title = row.label
        .slice(prefix.length)
        .slice(0, 32)
        .replace(/[\uD800-\uDBFF]$/u, "")
        .trimEnd();
      const selected = counter.current === i + 1;
      return (
        row.checked === selected &&
        row.counter?.total === counter.total &&
        row.counter.current === counter.current &&
        row.menuValue === first.menuValue &&
        row.label.startsWith(prefix) &&
        (!selected || title === first.menuValue)
      );
    })
  );
  const rows = group.items.some(hasMenuDetail)
    ? detailedRows(group.items, invoke)
    : group.items.map((item, index) =>
        commandItem(
          item,
          invoke,
          index === 0,
          numbered ? index + 1 : undefined,
        ),
      );
  if (!caption) return rows;
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel title={caption} className={heading}>
        <span className="truncate">{caption}</span>
      </DropdownMenuLabel>
      {rows}
    </DropdownMenuGroup>
  );
}

function subGroup(group: Group, invoke: DocumentMenu["invoke"]) {
  const first = group.items[0];
  if (!first) return null;
  if (!group.dropdown) return commandItem(first, invoke);
  const glyph = first.menuIcon ?? first.icon;
  const Icon = glyph && icons[glyph];
  return (
    <DropdownMenuSub key={group.key}>
      <DropdownMenuSubTrigger>
        {Icon && <Icon aria-hidden />}
        <span className="truncate" title={group.label}>
          {group.label}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        sideOffset={4}
        alignOffset={-4}
        className={menuWidth(group.items, 0)}
      >
        {menuRows(group, invoke)}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function iconOnly(item: Action, compact: boolean) {
  if (!item.icon && !item.menuIcon) return false;
  if (item.presentation) return item.presentation === "icon";
  return (
    compact ||
    item.icon === "undo" ||
    item.icon === "redo" ||
    item.icon === "find"
  );
}

// Only explicit, top-level tool toggles contribute to a dropdown's pressed
// state. A checked picker choice or submenu leaf describes its own selection.
function toolPressed(items: Action[]): boolean | undefined {
  let pressed: boolean | undefined;
  for (const row of items) {
    if (
      row.checked === undefined ||
      row.counter ||
      row.menuValue ||
      hasMenuDetail(row)
    )
      continue;
    if (row.checked) return true;
    pressed = false;
  }
  return pressed;
}

function actionButton(
  g: Group,
  invoke: DocumentMenu["invoke"],
  compact: boolean,
  layout: Fit["layout"],
) {
  const item = g.items[0];
  if (!item) return null;
  const glyph = item.menuIcon ?? item.icon;
  const Icon = glyph && icons[glyph];
  if (item.counter && !g.dropdown)
    return <Counter key={g.key} item={item} invoke={invoke} />;
  const onlyIcon = iconOnly(item, compact);
  const grouped = !!layout;
  const foldedMenu =
    g.center &&
    onlyIcon &&
    g.dropdown &&
    !item.menuValue &&
    layout !== "regular";
  // A picker's checked row identifies the current location, not a toggle.
  const picker = !!(item.counter && item.menu && item.menuValue);
  const pressed = g.dropdown
    ? grouped && !item.menuValue
      ? toolPressed(g.items)
      : undefined
    : item.checked;
  const count = item.counter && `${item.counter.current}/${item.counter.total}`;
  const label = count ? `${g.label}, ${item.menuValue} ${count}` : g.label;
  const tip =
    !g.dropdown && item.shortcut ? `${label} ${item.shortcut}` : label;
  const button = (
    <Button
      key={g.key}
      size={onlyIcon && !g.dropdown ? "icon" : "default"}
      className={cn(
        "font-normal",
        grouped && "border-0",
        g.dropdown && grouped && "pr-2",
        g.dropdown &&
          onlyIcon &&
          (grouped ? "gap-0.5 pr-1.5 pl-2" : "w-12 gap-1 px-1"),
        foldedMenu && "size-8 p-0",
        item.menuValue &&
          (count
            ? "max-w-50 pr-1.5"
            : g.center
              ? "gap-0.5 pr-1.5 tabular-nums"
              : "w-19 justify-between px-2 tabular-nums"),
        grouped && pressed && "bg-accent ring-1 ring-input ring-inset",
      )}
      variant="ghost"
      aria-label={label}
      title={tip}
      aria-pressed={pressed}
      disabled={!g.dropdown && item.disabled}
      onClick={g.dropdown ? undefined : () => invoke(item.id)}
    >
      {Icon && !item.menuValue && (
        <Icon
          aria-hidden
          className={
            g.center && item.icon === "cursor" ? "fill-current" : undefined
          }
        />
      )}
      {count ? (
        <>
          <span className="min-w-0 truncate">{item.menuValue}</span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {count}
          </span>
        </>
      ) : (
        (item.menuValue ??
        (!onlyIcon && <span className="max-w-44 truncate">{g.label}</span>))
      )}
      {g.dropdown && !foldedMenu && (
        <ChevronDownIcon
          aria-hidden
          className={
            !grouped
              ? "opacity-60"
              : onlyIcon || item.menuValue
                ? "size-3 text-muted-foreground"
                : "-ml-0.5 size-3 text-muted-foreground"
          }
        />
      )}
    </Button>
  );
  if (g.dropdown)
    return (
      <DropdownMenu key={g.key}>
        <DropdownMenuTrigger render={button} />
        <DropdownMenuContent
          align={
            !picker && !grouped && item.checked !== undefined ? "end" : "start"
          }
          className={
            picker || (grouped && (g.center || item.menuValue))
              ? "w-56 max-w-[calc(100vw-1rem)]"
              : grouped || g.items.some(hasMenuDetail)
                ? menuWidth(g.items, 0)
                : item.menuValue && !count
                  ? "w-46"
                  : item.checked !== undefined
                    ? "w-58"
                    : "w-60 max-w-[calc(100vw-1rem)]"
          }
        >
          {menuRows(g, invoke)}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  return onlyIcon ? (
    <Tooltip key={g.key}>
      <TooltipTrigger render={button} />
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  ) : (
    button
  );
}

function divider() {
  return <span aria-hidden className="mx-1 h-5 shrink-0 border-l" />;
}

function buttons(
  groups: Group[],
  invoke: DocumentMenu["invoke"],
  folded: number,
  layout: Fit["layout"],
) {
  return groups.map((group, index) => (
    <Fragment key={group.key}>
      {index > 0 && group.items[0]?.separator && divider()}
      {actionButton(group, invoke, index >= folded, layout)}
    </Fragment>
  ));
}

type Fit = {
  center: boolean;
  shown: number;
  folded: number;
  layout?: "regular" | "compact" | "medium";
};
const empty: Fit = { center: false, shown: 0, folded: 0 };

// Keep existing file menus on their original sizing and overflow contract.
function toolbarFit(width: number, choices: Group[]): Fit {
  const compact = width < 900;
  let room = width - (compact ? 368 : 464);
  let shown = 0;
  for (const g of choices) {
    const item = g.items[0];
    if (!item) continue;
    const cost = item.counter
      ? 80 + String(item.counter.total).length * 8
      : item.menuValue
        ? 80
        : iconOnly(item, compact)
          ? g.dropdown
            ? 52
            : 36
          : Math.min(g.label.length * 9, 176) + (g.dropdown ? 70 : 48);
    if (room < cost) break;
    room -= cost;
    shown++;
  }
  return { center: false, shown, folded: compact ? 0 : shown };
}

// Include the text behind each ellipsis so the calculation does not oscillate
// as buttons move in and out of More. Long paths can still collapse normally.
function breadcrumbWidth(nav: HTMLElement) {
  let width = 0;
  for (const child of nav.children) {
    const title = child.querySelector(".truncate");
    width += child.getBoundingClientRect().width;
    if (title) width += Math.max(0, title.scrollWidth - title.clientWidth);
  }
  return width;
}

function centerGap(groups: Group[]) {
  return groups.some((g) => !g.dropdown && g.items[0]?.counter) ? 4 : 2;
}

/** Center the requested group as a unit. Fold labels from the right before
 * moving complete toolbar groups to More, preserving registration order. */
function fitCommands(
  width: number,
  room: number,
  path: number,
  choices: Group[],
  center: Group[],
  textWidth: (label: string) => number,
): Fit {
  const layout =
    width <= 600 ? "compact" : width <= 1000 ? "medium" : "regular";
  const gap = layout === "compact" ? 4 : 8;
  function cost(g: Group, compact: boolean) {
    const item = g.items[0];
    if (!item) return 0;
    if (item.counter) {
      const { current, total } = item.counter;
      if (item.menuValue)
        return Math.min(
          200,
          40 + textWidth(item.menuValue) + textWidth(`${current}/${total}`),
        );
      return (g.center ? 50 : 66) + textWidth(`/ ${total}`);
    }
    if (item.menuValue) return g.center ? 30 + textWidth(item.menuValue) : 76;
    if (iconOnly(item, compact))
      return g.dropdown && (!g.center || layout === "regular") ? 44 : 32;
    return Math.min(176, textWidth(g.label)) + (g.dropdown ? 56 : 42);
  }
  // The 1px rule has 4px margins, plus the gap on either side.
  function spacing(group: Group, index: number, space: number) {
    if (!index) return 0;
    return group.items[0]?.separator ? 9 + 2 * space : space;
  }
  const unit = centerGap(center);
  const middle = center.reduce(
    (sum, group, index) =>
      sum + cost(group, false) + spacing(group, index, unit),
    0,
  );
  const showCenter =
    width > 600 && middle > 0 && middle + 2 * gap + 176 <= room;
  const available = room - gap - (showCenter ? middle + gap : 0) - 17;
  const reserve = Math.min(
    path,
    showCenter ? 208 : layout === "compact" ? 300 : 400,
  );
  let remaining = available - reserve;
  let shown = 0;
  for (const group of choices) {
    remaining -= cost(group, true) + spacing(group, shown, 4);
    if (remaining < 0) return { center: showCenter, shown, folded: 0, layout };
    shown++;
  }
  remaining -= path - reserve;
  let folded = 0;
  for (const group of choices) {
    remaining -= cost(group, false) - cost(group, true);
    if (remaining < 0) break;
    folded++;
  }
  return { center: showCenter, shown, folded, layout };
}

/** The breadcrumb and comments always have priority. The same invocation is
 * exposed in exactly one place, including on a floating shared header. */
export function useFileCommands(
  menu: DocumentMenu | undefined,
  writable: boolean,
) {
  const [bar, slot] = useState<HTMLDivElement | null>(null);
  const [fit, setFit] = useState(empty);
  const groups = useMemo(() => {
    const all = groupActions(menu?.data.items ?? []);
    return {
      all,
      center: all.filter((g) => g.center),
      choices: all.filter((g) => g.primary),
    };
  }, [menu?.data.items]);
  useLayoutEffect(() => {
    const frame = bar?.closest("header");
    if (!bar || !frame) return;
    const end = frame.querySelector<HTMLElement>(
      '[data-slot="file-header-actions"]',
    );
    const { choices, center } = groups;
    const grouped =
      center.length > 0 ||
      choices.some(
        ({ items: [first] }) =>
          first &&
          (first.separator ||
            first.menuCaption ||
            first.menuIcon ||
            hasMenuDetail(first) ||
            (first.icon && Object.hasOwn(commandIcons, first.icon))),
      );
    const nav = frame.querySelector("nav");
    const middle = frame.querySelector<HTMLElement>(
      '[data-slot="file-center"]',
    );
    const context =
      grouped && document.createElement("canvas").getContext("2d");
    const measure = () => {
      const width = frame.clientWidth;
      const style = getComputedStyle(frame);
      const padding =
        (parseFloat(style.paddingLeft) || 0) +
        (parseFloat(style.paddingRight) || 0);
      const room = width - padding - (end?.getBoundingClientRect().width ?? 0);
      const path = grouped && nav ? breadcrumbWidth(nav) : 0;
      if (context) context.font = `14px ${style.fontFamily}`;
      const next = grouped
        ? fitCommands(width, room, path, choices, center, (label) =>
            context ? context.measureText(label).width : label.length * 9,
          )
        : toolbarFit(width, choices);
      setFit((current) =>
        current.layout === next.layout &&
        current.center === next.center &&
        current.shown === next.shown &&
        current.folded === next.folded
          ? current
          : next,
      );
      if (middle && end) {
        // Reserve exactly as much space after the controls as centering needs.
        // In split frames a complete breadcrumb can use that spare space.
        const span = middle.getBoundingClientRect().width;
        const free = room - bar.getBoundingClientRect().width - span;
        const side = (width - padding - span) / 2;
        const start = Math.max(side, width <= 1000 ? path + 8 : 0);
        middle.style.marginInlineEnd = `${Math.max(8, free - start)}px`;
      }
    };
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    if (grouped) observer.observe(bar);
    if (grouped && nav) observer.observe(nav);
    if (grouped && end) observer.observe(end);
    if (middle) observer.observe(middle);
    document.fonts?.addEventListener("loadingdone", measure);
    measure();
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [bar, groups, fit.center, fit.layout]);
  if (!menu) return {};
  const { data, invoke } = menu;
  const shown = groups.choices.slice(0, fit.shown);
  const centered = fit.center && groups.center.length > 0;
  const hidden = groups.all.filter((g) =>
    g.center ? !centered : !shown.includes(g),
  );
  const exports = data.items.filter((i) => i.group === "export");
  const actions = hidden.map((g) => subGroup(g, invoke));
  const save = writable && data.save;
  const output = exports.length > 0 || data.print || data.copy;
  return {
    commandLayout: fit.layout === "medium" ? ("regular" as const) : fit.layout,
    center: centered ? (
      <fieldset
        data-slot="file-center"
        aria-label="Document navigation"
        className={cn(
          "mx-2 flex shrink-0 items-center",
          centerGap(groups.center) === 4 ? "gap-1" : "gap-0.5",
        )}
      >
        {buttons(groups.center, invoke, groups.center.length, fit.layout)}
      </fieldset>
    ) : undefined,
    toolbar: (
      <div
        ref={slot}
        data-slot="file-tools"
        className={
          fit.layout && shown.length
            ? "flex shrink-0 items-center gap-1 pr-1"
            : "flex shrink-0 items-center gap-1"
        }
      >
        {buttons(shown, invoke, fit.folded, fit.layout)}
        {shown.length > 0 && divider()}
      </div>
    ),
    documentItems: (
      <>
        {hidden.length > 2 ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <WrenchIcon aria-hidden />
              Tools
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              sideOffset={4}
              alignOffset={-4}
              className={standardMenu}
            >
              {actions}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : (
          actions
        )}
        {save && (
          <>
            {hidden.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                Autosaves to this file
              </DropdownMenuLabel>
              <DropdownMenuItem onClick={() => invoke(":save")}>
                <SaveIcon aria-hidden />
                Save now<DropdownMenuShortcut>⌘S</DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
        {output && (hidden.length > 0 || save) && <DropdownMenuSeparator />}
        {data.copy && (
          <DropdownMenuItem onClick={() => invoke(":copy")}>
            <CopyPlusIcon aria-hidden />
            Save a copy…
          </DropdownMenuItem>
        )}
        {exports.length > 0 && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <commandIcons.fileOutput aria-hidden />
              Export
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-56 max-w-[calc(100vw-1rem)]">
              {exports.map((i) => commandItem(i, invoke))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {data.print && (
          <DropdownMenuItem
            disabled={data.printing}
            onClick={() => invoke(":print")}
          >
            <PrinterIcon aria-hidden />
            {data.printing ? "Preparing…" : "Print…"}
            <DropdownMenuShortcut>⌘P</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
      </>
    ),
  };
}
