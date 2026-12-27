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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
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
import { Fragment, useLayoutEffect, useMemo, useState } from "react";
import { z } from "zod";

const icons = {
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
const command = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9][-a-zA-Z0-9_.:]{0,79}$/),
  label: name,
  group: z.enum(["tools", "export"]).optional(),
  placement: z.literal("toolbar").optional(),
  presentation: z.enum(["icon", "label"]).optional(),
  menu: name.max(32).optional(),
  icon: z.enum(Object.keys(icons) as (keyof typeof icons)[]).optional(),
  disabled: z.boolean().optional(),
  checked: z.boolean().optional(),
  separator: z.boolean().optional(),
  shortcut: z
    .string()
    .regex(/^[⌘⌥⇧⌃]+[A-Z0-9+−=[\]]$/)
    .max(8)
    .optional(),
  menuValue: z
    .string()
    .regex(/^\d{1,5}%?$/)
    .optional(),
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
      new Set(items.map((i) => i.id)).size === items.length &&
      items.every(
        (i) =>
          !reserved.test(i.label) &&
          (!i.menu || !reserved.test(i.menu)) &&
          (!i.counter ||
            (i.placement === "toolbar" && !i.menu && i.group !== "export")) &&
          (!i.menuValue || !!i.menu),
      ),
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
};
function groupActions(items: Action[]) {
  const groups = new Map<string, Group>();
  for (const item of items) {
    if (item.group === "export") continue;
    const key = item.menu ? `menu:${item.menu}` : `action:${item.id}`;
    const group: Group = groups.get(key) ?? {
      key,
      label: item.menu ?? item.label,
      items: [],
      dropdown: !!item.menu,
      primary: false,
    };
    group.items.push(item);
    group.primary ||= item.placement === "toolbar";
    groups.set(key, group);
  }
  return [...groups.values()];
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
    <div className="mx-2 flex items-center gap-1.5 text-sm tabular-nums">
      <Input
        aria-label={item.label}
        inputMode="numeric"
        className="w-11 px-1 text-center"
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

function commandItem(item: Action, invoke: DocumentMenu["invoke"]) {
  if (item.counter)
    return <Counter key={item.id} item={item} invoke={invoke} />;
  const Icon =
    icons[item.icon ?? (item.group === "export" ? "download" : "file")];
  const parts = item.label.match(/^(.+?) (\(\*?\.[a-z0-9.]+\))$/i);
  const content = (
    <>
      {(item.icon || item.checked === undefined) && <Icon aria-hidden />}
      <span className="min-w-0 truncate" title={item.label}>
        {parts?.[1] ?? item.label}
        {parts && <span className="text-muted-foreground"> {parts[2]}</span>}
      </span>
      {item.shortcut && (
        <DropdownMenuShortcut>{item.shortcut}</DropdownMenuShortcut>
      )}
    </>
  );
  const props = { disabled: item.disabled, onClick: () => invoke(item.id) };
  return (
    <Fragment key={item.id}>
      {item.separator && <DropdownMenuSeparator />}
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
function subGroup(group: Group, invoke: DocumentMenu["invoke"]) {
  const first = group.items[0];
  if (!first) return null;
  if (!group.dropdown) return commandItem(first, invoke);
  const Icon = icons[group.items[0]?.icon ?? "file"];
  return (
    <DropdownMenuSub key={group.key}>
      <DropdownMenuSubTrigger>
        <Icon aria-hidden />
        {group.label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-60 max-w-[calc(100vw-1rem)]">
        {group.items.map((item) => commandItem(item, invoke))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function iconOnly(item: Action, compact: boolean) {
  if (item.presentation) return item.presentation === "icon";
  return (
    compact ||
    item.icon === "undo" ||
    item.icon === "redo" ||
    item.icon === "find"
  );
}

function actionButton(
  g: Group,
  invoke: DocumentMenu["invoke"],
  compact: boolean,
) {
  const item = g.items[0];
  if (!item) return null;
  const Icon = icons[item.icon ?? "file"];
  if (item.counter) return <Counter key={g.key} item={item} invoke={invoke} />;
  const onlyIcon = iconOnly(item, compact);
  const tip = item.shortcut ? `${g.label} ${item.shortcut}` : g.label;
  const button = (
    <Button
      key={g.key}
      size={onlyIcon && !g.dropdown ? "icon" : "default"}
      className={
        item.menuValue
          ? "w-19 justify-between px-2 font-normal tabular-nums"
          : onlyIcon && g.dropdown
            ? "w-12 gap-1 px-1"
            : "font-normal"
      }
      variant="ghost"
      aria-label={g.label}
      title={tip}
      aria-pressed={g.dropdown ? undefined : item.checked}
      disabled={!g.dropdown && item.disabled}
      onClick={g.dropdown ? undefined : () => invoke(item.id)}
    >
      {!item.menuValue && <Icon aria-hidden />}
      {item.menuValue ??
        (!onlyIcon && <span className="max-w-44 truncate">{g.label}</span>)}
      {g.dropdown && <ChevronDownIcon aria-hidden className="opacity-60" />}
    </Button>
  );
  if (g.dropdown)
    return (
      <DropdownMenu key={g.key}>
        <DropdownMenuTrigger render={button} />
        <DropdownMenuContent
          align={item.checked !== undefined ? "end" : "start"}
          className={
            item.menuValue
              ? "w-46"
              : item.checked !== undefined
                ? "w-58"
                : "w-60 max-w-[calc(100vw-1rem)]"
          }
        >
          {g.items.map((i) => commandItem(i, invoke))}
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

/** The breadcrumb and comments always have priority. The same invocation is
 * exposed in exactly one place, including on a floating shared header. */
export function useFileCommands(
  menu: DocumentMenu | undefined,
  writable: boolean,
) {
  const [bar, slot] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const groups = useMemo(
    () => groupActions(menu?.data.items ?? []),
    [menu?.data.items],
  );
  useLayoutEffect(() => {
    if (!bar) return;
    const frame = bar.closest("header");
    if (!frame) return;
    const measure = () => setWidth(frame.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    measure();
    return () => observer.disconnect();
  }, [bar]);
  if (!menu) return {};
  const { data, invoke } = menu;
  const compact = width < 900;
  const choices = groups.filter((g) => g.primary);
  const shown: Group[] = [];
  let room = width - (compact ? 368 : 464);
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
    shown.push(g);
  }
  const hidden = groups.filter((g) => !shown.includes(g));
  const exports = data.items.filter((i) => i.group === "export");
  const actions = hidden.map((g) => subGroup(g, invoke));
  const save = writable && data.save;
  const output = exports.length > 0 || data.print || data.copy;
  return {
    toolbar: (
      <div
        ref={slot}
        data-slot="file-tools"
        className="flex shrink-0 items-center gap-1"
      >
        {shown.map((g) => actionButton(g, invoke, compact))}
        {shown.length > 0 && <span aria-hidden className="mx-1 h-5 border-l" />}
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
            <DropdownMenuSubContent className="w-60 max-w-[calc(100vw-1rem)]">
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
              <DownloadIcon aria-hidden />
              Export
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-64 max-w-[calc(100vw-1rem)]">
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
