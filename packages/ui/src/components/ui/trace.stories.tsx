import type { Meta, StoryObj } from "@storybook/react-vite";
import { CheckIcon, TerminalIcon, XIcon } from "lucide-react";
import { Spinner } from "./spinner";
import {
  Trace,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "./trace";

const meta = {
  title: "Components/Trace",
  component: Trace,
} satisfies Meta<typeof Trace>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Statuses: Story = {
  render: () => (
    <Trace className="w-96">
      <TraceLine>
        <TraceIcon>
          <CheckIcon />
        </TraceIcon>
        <TraceTitle>Read packages/db/src/schema/notifications.ts</TraceTitle>
        <TraceDescription>2s</TraceDescription>
      </TraceLine>
      <TraceLine status="running">
        <TraceIcon>
          <Spinner />
        </TraceIcon>
        <TraceTitle>Running pnpm --filter @work-system/db check</TraceTitle>
      </TraceLine>
      <TraceLine status="error">
        <TraceIcon>
          <XIcon />
        </TraceIcon>
        <TraceTitle>Conflicts with main</TraceTitle>
      </TraceLine>
      <TraceLine status="pending">
        <TraceIcon>
          <TerminalIcon />
        </TraceIcon>
        <TraceTitle>Open a pull request</TraceTitle>
      </TraceLine>
    </Trace>
  ),
};
