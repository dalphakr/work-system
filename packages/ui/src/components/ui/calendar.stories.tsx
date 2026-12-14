import type { Meta, StoryObj } from "@storybook/react-vite";
import { Calendar } from "./calendar";

const meta = {
  title: "Components/Calendar",
  component: Calendar,
} satisfies Meta<typeof Calendar>;

export default meta;
type Story = StoryObj<typeof meta>;

// The example "today" is November 19 and PRA-001 is due on November 27.
const exampleToday = new Date(2026, 10, 19);

export const SingleDate: Story = {
  render: () => (
    <Calendar
      mode="single"
      today={exampleToday}
      defaultMonth={exampleToday}
      selected={new Date(2026, 10, 27)}
    />
  ),
};

export const Range: Story = {
  render: () => (
    <Calendar
      mode="range"
      today={exampleToday}
      defaultMonth={exampleToday}
      selected={{ from: new Date(2026, 10, 18), to: new Date(2026, 10, 21) }}
    />
  ),
};
