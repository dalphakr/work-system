import { Field, FieldLabel } from "@work-system/ui/components/ui/field";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { useId } from "react";

export type TabListLayout = "horizontal" | "vertical";

const tabLists: { value: TabListLayout; label: string }[] = [
  { value: "horizontal", label: "Horizontal" },
  { value: "vertical", label: "Vertical" },
];

export interface AppearanceSettingsProps {
  tabList: TabListLayout;
  onTabListChange?: (layout: TabListLayout) => void;
}

/** Settings › Preferences › Appearance. */
export function AppearanceSettings({
  tabList,
  onTabListChange,
}: AppearanceSettingsProps) {
  const id = useId();
  return (
    <Field className="max-w-sm">
      <FieldLabel htmlFor={id}>Tab list</FieldLabel>
      <Select
        items={tabLists}
        value={tabList}
        onValueChange={(value) => {
          const layout = tabLists.find((item) => item.value === value);
          if (layout) onTabListChange?.(layout.value);
        }}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {tabLists.map((layout) => (
              <SelectItem key={layout.value} value={layout.value}>
                {layout.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}
