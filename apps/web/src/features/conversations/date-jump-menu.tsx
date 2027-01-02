import { Calendar } from "@work-system/ui/components/ui/calendar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import { DateDivider } from "@work-system/ui/patterns/thread/date-divider";
import { useEffect, useRef, useState } from "react";

function startOfDay(year: number, month: number, day: number) {
  return new Date(year, month, day);
}

/** The start of the same local day a month ago, clamped to that month's length. */
function monthAgo(now: Date) {
  const lastDay = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  return startOfDay(
    now.getFullYear(),
    now.getMonth() - 1,
    Math.min(now.getDate(), lastDay),
  );
}

/**
 * The date divider of a channel feed, with the menu that moves the feed to a
 * point in time (01 C-14). `onJump(null)` returns to the most recent items.
 */
export function DateJumpMenu({
  label,
  onJump,
  pillOnly,
}: {
  label: string;
  onJump: (at: Date | null) => void;
  pillOnly?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // Choosing "Jump to a specific date" closes the menu while the Calendar
  // opens, so the menu must not take focus back to the divider.
  const openingCalendar = useRef(false);
  const dividerButton = () => root.current?.querySelector("button") ?? null;
  // DateDivider doesn't take popup props, so its button announces the menu
  // here. The hidden anchors below position the popups only.
  useEffect(() => {
    const button = dividerButton();
    button?.setAttribute("aria-haspopup", "menu");
    button?.setAttribute("aria-expanded", String(menuOpen));
  });
  const today = new Date();
  function jumpToDay(date: Date) {
    setCalendarOpen(false);
    onJump(startOfDay(date.getFullYear(), date.getMonth(), date.getDate()));
  }
  // Both popups open under the divider's button, which is centered on the
  // line, so the hidden anchors sit half a button height below it. They stay
  // out of the tab order.
  const anchor = (
    <span
      aria-hidden
      tabIndex={-1}
      className="absolute top-3.5 left-1/2 size-0"
    />
  );
  // In a sticky group the scrolling rule already owns the divider slot.
  // File comments still style this wrapper as the first row of a list.
  return (
    <div
      ref={root}
      data-slot={pillOnly ? undefined : "date-divider"}
      className="relative"
    >
      <DateDivider
        label={label}
        pillOnly={pillOnly}
        onClick={() => {
          openingCalendar.current = false;
          setMenuOpen((open) => !open);
        }}
      />
      <DropdownMenu
        open={menuOpen}
        onOpenChange={(open, details) => {
          // A press on the divider toggles the menu through its own click.
          const onDivider =
            details.reason === "outside-press" &&
            details.event.target instanceof Node &&
            !!dividerButton()?.contains(details.event.target);
          if (!onDivider) setMenuOpen(open);
        }}
      >
        <DropdownMenuTrigger render={anchor} nativeButton={false} />
        <DropdownMenuContent
          align="center"
          className="w-auto"
          finalFocus={() => !openingCalendar.current && dividerButton()}
        >
          <DropdownMenuItem onClick={() => onJump(null)}>
            Most recent
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() =>
              onJump(
                startOfDay(
                  today.getFullYear(),
                  today.getMonth(),
                  today.getDate() - 7,
                ),
              )
            }
          >
            Last week
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onJump(monthAgo(today))}>
            Last month
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onJump(new Date(0))}>
            The very beginning
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              openingCalendar.current = true;
              setCalendarOpen(true);
            }}
          >
            Jump to a specific date
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
        <PopoverTrigger render={anchor} nativeButton={false} />
        <PopoverContent className="w-auto p-3" finalFocus={dividerButton}>
          <Calendar
            mode="single"
            disabled={{ after: today }}
            defaultMonth={today}
            onSelect={(date) => date && jumpToDay(date)}
            className="p-0"
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}
