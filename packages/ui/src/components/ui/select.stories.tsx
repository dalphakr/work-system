import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "./combobox";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  type SelectTriggerProps,
  SelectValue,
} from "./select";

const meta = {
  title: "Components/Select and Combobox",
  component: Select,
} satisfies Meta<typeof Select>;

export default meta;
type Story = StoryObj<typeof meta>;

const priorities = ["High", "Medium", "Low"];
const sizes: NonNullable<SelectTriggerProps["size"]>[] = [
  "lg",
  "default",
  "sm",
  "xs",
];
const variants: NonNullable<SelectTriggerProps["variant"]>[] = [
  "default",
  "ghost",
];

export const SelectSizesAndStyles: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      {variants.map((variant) =>
        sizes.map((size) => (
          <div key={`${variant}-${size}`} className="flex items-center gap-4">
            <span className="w-28 font-mono text-xs text-muted-foreground">
              {variant} / {size}
            </span>
            <Select defaultValue="High">
              <SelectTrigger variant={variant} size={size} className="w-80">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {priorities.map((priority) => (
                    <SelectItem key={priority} value={priority}>
                      {priority}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Select>
              <SelectTrigger variant={variant} size={size} className="w-80">
                <SelectValue placeholder="Select an item" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {priorities.map((priority) => (
                    <SelectItem key={priority} value={priority}>
                      {priority}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        )),
      )}
    </div>
  ),
};

/** Open list with a group label, as in the shadcn Select example. */
export const SelectOpen: Story = {
  render: () => (
    <Select defaultValue="Medium" defaultOpen>
      <SelectTrigger className="w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>Priority</SelectLabel>
          {priorities.map((priority) => (
            <SelectItem key={priority} value={priority}>
              {priority}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  ),
};

const projects = ["Project A", "Project B"];

export const ComboboxStyles: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      {(["default", "ghost"] as const).map((variant) => (
        <Combobox key={variant} items={projects} defaultValue="Project A">
          <ComboboxInput
            variant={variant}
            placeholder="Select a project"
            className="w-80"
          />
          <ComboboxContent>
            <ComboboxEmpty>No projects found.</ComboboxEmpty>
            <ComboboxList>
              {(project: string) => (
                <ComboboxItem key={project} value={project}>
                  {project}
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
      ))}
    </div>
  ),
};
