import type { Meta, StoryObj } from "@storybook/react-vite";
import { runningItems } from "@work-system/ui/patterns/agent/agent.fixtures";
import { WorkLog } from "@work-system/ui/patterns/agent/work-log";
import { AgentReply } from "@work-system/ui/patterns/thread/agent-reply";
import { useState } from "react";
import { crmPlugin, hanbit, slidesPlugin } from "./plugin.fixtures";
import {
  type PluginInputField,
  PluginInputRequestCard,
  PluginInputRequestDialog,
} from "./plugin-input-request";

// 07 PB-09. A plugin's tool asks the member for input while it runs
// (MCP elicitation/create). A call from a plugin view or the host shows a
// Dialog over that view. A call from the Agent shows a card in the place of
// the approval card under the Agent reply.

const meta = {
  title: "Patterns/Plugin/Input request",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** A slide layout thumbnail, drawn as an SVG for the stories. */
function layoutThumbnail(blocks: string) {
  const svg = [
    "<svg xmlns='http://www.w3.org/2000/svg' width='160' height='90' viewBox='0 0 160 90'>",
    "<rect width='160' height='90' fill='white'/>",
    blocks,
    "</svg>",
  ].join("");
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const layoutFields: PluginInputField[] = [
  {
    key: "layout",
    label: "Layout",
    kind: "choice",
    value: "title-and-content",
    options: [
      {
        value: "title",
        label: "Title",
        description: "A large title with a subtitle",
        imageSrc: layoutThumbnail(
          "<rect x='24' y='30' width='112' height='14' rx='2' fill='silver'/><rect x='48' y='52' width='64' height='8' rx='2' fill='gainsboro'/>",
        ),
      },
      {
        value: "title-and-content",
        label: "Title and content",
        description: "A title with a bulleted list",
        imageSrc: layoutThumbnail(
          "<rect x='16' y='14' width='80' height='10' rx='2' fill='silver'/><rect x='16' y='34' width='128' height='6' rx='2' fill='gainsboro'/><rect x='16' y='48' width='112' height='6' rx='2' fill='gainsboro'/><rect x='16' y='62' width='96' height='6' rx='2' fill='gainsboro'/>",
        ),
      },
      {
        value: "two-columns",
        label: "Two columns",
        description: "A title with two side-by-side columns",
        imageSrc: layoutThumbnail(
          "<rect x='16' y='14' width='80' height='10' rx='2' fill='silver'/><rect x='16' y='34' width='60' height='42' rx='2' fill='gainsboro'/><rect x='84' y='34' width='60' height='42' rx='2' fill='gainsboro'/>",
        ),
      },
    ],
  },
];

const callFields: PluginInputField[] = [
  {
    key: "summary",
    label: "Summary",
    kind: "text",
    value: "Renewal terms for next year",
  },
  {
    key: "minutes",
    label: "Duration (minutes)",
    kind: "number",
    value: "30",
  },
  {
    key: "status",
    label: "Status",
    kind: "choice",
    value: hanbit.status,
    options: [
      { value: "Lead", label: "Lead" },
      { value: "Active", label: "Active" },
      { value: "Paused", label: "Paused" },
      { value: "Churned", label: "Churned" },
    ],
  },
  {
    key: "followUp",
    label: "Follow up next week",
    description: "Adds a task for the owner of the company.",
    kind: "boolean",
    value: true,
  },
];

/** Keeps the fields' values in state so the controls respond. */
function useFieldValues(initial: PluginInputField[]) {
  const [fields, setFields] = useState(initial);
  const onValueChange = (key: string, value: string | boolean | null) =>
    setFields((current) =>
      current.map((field) => {
        if (field.key !== key) return field;
        if (field.kind === "boolean") {
          return { ...field, error: undefined, value: value === true };
        }
        if (field.kind === "choice") {
          return {
            ...field,
            error: undefined,
            value: typeof value === "string" ? value : null,
          };
        }
        return {
          ...field,
          error: undefined,
          value: typeof value === "string" ? value : "",
        };
      }),
    );
  return { fields, onValueChange };
}

/** The Slides view asks which layout the new slide uses, with pictures. */
export const DialogWithImages: Story = {
  render: function Render() {
    const { fields, onValueChange } = useFieldValues(layoutFields);
    return (
      <PluginInputRequestDialog
        open
        plugin={slidesPlugin}
        message="Choose a layout for the new slide"
        fields={fields}
        onValueChange={onValueChange}
      />
    );
  },
};

/** The CRM view logs a call, with text, number, choice and check fields. */
export const DialogWithFields: Story = {
  render: function Render() {
    const { fields, onValueChange } = useFieldValues(callFields);
    return (
      <PluginInputRequestDialog
        open
        plugin={crmPlugin}
        message={`Log a call with ${hanbit.name}`}
        fields={fields}
        onValueChange={onValueChange}
      />
    );
  },
};

/**
 * Continue with a required field left empty: the label ends with `*` and the
 * field shows why under it (07 PB-09). The host sets `error` until it's filled.
 */
export const DialogRequiredEmpty: Story = {
  render: function Render() {
    const { fields, onValueChange } = useFieldValues([
      {
        key: "summary",
        label: "Summary",
        kind: "text",
        value: "",
        required: true,
        error: "This field is required.",
      },
      {
        key: "status",
        label: "Status",
        kind: "choice",
        value: null,
        required: true,
        error: "This field is required.",
        options: [
          { value: "Lead", label: "Lead" },
          { value: "Active", label: "Active" },
        ],
      },
      {
        key: "agree",
        label: "Share the notes with the account owner",
        kind: "boolean",
        value: false,
        required: true,
        error: "This field is required.",
      },
    ]);
    return (
      <PluginInputRequestDialog
        open
        plugin={crmPlugin}
        message={`Log a call with ${hanbit.name}`}
        fields={fields}
        onValueChange={onValueChange}
      />
    );
  },
};

/** A number field that isn't a number, under its description. */
export const DialogInvalidNumber: Story = {
  render: function Render() {
    const { fields, onValueChange } = useFieldValues(
      callFields.map((field) =>
        field.kind === "number"
          ? {
              ...field,
              value: "half an hour",
              required: true,
              description: "Rounded to the nearest 5 minutes.",
              error: "Enter a valid number.",
            }
          : field,
      ),
    );
    return (
      <PluginInputRequestDialog
        open
        plugin={crmPlugin}
        message={`Log a call with ${hanbit.name}`}
        fields={fields}
        onValueChange={onValueChange}
      />
    );
  },
};

/** The server refused the picked picture: its sentence shows under the list. */
export const CardImageChoiceError: Story = {
  render: () => (
    <div className="w-120 max-w-full bg-background">
      <AgentReplyWithRequest
        initial={layoutFields.map((field) => ({
          ...field,
          required: true,
          error: "This layout isn't available in this presentation.",
        }))}
        plugin={slidesPlugin}
        message="Choose a layout for the new slide"
      />
    </div>
  ),
};

/**
 * The Agent's call waits for the owner under the Agent reply. The run is
 * `waiting_approval` until the request is answered (04 15-2).
 */
function AgentReplyWithRequest({
  initial,
  plugin,
  message,
}: {
  initial: PluginInputField[];
  plugin: typeof crmPlugin;
  message: string;
}) {
  const { fields, onValueChange } = useFieldValues(initial);
  return (
    <AgentReply
      size="compact"
      status="waiting_approval"
      duration="18s"
      workLog={<WorkLog items={runningItems} />}
      approval={
        <PluginInputRequestCard
          plugin={plugin}
          message={message}
          fields={fields}
          onValueChange={onValueChange}
        />
      }
      onStop={() => {}}
    />
  );
}

/** In a split tab (710). */
export const CardInAgentReply: Story = {
  render: () => (
    // token-check-ignore-next-line: split tab width 710.
    <div className="w-[710px] max-w-full bg-background">
      <AgentReplyWithRequest
        initial={callFields}
        plugin={crmPlugin}
        message={`Log a call with ${hanbit.name}`}
      />
    </div>
  ),
};

/** In a Drawer tab (480), with pictures. */
export const CardInDrawer: Story = {
  render: () => (
    <div className="w-120 max-w-full bg-background">
      <AgentReplyWithRequest
        initial={layoutFields}
        plugin={slidesPlugin}
        message="Choose a layout for the new slide"
      />
    </div>
  ),
};
