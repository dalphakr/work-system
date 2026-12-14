import type { schemaCommands } from "@work-system/protocol/rdb-structure";
import { commonColumnTypes } from "@work-system/ui/screens/structured-data/table-dialogs";
import type { z } from "zod";

type EnumType = NonNullable<
  z.output<typeof schemaCommands.list.output>["enum_types"]
>[number];

/**
 * Types of the Column type Combobox: commonColumnTypes, then the RDB's enum
 * types by name in public and as schema.name elsewhere (08 DE-02, P-309).
 */
export function columnTypeOptions(enumTypes: readonly EnumType[] = []) {
  return [
    ...commonColumnTypes,
    ...enumTypes.map((type) =>
      type.schema === "public" ? type.name : `${type.schema}.${type.name}`,
    ),
  ];
}

/**
 * The labels of the RDB enum type a Column type names, such as a Column added
 * or a table created on an Issue branch (08 DE-02, P-309).
 */
export function enumLabels(
  enumTypes: readonly EnumType[] | undefined,
  columnType: string,
) {
  const unquoted = columnType.replaceAll('"', "");
  const qualified = unquoted.includes(".") ? unquoted : `public.${unquoted}`;
  return enumTypes?.find((type) => `${type.schema}.${type.name}` === qualified)
    ?.labels;
}
