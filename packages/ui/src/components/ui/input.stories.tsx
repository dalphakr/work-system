import type { Meta, StoryObj } from "@storybook/react-vite";
import { Checkbox } from "./checkbox";
import { Input } from "./input";
import { Label } from "./label";
import { NativeSelect, NativeSelectOption } from "./native-select";
import { Switch } from "./switch";
import { Textarea } from "./textarea";

const meta = {
  title: "Components/Input Fields",
  component: Input,
} satisfies Meta<typeof Input>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Fields: Story = {
  render: () => (
    <div className="flex w-80 flex-col gap-4">
      <Input placeholder="Search" />
      <Input placeholder="Invalid" aria-invalid />
      <Input placeholder="Disabled" disabled />
      <Textarea placeholder="Write a reply" />
      <NativeSelect defaultValue="high">
        <NativeSelectOption value="high">High</NativeSelectOption>
        <NativeSelectOption value="medium">Medium</NativeSelectOption>
        <NativeSelectOption value="low">Low</NativeSelectOption>
      </NativeSelect>
      <div className="flex items-center gap-2">
        <Checkbox id="private" />
        <Label htmlFor="private">Private</Label>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox id="done" defaultChecked />
        <Label htmlFor="done">Completed</Label>
      </div>
      <div className="flex items-center gap-2">
        <Switch id="notifications" defaultChecked />
        <Label htmlFor="notifications">Notifications</Label>
      </div>
    </div>
  ),
};
