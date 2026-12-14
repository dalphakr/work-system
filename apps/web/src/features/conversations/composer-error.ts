import { useState } from "react";

// Keep concurrent failures in arrival order. Clearing the latest restores any
// unresolved earlier failure without taking another line from the editor.
export function useComposerError(...messages: (string | undefined)[]) {
  const [previous, setPrevious] = useState<string[]>([]);
  const active = messages.filter((text): text is string => !!text);
  const ordered = [
    ...new Set([
      ...previous.filter((text) => active.includes(text)),
      ...active,
    ]),
  ];
  if (
    previous.length !== ordered.length ||
    ordered.some((message, i) => previous[i] !== message)
  )
    setPrevious(ordered);
  return ordered.at(-1);
}
