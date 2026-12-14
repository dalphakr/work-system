import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, useSyncExternalStore } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { AgentReply } from "../thread/agent-reply";
import {
  claudeToolRequest,
  twoStepArchiveRequest,
  workSystemReplyRequest,
} from "./agent.fixtures";
import {
  ApprovalCard,
  type ApprovalChoice,
  type ApprovalRecord,
  type ApprovalRequest,
  workSystemApprovalChoices,
} from "./approval-card";
import type { PermissionScope } from "./permission-grants";
import type { RequestStatus } from "./request-frame";
import type { WorkLogItem } from "./work-log";

const meta = {
  title: "Patterns/Agent/Run requests",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const command: ApprovalRequest = {
  type: "command",
  command: "git ls-remote --heads origin main",
  workingDirectory: "/Projects/project-a",
  reason: "Check the remote branch before updating the setup guide.",
  networkTarget: "github.com",
  networkProtocol: "https",
};
const options: ApprovalChoice[] = [
  { id: "accept", intent: "allow", label: "Allow once", oneTime: true },
  {
    id: "acceptForSession",
    intent: "allow",
    label: "Allow for this session",
  },
  {
    id: "exec-rule:git-ls-remote",
    intent: "allow",
    label: "Allow commands starting with git ls-remote",
    description: "Save a rule for commands starting with git ls-remote.",
  },
  {
    id: "network-rule:github.com",
    intent: "allow",
    label: "Allow github.com",
    description: "Allow connections to github.com.",
  },
  { id: "decline", intent: "deny", label: "Deny" },
  { id: "cancel", intent: "stop", label: "Cancel run" },
];
const binary: ApprovalChoice[] = [
  { id: "allow", intent: "allow", label: "Allow" },
  { id: "deny", intent: "deny", label: "Deny" },
];
const toolChoices = binary.map((choice) => ({
  ...choice,
  oneTime: choice.id === "allow",
}));
const permissions = {
  type: "permissions",
  reason: "Run git ls-remote to check the README branch on GitHub.",
  permissions: [{ id: "network", kind: "network" }],
  offerStrictAutoReview: true,
} satisfies ApprovalRequest;

function Example({
  requests,
  initial = "pending",
}: {
  requests: readonly {
    id: string;
    request: ApprovalRequest;
    choices?: readonly ApprovalChoice[];
  }[];
  initial?: RequestStatus;
}) {
  const [records, setRecords] = useState<Record<string, ApprovalRecord>>({});
  const remains = requests.some((r) => !records[r.id]);
  const items: WorkLogItem[] = requests.map(({ id, request, choices }) => {
    const status = records[id] ? "answered" : initial;
    return {
      id,
      type: "request",
      status,
      card: (
        <ApprovalCard
          id={id}
          status={status}
          request={request}
          choices={choices}
          record={records[id]}
          source="Codex"
          deviceName={initial === "other-device" ? "Mac mini" : undefined}
          respondedAt={records[id] ? "4:27 AM" : undefined}
          onDecide={(decision) => {
            const selected = (choices ?? binary).find(
              (c) => c.id === decision.choiceId,
            );
            if (selected)
              setRecords((prev) => ({
                ...prev,
                [id]: {
                  ...decision,
                  label: selected.label,
                  description: selected.description,
                },
              }));
          }}
        />
      ),
    };
  });
  return (
    <AgentReply
      status={
        initial === "expired"
          ? "interrupted"
          : remains
            ? "waiting_approval"
            : "running"
      }
      duration="18s"
      deviceName={initial === "other-device" ? "Mac mini" : undefined}
      items={items}
      size="compact"
      defaultOpen
    />
  );
}

const commandExample = {
  id: "remote-head",
  request: command,
  choices: options,
};
const permissionExample = {
  id: "network-grant",
  request: permissions,
  choices: binary,
};
export const CommandChoices: Story = {
  render: () => <Example requests={[commandExample]} />,
};
/** The command also asks for the permissions it includes (04 5-3, additionalPermissions). */
export const CommandWithPermissions: Story = {
  render: () => (
    <Example
      requests={[
        {
          ...commandExample,
          request: {
            ...command,
            permissions: [
              { id: "network", kind: "network" },
              {
                id: "write-docs",
                kind: "write",
                path: "/Projects/project-a/docs",
                constraints: ["Except /Projects/project-a/docs/private"],
              },
            ],
          },
        },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("github.com · https")).toBeVisible();
    await expect(canvas.getByText("All network access")).toBeVisible();
    await expect(
      canvas.getByText("Write /Projects/project-a/docs"),
    ).toBeVisible();
    await expect(canvas.queryByRole("checkbox")).toBeNull();
  },
};
export const Permissions: Story = {
  render: () => <Example requests={[permissionExample]} />,
};
export const ConcurrentRequests: Story = {
  render: () => <Example requests={[commandExample, permissionExample]} />,
};
export const OnAnotherDevice: Story = {
  render: () => (
    <Example requests={[permissionExample]} initial="other-device" />
  ),
};
export const Expired: Story = {
  render: () => <Example requests={[commandExample]} initial="expired" />,
};

export const DeniedWithInstructions: Story = {
  ...CommandChoices,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(
      canvas.getByRole("textbox"),
      "Use the local branch instead.",
    );
    canvas.getByRole("button", { name: "Deny and send" }).focus();
    await userEvent.keyboard("5{Enter}");
    await userEvent.click(canvas.getByText("Denied", { exact: true }));
    await expect(
      canvas.getByText("Use the local branch instead."),
    ).toBeVisible();
  },
};

function scopedPermissions(
  scopes: readonly PermissionScope[],
  defaultScope?: PermissionScope,
) {
  const request = {
    ...permissions,
    scopes,
    defaultScope,
  } satisfies ApprovalRequest;
  return <Example requests={[{ ...permissionExample, request }]} />;
}

const durationLabel = { turn: "This run", session: "This session" };
type Canvas = ReturnType<typeof within>;

async function expectSelectedScope(canvas: Canvas, scope: PermissionScope) {
  const label = durationLabel[scope];
  await expect(canvas.getByText(permissions.reason)).toBeVisible();
  await expect(canvas.getByRole("radio", { name: label })).toBeChecked();
  await expect(
    canvas.getByText(
      `This allows all network access for ${label.toLowerCase()}.`,
    ),
  ).toBeVisible();
  await expect(canvas.getByRole("button", { name: "Allow" })).toBeEnabled();
}

async function approveScope(canvas: Canvas, scope: PermissionScope) {
  await userEvent.click(canvas.getByRole("button", { name: "Allow" }));
  await userEvent.click(canvas.getByText("Allowed", { exact: true }));
  await expect(
    canvas.getByText(`All network access · ${durationLabel[scope]}`),
  ).toBeVisible();
}

export const ThreadPermissionRecord: Story = {
  ...Permissions,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expectSelectedScope(canvas, "turn");
    await userEvent.click(canvas.getByRole("radio", { name: "This session" }));
    await expectSelectedScope(canvas, "session");
    await approveScope(canvas, "session");
  },
};

function permissionScopeStory(
  scopes: readonly PermissionScope[],
  defaultScope: PermissionScope,
  expected: PermissionScope,
): Story {
  return {
    render: () => scopedPermissions(scopes, defaultScope),
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const duration = within(
        canvas.getByRole("radiogroup", { name: "Duration" }),
      );
      await expect(duration.getAllByRole("radio")).toHaveLength(scopes.length);
      for (const scope of scopes) {
        await expect(
          duration.getByRole("radio", { name: durationLabel[scope] }),
        ).toBeVisible();
      }
      await expectSelectedScope(canvas, expected);
    },
  };
}

export const PermissionsRunOnly = permissionScopeStory(
  ["turn"],
  "session",
  "turn",
);
export const PermissionsSessionOnly = permissionScopeStory(
  ["session"],
  "turn",
  "session",
);
export const PermissionsSessionDefault = permissionScopeStory(
  ["turn", "session"],
  "session",
  "session",
);

export const PermissionsNoScopes: Story = {
  render: () => scopedPermissions([], "session"),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(permissions.reason)).toBeVisible();
    await expect(canvas.queryAllByRole("radio")).toHaveLength(0);
    await expect(
      canvas.queryByRole("radiogroup", { name: "Duration" }),
    ).not.toBeInTheDocument();
    await expect(
      canvas.queryByText(/^This allows all network access/),
    ).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Allow" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Deny" })).toBeEnabled();
  },
};

export const PermissionsNoScopesDenied: Story = {
  ...PermissionsNoScopes,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Deny" }));
    await userEvent.click(canvas.getByText("Denied", { exact: true }));
    await expect(canvas.getByText("Deny", { exact: true })).toBeVisible();
    await expect(
      canvas.queryByText(/· This (run|session)$/),
    ).not.toBeInTheDocument();
  },
};

function ChangingPermissions({ withdrawal }: { withdrawal?: AbortSignal }) {
  const runOnly = useSyncExternalStore(
    (notify) => {
      withdrawal?.addEventListener("abort", notify);
      return () => withdrawal?.removeEventListener("abort", notify);
    },
    () => withdrawal?.aborted ?? false,
  );
  return scopedPermissions(runOnly ? ["turn"] : ["session", "turn"]);
}

export const PermissionsScopeWithdrawn: Story = {
  render: () => <ChangingPermissions />,
  play: async ({ mount }) => {
    const withdrawal = new AbortController();
    const canvas = await mount(
      <ChangingPermissions withdrawal={withdrawal.signal} />,
    );
    await expect(canvas.getByRole("radio", { name: "This run" })).toBeChecked();
    const session = canvas.getByRole("radio", { name: "This session" });
    await userEvent.click(session);
    await expect(session).toBeChecked();
    withdrawal.abort();
    await waitFor(() =>
      expect(
        canvas.queryByRole("radio", { name: "This session" }),
      ).not.toBeInTheDocument(),
    );
    await expectSelectedScope(canvas, "turn");
    await approveScope(canvas, "turn");
  },
};

export const PluginWrite: Story = {
  render: () => (
    <Example
      requests={[
        {
          id: "plugin-write",
          choices: toolChoices,
          request: {
            type: "plugin-tool",
            server: "CRM",
            tool: "update_company",
            arguments: '{"company":"Hanbit","status":"Active"}',
            reason: "Update the shared company record.",
          },
        },
      ]}
    />
  ),
};

/** `Allow for this run` records the chosen scope, readable after the card collapses (04 rule 9-5). */
export const WorkSystemChange: Story = {
  render: () => (
    <Example
      requests={[
        {
          id: "reply",
          request: workSystemReplyRequest,
          choices: workSystemApprovalChoices,
        },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Work System · Posts")).toBeVisible();
    for (const label of ["Allow", "Allow for this run", "Always allow", "Deny"])
      await expect(canvas.getByRole("button", { name: label })).toBeEnabled();
    await userEvent.click(
      canvas.getByRole("button", { name: "Allow for this run" }),
    );
    await userEvent.click(canvas.getByText("Allowed", { exact: true }));
    await expect(canvas.getByText("This run")).toBeVisible();
  },
};

/** Denying a Work System change sends what the Agent should do instead. */
export const WorkSystemDeniedWithInstructions: Story = {
  render: () => (
    <Example
      requests={[
        {
          id: "archive",
          request: twoStepArchiveRequest,
          choices: workSystemApprovalChoices,
        },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/announcements go to/)).toBeVisible();
    await userEvent.type(
      canvas.getByRole("textbox"),
      "Keep #공지 and post a pointer to #전체 공지 instead.",
    );
    await userEvent.click(
      canvas.getByRole("button", { name: "Deny and send" }),
    );
    await userEvent.click(canvas.getByText("Denied", { exact: true }));
    await expect(
      canvas.getByText("Keep #공지 and post a pointer to #전체 공지 instead."),
    ).toBeVisible();
  },
};

/** A Claude Code built-in tool is headed `Tool approval · Claude Code`. */
export const ClaudeBuiltInTool: Story = {
  render: () => (
    <Example
      requests={[
        { id: "read", request: claudeToolRequest, choices: toolChoices },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Tool approval · Claude Code")).toBeVisible();
    await expect(canvas.queryByText(/Plugin tool/)).not.toBeInTheDocument();
  },
};
export const UnknownRequest: Story = {
  render: () => (
    <Example
      requests={[
        {
          id: "unrecognized",
          choices: binary,
          request: {
            type: "unknown",
            name: "workspace/mount",
            raw: '{"path":"docs","mode":"read"}',
          },
        },
      ]}
    />
  ),
};
