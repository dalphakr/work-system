export type DisplayOptions = {
  lineNumbers?: boolean;
  minimap?: boolean;
};

export function display(
  options: DisplayOptions | undefined,
  width: number,
  preview: boolean,
) {
  const numbers = options?.lineNumbers !== false;
  return {
    lineNumbers: numbers ? ("on" as const) : ("off" as const),
    lineDecorationsWidth: numbers ? 16 : 8,
    folding: numbers && !preview,
    minimap: {
      enabled: !preview && options?.minimap !== false && width >= 600,
    },
  };
}

export function fileMenu(revision: number, editable: boolean, legacy = false) {
  const items = [{ id: "find", label: "Find…", icon: "find", shortcut: "⌘F" }];
  if (editable) {
    items.push({
      id: "replace",
      label: "Replace…",
      icon: "replace",
      shortcut: "⌥⌘F",
    });
  }
  return {
    revision,
    copy: false,
    print: false,
    printing: false,
    save: editable,
    items: legacy
      ? items.map(({ id, label }) => ({
          id,
          label,
          icon: id === "find" ? "find" : "text",
        }))
      : items,
  };
}
