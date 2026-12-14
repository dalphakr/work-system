import { Button } from "@work-system/ui/components/ui/button";
import { Calendar } from "@work-system/ui/components/ui/calendar";
import { PopoverContent } from "@work-system/ui/components/ui/popover";

function parseDateOnly(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!parts) return undefined;
  return new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
}

function formatDateOnly(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function IssueDueDatePopoverContent({
  dueDate,
  align = "end",
  onChange,
}: {
  dueDate: string | null | undefined;
  align?: "start" | "center" | "end";
  onChange: (value: string | null) => void;
}) {
  const selected = parseDateOnly(dueDate);
  return (
    <PopoverContent align={align} className="w-auto gap-0 p-3">
      <Calendar
        mode="single"
        selected={selected}
        defaultMonth={selected}
        onSelect={(date) => onChange(date ? formatDateOnly(date) : null)}
        className="p-0"
      />
      {dueDate && (
        <Button
          variant="ghost"
          className="w-full"
          onClick={() => onChange(null)}
        >
          Clear due date
        </Button>
      )}
    </PopoverContent>
  );
}
