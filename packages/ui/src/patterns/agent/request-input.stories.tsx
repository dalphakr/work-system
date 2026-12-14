import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import { useState } from "react";
import { expect, fn, within } from "storybook/test";
import type { RequestStatus } from "./request-frame";
import {
  type AgentQuestion,
  type AgentQuestionAnswers,
  type McpInputField,
  type McpInputResponse,
  McpRequestCard,
  type McpRequestCardProps,
  QuestionRequestCard,
  type QuestionRequestCardProps,
} from "./request-input";

const meta = {
  title: "Patterns/Agent/Input requests",
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-3xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const questions: AgentQuestion[] = [
  {
    id: "layout",
    header: "Dashboard layout",
    question: "Which view should open first on mobile?",
    description: "This sets the starting view for PRA-001.",
    options: [
      {
        label: "Overview",
        description: "Show the project summary and recent activity.",
      },
      {
        label: "My issues",
        description: "Start with work assigned to the current member.",
      },
    ],
    isOther: true,
  },
  {
    id: "sections",
    header: "Dashboard sections",
    question: "Which sections should stay on mobile?",
    options: [
      { label: "Issues", description: "Open work in Project A." },
      { label: "Pull requests", description: "Changes waiting for review." },
    ],
    multiSelect: true,
    isOther: true,
  },
  {
    id: "handoff",
    header: "Handoff",
    question: "What should the handoff mention?",
    required: false,
  },
  {
    id: "preview",
    header: "Preview access",
    question: "What is the access code for the design preview?",
    isSecret: true,
  },
];

function QuestionsDemo({
  onSubmit,
  ...props
}: Partial<QuestionRequestCardProps>) {
  const [answers, setAnswers] = useState<AgentQuestionAnswers>();
  return (
    <QuestionRequestCard
      id="dashboard-questions"
      source="Codex"
      questions={questions}
      {...props}
      status={answers ? "answered" : props.status}
      answers={answers ?? props.answers}
      respondedAt={answers ? "10:24 AM" : undefined}
      onSubmit={(payload, journal) => {
        setAnswers(journal);
        onSubmit?.(payload, journal);
      }}
    />
  );
}

export const Questions: Story = { render: () => <QuestionsDemo /> };

// The story observes only a boolean. Raw private answers stay out of Storybook's action log.
const receivedOnce = fn<(complete: boolean) => void>();
export const QuestionPaginationAndJournal: Story = {
  render: () => (
    <div className="w-120 max-w-full">
      <QuestionsDemo
        onSubmit={(payload, journal) => {
          receivedOnce(
            payload.preview?.answers[0] === "preview-example" &&
              journal.preview?.answers[0] === "Hidden answer" &&
              payload.layout?.answers[0] === "Overview" &&
              payload.sections?.answers.join("|") === "Issues|Milestones" &&
              payload.handoff?.answers[0] === "Check the narrow layout.",
          );
        }}
      />
    </div>
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    receivedOnce.mockClear();
    const button = (name: string) => canvas.getByRole("button", { name });
    await userEvent.click(button("Next"));
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Select an option.",
    );
    await userEvent.click(canvas.getByRole("radio", { name: "Other" }));
    await userEvent.type(canvas.getByLabelText("Your answer"), "Activity");
    await userEvent.click(button("Next"));
    await expect(
      canvas.getByRole("heading", { name: questions[1]?.question }),
    ).toHaveFocus();
    await userEvent.click(button("Back"));
    await expect(canvas.getByLabelText("Your answer")).toHaveValue("Activity");
    await userEvent.click(canvas.getByRole("radio", { name: "Overview" }));
    await userEvent.click(button("Next"));
    await userEvent.click(canvas.getByRole("checkbox", { name: "Issues" }));
    await userEvent.keyboard("{ArrowDown}");
    await expect(
      canvas.getByRole("checkbox", { name: "Pull requests" }),
    ).toHaveFocus();
    await userEvent.click(canvas.getByRole("checkbox", { name: "Other" }));
    await userEvent.type(canvas.getByLabelText("Your answer"), "Milestones");
    await userEvent.click(button("Next"));
    await userEvent.type(
      canvas.getByLabelText("Your answer"),
      "Check the narrow layout.",
    );
    await userEvent.click(button("Next"));
    const secret = canvas.getByLabelText("Secret answer");
    await expect(secret).toHaveAttribute("type", "password");
    await userEvent.type(secret, "preview-example{Enter}");
    await expect(receivedOnce).toHaveBeenCalledTimes(1);
    await expect(receivedOnce).toHaveBeenCalledWith(true);
    await expect(
      canvas.queryByLabelText("Secret answer"),
    ).not.toBeInTheDocument();
    await userEvent.click(canvas.getByText("Answered", { exact: true }));
    await expect(canvas.getByText("Hidden answer")).toBeVisible();
    await expect(canvas.getByText("Check the narrow layout.")).toBeVisible();
    await expect(canvasElement.innerHTML.includes("preview-example")).toBe(
      false,
    );
  },
};

const fields: McpInputField[] = [
  { key: "summary", label: "Summary", kind: "text", required: true },
  {
    key: "revision",
    label: "Revision",
    kind: "number",
    integer: true,
    minimum: 0,
    required: true,
  },
  {
    key: "notify",
    label: "Notify the project owner",
    kind: "boolean",
    required: true,
  },
  {
    key: "project",
    label: "Project",
    kind: "choice",
    required: true,
    options: [
      { value: "project-a", label: "Project A" },
      { value: "project-b", label: "Project B" },
    ],
  },
  { key: "notes", label: "Notes", kind: "text" },
];

function McpDemo(props: McpRequestCardProps) {
  const [action, setAction] = useState<"accept" | "decline" | "cancel">();
  return (
    <McpRequestCard
      {...props}
      status={action ? "answered" : props.status}
      answeredAction={action}
      respondedAt={action ? "10:24 AM" : undefined}
      onRespond={(response) => {
        setAction(response.action);
        props.onRespond?.(response);
      }}
    />
  );
}

const form = {
  mode: "form",
  id: "dashboard-revision",
  serverName: "Project Files",
  message: "Record a dashboard revision",
  fields,
} satisfies McpRequestCardProps;

export const McpForm: Story = { render: () => <McpDemo {...form} /> };

const receivedForm = fn<(response: McpInputResponse) => void>();
export const McpValidationAndTypes: Story = {
  render: () => <McpDemo {...form} onRespond={receivedForm} />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    receivedForm.mockClear();
    const submit = canvas.getByRole("button", { name: "Continue" });
    await userEvent.click(submit);
    await expect(canvas.getAllByText("This field is required.")).toHaveLength(
      4,
    );
    await expect(
      canvas.getByRole("textbox", { name: "Summary" }),
    ).toHaveFocus();
    await userEvent.type(
      canvas.getByRole("textbox", { name: "Summary" }),
      "Dashboard handoff",
    );
    const revision = canvas.getByRole("textbox", { name: "Revision" });
    await userEvent.type(revision, "0x10");
    await userEvent.click(submit);
    await expect(canvas.getByText("Enter a valid number.")).toBeVisible();
    await expect(receivedForm).not.toHaveBeenCalled();
    await userEvent.clear(revision);
    await userEvent.type(revision, "0");
    await userEvent.click(canvas.getByRole("radio", { name: "No" }));
    await userEvent.click(canvas.getByRole("combobox", { name: "Project" }));
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole("option", {
        name: "Project A",
      }),
    );
    await userEvent.click(submit);
    await expect(receivedForm).toHaveBeenCalledTimes(1);
    await expect(receivedForm).toHaveBeenCalledWith({
      action: "accept",
      content: {
        summary: "Dashboard handoff",
        revision: 0,
        notify: false,
        project: "project-a",
      },
      _meta: null,
    });
    await expect(canvas.queryByRole("textbox")).not.toBeInTheDocument();
  },
};

const illustrations: McpInputField[] = [
  {
    key: "asset",
    kind: "choice",
    label: "Cover image",
    required: true,
    options: [
      {
        value: "sketch",
        label: "Dashboard sketch",
        description: "The mobile dashboard wireframe.",
        imageSrc: new URL("../composer/sample-sketch.svg", import.meta.url)
          .href,
      },
      {
        value: "avatar",
        label: "Project avatar",
        description: "The profile image from the thread.",
        imageSrc: new URL("../composer/sample-avatar.svg", import.meta.url)
          .href,
      },
    ],
  },
  {
    key: "views",
    kind: "choice",
    label: "Preview sizes",
    multiSelect: true,
    required: true,
    minItems: 1,
    options: [
      { value: "split", label: "Split" },
      { value: "drawer", label: "Drawer" },
    ],
  },
];
export const McpExtendedForm: Story = {
  render: () => (
    <div className="w-120 max-w-full">
      <McpDemo
        id="cover-image"
        mode="openai/form"
        serverName="Slides"
        message="Choose a cover for the design review"
        fields={illustrations}
      />
    </div>
  ),
};

const openUrl = fn<(url: string) => void>();
const receivedUrl = fn<(response: McpInputResponse) => void>();
const link = {
  id: "slides-link",
  mode: "url",
  serverName: "Slides",
  message: "Connect the presentation workspace",
  url: "https://slides.example.com/connect",
  onOpenUrl: openUrl,
} satisfies McpRequestCardProps;

export const McpUrlConfirmation: Story = {
  render: function Render() {
    const [opened, setOpened] = useState(false);
    return (
      <McpDemo
        {...link}
        onOpenUrl={(url) => {
          openUrl(url);
          setOpened(true);
        }}
        urlCompletion={opened ? "waiting" : undefined}
        onRespond={receivedUrl}
      />
    );
  },
  play: async ({ canvas, userEvent }) => {
    openUrl.mockClear();
    receivedUrl.mockClear();
    await userEvent.click(canvas.getByRole("button", { name: "Open link" }));
    await expect(openUrl).toHaveBeenCalledTimes(1);
    await expect(openUrl).toHaveBeenCalledWith(link.url);
    await expect(receivedUrl).not.toHaveBeenCalled();
    await expect(
      canvas.getByText("Waiting for completion from Slides."),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Continue" }));
    await expect(receivedUrl).toHaveBeenCalledTimes(1);
    await expect(receivedUrl).toHaveBeenCalledWith({
      action: "accept",
      content: null,
      _meta: null,
    });
    await userEvent.click(canvas.getByText("Answered", { exact: true }));
    await expect(
      canvas.getByText("Waiting for completion from Slides."),
    ).toBeVisible();
  },
};

export const McpServerCompleted: Story = {
  render: () => (
    <McpRequestCard
      {...link}
      status="answered"
      answeredAction="accept"
      respondedAt="10:24 AM"
      urlCompletion="completed"
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Answered", { exact: true }));
    await expect(
      canvas.getByText("Slides confirmed completion."),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Open link" }),
    ).not.toBeInTheDocument();
  },
};

const dispositions = fn<(response: McpInputResponse) => void>();
export const McpCancelAndClose: Story = {
  render: () => (
    <div className="grid gap-4">
      <McpDemo {...link} onRespond={dispositions} />
      <McpDemo {...form} onRespond={dispositions} />
      <McpDemo
        {...form}
        id="keyboard-close"
        message="Choose a revision"
        onRespond={dispositions}
      />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    dispositions.mockClear();
    const [linkCard, formCard, keyboardCard] = canvas.getAllByRole("region");
    if (!linkCard || !formCard || !keyboardCard)
      throw new Error("Expected three separate requests.");
    await userEvent.click(
      within(linkCard).getByRole("button", { name: "Cancel" }),
    );
    await userEvent.click(
      within(formCard).getByRole("button", { name: "Close request" }),
    );
    await userEvent.click(
      within(keyboardCard).getByRole("textbox", { name: "Summary" }),
    );
    await userEvent.keyboard("{Escape}");
    await expect(
      dispositions.mock.calls.map(([response]) => response.action),
    ).toEqual(["decline", "cancel", "cancel"]);
    await expect(
      within(linkCard).getByText("Denied", { exact: true }),
    ).toBeVisible();
    await expect(
      within(formCard).getByText("Canceled", { exact: true }),
    ).toBeVisible();
  },
};

export const OtherDeviceAndWithdrawal: Story = {
  render: function Render() {
    const [status, setStatus] = useState<RequestStatus>("pending");
    return (
      <div className="grid gap-4">
        <QuestionRequestCard
          id="preview-access"
          source="Codex"
          questions={questions.slice(-1)}
          status={status}
          deviceName="Mac mini"
          onSubmit={() => {}}
        />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setStatus("other-device")}>
            Move to Mac mini
          </Button>
          <Button variant="outline" onClick={() => setStatus("canceled")}>
            Withdraw request
          </Button>
        </div>
      </div>
    );
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.type(
      canvas.getByLabelText("Secret answer"),
      "unsent-example",
    );
    await userEvent.click(
      canvas.getByRole("button", { name: "Move to Mac mini" }),
    );
    await expect(canvas.getByText("Respond on Mac mini.")).toBeVisible();
    await expect(canvasElement.innerHTML.includes("unsent-example")).toBe(
      false,
    );
    await expect(
      canvas.queryByRole("button", { name: "Submit answers" }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      canvas.getByRole("button", { name: "Withdraw request" }),
    );
    await expect(canvas.getByText("Request canceled")).toBeVisible();
  },
};
