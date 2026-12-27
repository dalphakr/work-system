import type { Settings, View, Zoom } from "./layout.ts";

export type Command = {
  id: string;
  label: string;
  icon?:
    | "layout"
    | "rows"
    | "portrait"
    | "book"
    | "zoomOut"
    | "zoomIn"
    | "rotate"
    | "find";
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  separator?: boolean;
  counter?: { current: number; total: number };
  run: (value?: number) => void;
};

export function controls(options: {
  settings: Settings;
  page: number;
  total: number;
  percent: number;
  thumbnails: boolean;
  finding: boolean;
  change: (settings: Partial<Settings>) => void;
  jump: (number: number) => void;
  zoomBy: (direction: number) => void;
  find: () => void;
}) {
  const { settings, change, percent, thumbnails } = options;
  const viewChoice = (
    view: View,
    label: string,
    icon: Command["icon"],
  ): Command => ({
    id: view,
    label,
    icon,
    checked: settings.view === view,
    run: () => change({ view }),
  });
  const view: Command[] = [
    {
      id: "thumbnails",
      label: "Thumbnails",
      icon: "layout",
      shortcut: "⌥⌘2",
      checked: thumbnails,
      run: () => change({ thumbnails: !thumbnails }),
    },
    {
      ...viewChoice("continuous", "Continuous scroll", "rows"),
      separator: true,
    },
    viewChoice("single", "Single page", "portrait"),
    viewChoice("two", "Two pages", "book"),
  ];
  const zoomChoice = (zoom: Zoom, label: string): Command => ({
    id: `zoom-${zoom}`,
    label,
    checked: settings.zoom === zoom,
    run: () => change({ zoom }),
  });
  const zoom: Command[] = [
    zoomChoice("auto", "Automatic"),
    zoomChoice("fit-width", "Fit width"),
    zoomChoice("fit-page", "Fit page"),
    { ...zoomChoice(1, "Actual size"), shortcut: "⌘0" },
    ...[50, 75, 125, 150, 200, 400].map((v) => ({
      ...zoomChoice(v / 100, `${v}%`),
      separator: v === 50,
    })),
  ];
  const rotate: Command = {
    id: "rotate",
    label: "Rotate clockwise",
    icon: "rotate",
    shortcut: "⌘]",
    run: () => change({ rotation: (settings.rotation + 90) % 360 }),
  };
  const find: Command = {
    id: "find",
    label: "Find in PDF",
    icon: "find",
    shortcut: "⌘F",
    checked: options.finding,
    run: options.find,
  };
  const page: Command = {
    id: "page",
    label: "Page",
    counter: { current: options.page, total: options.total },
    run: (value) => {
      if (value !== undefined) options.jump(value);
    },
  };
  const out: Command = {
    id: "out",
    label: "Zoom out",
    icon: "zoomOut",
    shortcut: "⌘−",
    disabled: percent <= 25,
    run: () => options.zoomBy(-1),
  };
  const into: Command = {
    id: "in",
    label: "Zoom in",
    icon: "zoomIn",
    shortcut: "⌘+",
    disabled: percent >= 400,
    run: () => options.zoomBy(1),
  };
  return { view, zoom, page, out, into, rotate, find, percent };
}

export type Controls = ReturnType<typeof controls>;
export function headerActions(
  tools: Controls,
  narrow: boolean,
  compact: boolean,
) {
  const { view, zoom, page, out, into, rotate, find, percent } = tools;
  const bar = { placement: "toolbar", presentation: "icon" };
  if (narrow) return [rotate, { ...find, checked: undefined }];
  return [
    ...view.map((item) => ({ ...item, ...bar, menu: "View" })),
    { ...page, ...bar },
    { ...out, ...bar },
    ...zoom.map((item) => ({
      ...item,
      ...bar,
      menu: "Zoom",
      menuValue: `${percent}%`,
    })),
    { ...into, ...bar },
    compact ? rotate : { ...rotate, ...bar },
    { ...find, ...bar },
  ];
}
