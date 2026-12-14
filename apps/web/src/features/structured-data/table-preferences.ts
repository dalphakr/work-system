import { z } from "zod";
import { readStorageJson, writeStorage } from "../../storage.ts";

const sort = z.object({
  column: z.string(),
  direction: z.enum(["asc", "desc"]),
});
const filter = z.object({
  id: z.string(),
  column: z.string(),
  operator: z.enum(["=", "≠", ">", "<", "contains", "is null", "is not null"]),
  value: z.string(),
});
const preferences = z.object({
  sort: sort.optional(),
  filters: z.array(filter),
  order: z.array(z.string()),
  hidden: z.array(z.string()),
});
export type TablePreferences = z.output<typeof preferences>;
export function readTablePreferences(key: string): TablePreferences {
  return (
    preferences.safeParse(readStorageJson(key)).data ?? {
      filters: [],
      order: [],
      hidden: [],
    }
  );
}
export function saveTablePreferences(key: string, value: TablePreferences) {
  writeStorage(key, JSON.stringify(value));
}
export function rowFilters(
  filters: TablePreferences["filters"],
  isNumeric: (column: string) => boolean = () => false,
) {
  // Adding a filter opens with a blank value. A numeric comparison needs a
  // value before it can run. Text comparisons still allow empty strings.
  return filters
    .filter(
      ({ column, operator, value }) =>
        operator === "is null" ||
        operator === "is not null" ||
        operator === "contains" ||
        value.trim() !== "" ||
        !isNumeric(column),
    )
    .map(({ column, operator, value }) =>
      operator === "is null" || operator === "is not null"
        ? { column, operator }
        : { column, operator, value },
    );
}
