import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { type ReactElement, useEffect, useRef, useState } from "react";
import type { ScreenLocation } from "./feature";
import { type HistoryAccess, historySteps } from "./history-access";
import type { Frame } from "./layout";

export function HistoryButton({
  frame,
  access,
  step,
  choose,
  trigger,
  title,
}: {
  frame: Frame;
  access?: HistoryAccess;
  step: -1 | 1;
  choose: (index: number) => void;
  trigger: ReactElement;
  title: (location: ScreenLocation) => string;
}) {
  const [menu, setMenu] = useState(false);
  const timeout = useRef<number | undefined>(undefined),
    held = useRef(false);
  useEffect(() => () => window.clearTimeout(timeout.current), []);
  const entries = historySteps(frame, access, step);
  return (
    <DropdownMenu
      open={menu}
      onOpenChange={(open) => {
        if (!open) setMenu(false);
      }}
    >
      <DropdownMenuTrigger
        render={trigger}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          held.current = false;
          timeout.current = window.setTimeout(() => {
            held.current = true;
            setMenu(true);
          }, 500);
        }}
        onPointerUp={() => window.clearTimeout(timeout.current)}
        onPointerLeave={() => window.clearTimeout(timeout.current)}
        onContextMenu={(e) => {
          e.preventDefault();
          held.current = true;
          setMenu(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || (e.key === "F10" && e.shiftKey)) {
            e.preventDefault();
            setMenu(true);
          }
        }}
        onClick={() => {
          if (!held.current && entries[0] !== undefined) choose(entries[0]);
          held.current = false;
        }}
      />
      <DropdownMenuContent>
        {entries.map((i) => (
          <DropdownMenuItem
            key={i}
            onClick={() => {
              choose(i);
              setMenu(false);
            }}
          >
            {frame.entries[i] && title(frame.entries[i])}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
