import type { Meta, StoryObj } from "@storybook/react-vite";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import { openAIKeyValues } from "@work-system/ui/patterns/ai-model/add-model.fixtures";
import {
  AddModelDialogContent,
  type AddModelValues,
} from "@work-system/ui/patterns/ai-model/add-model-form";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import * as React from "react";
import {
  expect,
  fireEvent,
  fn,
  userEvent,
  waitFor,
  within,
} from "storybook/test";
import { AgentsAppTabHeader } from "./agents-app-menu";
import { AgentsAppWindow } from "./ai-models.fixtures";
import {
  type FallbackModel,
  FallbackOrderDialogContent,
} from "./fallback-order-dialog";
import { ModelScopeDialog } from "./model-scope-dialog";
import {
  defaultWorkspaceOpenAI,
  personalAnthropic,
  personalChatGPT,
  personalOpenAI,
  personalUsageRecords,
  registeredWorkspaceOpenAI,
  workspaceChatGPT,
  workspaceOllama,
  workspaceUsage,
  workspaceUsageRecords,
} from "./models.fixtures";
import {
  type AIModelEntry,
  type AIModelServerSignIn,
  ModelsScreen,
  type ModelsScreenContent,
  type ModelsScreenProps,
} from "./models-screen";
import { UsageDialogContent, type UsagePeriod } from "./usage-dialog";

// The Models screen of the AI Models & Agents app (v0.1 04, 화면). There is no Figma
// reference screen; cards are Item (Outline).

const ready = {
  state: "ready",
  personal: [personalChatGPT, personalOpenAI, personalAnthropic],
  workspace: [workspaceChatGPT, workspaceOllama],
} satisfies ModelsScreenContent;

// Jinsu registered the OpenAI key. Anna registered both of the other shared connections.
const sharedModels = {
  state: "ready",
  personal: [personalAnthropic],
  workspace: [
    workspaceOllama,
    registeredWorkspaceOpenAI,
    { ...workspaceChatGPT, addedBy: "Anna", permissions: undefined },
  ],
} satisfies ModelsScreenContent;

function ModelsTab({ size = "standard", ...props }: ModelsScreenProps) {
  return (
    <ModelsScreen
      {...props}
      size={size}
      header={
        <AgentsAppTabHeader
          layout={size === "floating" ? "narrow" : "wide"}
          screen="models"
          onAdd={() => {}}
        />
      }
    />
  );
}

function ModelsWindow(props: ModelsScreenProps) {
  return (
    <AgentsAppWindow screen="models">
      <ModelsTab {...props} />
    </AgentsAppWindow>
  );
}

const meta = {
  title: "Screens/AI Models & Agents/Models",
  component: ModelsScreen,
  parameters: { layout: "fullscreen" },
  args: {
    content: ready,
    canManageWorkspace: true,
    defaultOpenIds: [personalChatGPT.id],
    onAddModel: fn(),
    onOpenFallbackOrder: fn(),
  },
  render: (args) => <ModelsWindow {...args} />,
} satisfies Meta<typeof ModelsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

async function openMenu(target: HTMLElement) {
  target.scrollIntoView({ block: "nearest" });
  const { left, top, width, height } = target.getBoundingClientRect();
  fireEvent.contextMenu(target, {
    clientX: left + width / 2,
    clientY: top + height / 2,
  });
  const menu = await within(target.ownerDocument.body).findByRole("menu");
  await waitFor(() => expect(menu).toBeVisible());
  return within(menu);
}

async function closeMenu(canvasElement: HTMLElement) {
  const page = within(canvasElement.ownerDocument.body);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(page.queryByRole("menu")).not.toBeInTheDocument());
}

/**
 * An Owner's view. The personal ChatGPT card is expanded, the OpenAI key is past 80% of its
 * limit, the Anthropic key was added on another device, and the workspace ChatGPT is signed out.
 */
export const Models: Story = {
  name: "Owner view",
  play: async ({ canvas, canvasElement }) => {
    await expect(
      canvas.getByRole("button", { name: "Sign in again" }),
    ).toBeEnabled();
    for (const plan of [/ChatGPT Pro/, /ChatGPT Business/]) {
      const menu = await openMenu(canvas.getByText(plan));
      await expect(
        menu.getByRole("menuitem", { name: "View usage" }),
      ).toBeVisible();
      await expect(
        menu.queryByRole("menuitem", {
          name: /Make personal|Use as a workspace model/,
        }),
      ).not.toBeInTheDocument();
      await closeMenu(canvasElement);
    }
  },
};

/** An Admin can edit and remove Anna's Ollama connection and choose a default. */
export const AdminView: Story = {
  args: { content: sharedModels, defaultOpenIds: [workspaceOllama.id] },
  play: async ({ canvas, canvasElement }) => {
    await expect(
      canvas.getByRole("button", { name: "Sign in again" }),
    ).toBeEnabled();
    const alias = canvas.getByRole("button", { name: "Alias, Qwen3 Coder" });
    await expect(
      canvas.getByRole("switch", { name: "Use Qwen3 Coder" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    const rowMenu = await openMenu(alias);
    await expect(
      rowMenu.getByRole("menuitem", { name: "Set as workspace default" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    await closeMenu(canvasElement);
    const menu = await openMenu(
      canvas.getByRole("button", { name: "Models of Ollama" }),
    );
    for (const name of ["Edit", "Refresh models", "Remove"]) {
      await expect(menu.getByRole("menuitem", { name })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
    await expect(
      menu.queryByRole("menuitem", { name: "Make personal" }),
    ).not.toBeInTheDocument();
  },
};

/** A Member can inspect Anna's shared model and its usage. */
export const MemberView: Story = {
  args: { ...AdminView.args, canManageWorkspace: false },
  play: async ({ canvas }) => {
    await expect(
      canvas.queryByRole("button", { name: "Sign in again" }),
    ).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole("button", { name: "Alias, Qwen3 Coder" }),
    ).not.toBeInTheDocument();
    await expect(
      canvas.getByRole("switch", { name: "Use Qwen3 Coder" }),
    ).toHaveAttribute("aria-disabled", "true");
    const menu = await openMenu(canvas.getByText("Qwen3 Coder"));
    await expect(menu.getAllByRole("menuitem")).toHaveLength(1);
    await expect(
      menu.getByRole("menuitem", { name: "View usage" }),
    ).toBeVisible();
  },
};

/** The same Member can manage the workspace API key they registered. */
export const MemberRegisteredModel: Story = {
  args: { ...MemberView.args, defaultOpenIds: [registeredWorkspaceOpenAI.id] },
  play: async ({ canvas }) => {
    const alias = canvas.getByRole("button", { name: "Alias, GPT-5.5" });
    await expect(
      canvas.getByRole("switch", { name: "Use GPT-5.5" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    const menu = await openMenu(alias);
    for (const name of [
      "Edit",
      "Refresh models",
      "View usage",
      "Make personal",
      "Remove",
    ]) {
      await expect(menu.getByRole("menuitem", { name })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
    await expect(
      menu.queryByRole("menuitem", { name: "Set as workspace default" }),
    ).not.toBeInTheDocument();
  },
};

export const WorkspaceDefault: Story = {
  args: {
    content: {
      ...sharedModels,
      workspace: [defaultWorkspaceOpenAI, workspaceOllama],
    },
    defaultOpenIds: [defaultWorkspaceOpenAI.id],
    onModelEnabledChange: fn(),
  },
  play: async ({ args, canvas }) => {
    const useDefault = canvas.getByRole("switch", { name: "Use GPT-5.5" });
    await expect(useDefault).toBeChecked();
    await expect(useDefault).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(useDefault);
    await expect(args.onModelEnabledChange).not.toHaveBeenCalledWith(
      defaultWorkspaceOpenAI.id,
      "gpt-5.5",
      false,
    );
    await userEvent.click(canvas.getByRole("switch", { name: "Use GPT-5.4" }));
    await expect(args.onModelEnabledChange).toHaveBeenCalledWith(
      defaultWorkspaceOpenAI.id,
      "gpt-5.4",
      false,
    );
    const menu = await openMenu(
      canvas.getByRole("button", { name: "Models of OpenAI" }),
    );
    for (const name of ["Make personal", "Remove"]) {
      await expect(menu.getByRole("menuitem", { name })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
  },
};

export const NoPersonalModels: Story = {
  args: { content: { ...ready, personal: [] } },
};

/** Without onAddModel, for example while the viewer is loading, the empty section has no button. */
export const NoPersonalModelsWithoutAdd: Story = {
  args: { ...NoPersonalModels.args, onAddModel: undefined },
};

/** Refresh no longer returns the workspace default. Its registration is still protected (12-16). */
export const UnavailableWorkspaceDefault: Story = {
  args: {
    content: {
      ...sharedModels,
      workspace: [
        {
          ...registeredWorkspaceOpenAI,
          models: registeredWorkspaceOpenAI.models.filter(
            (model) => model.id !== "gpt-5.5",
          ),
          status: {
            state: "needs_attention",
            reason: "default_model_unavailable",
            message:
              "The workspace default model is no longer available. Choose another default.",
          },
        },
        workspaceOllama,
      ],
    },
    defaultOpenIds: [registeredWorkspaceOpenAI.id],
  },
  play: async ({ canvas }) => {
    const menu = await openMenu(
      canvas.getByRole("button", { name: "Models of OpenAI" }),
    );
    for (const name of ["Make personal", "Remove"]) {
      await expect(menu.getByRole("menuitem", { name })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
  },
};

/** The only workspace model: its menu turns off `Make personal` and `Remove` (rule 12-6). */
export const LastWorkspaceModel: Story = {
  args: {
    content: {
      ...sharedModels,
      workspace: [{ ...defaultWorkspaceOpenAI, lastWorkspaceModel: true }],
    },
    defaultOpenIds: [defaultWorkspaceOpenAI.id],
  },
  play: async ({ canvas }) => {
    const menu = await openMenu(
      canvas.getByRole("button", { name: "Models of OpenAI" }),
    );
    await expect(
      menu.getByText("A workspace needs at least one workspace model."),
    ).toBeVisible();
    for (const name of ["Make personal", "Remove"]) {
      await expect(menu.getByRole("menuitem", { name })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
  },
};

export const Loading: Story = {
  args: { content: { state: "loading" } },
};

export const ModelsError: Story = {
  render: function Render(args) {
    const [failed, setFailed] = React.useState(true);
    return (
      <ModelsWindow
        {...args}
        content={
          failed
            ? { state: "error", onRetry: () => setFailed(false) }
            : args.content
        }
      />
    );
  },
};

// The default is the workspace ChatGPT GPT-5.5. Qwen3 Coder, then the OpenAI GPT-5.4, come next.
const fallbackModels = {
  state: "ready",
  personal: [personalAnthropic],
  workspace: [
    workspaceChatGPT,
    {
      ...workspaceOllama,
      models: workspaceOllama.models.map((model) => ({
        ...model,
        fallbackPosition: 1,
      })),
    },
    {
      ...registeredWorkspaceOpenAI,
      models: registeredWorkspaceOpenAI.models.map((model) =>
        model.id === "gpt-5.4" ? { ...model, fallbackPosition: 2 } : model,
      ),
    },
  ],
} satisfies ModelsScreenContent;

/**
 * Models in the fallback order carry `Fallback {n}` (rule 12-23). Owners and Admins see
 * `Fallback order` beside the Workspace title. MemberView has no button.
 */
export const FallbackBadges: Story = {
  args: {
    content: fallbackModels,
    defaultOpenIds: [
      workspaceChatGPT.id,
      workspaceOllama.id,
      registeredWorkspaceOpenAI.id,
    ],
  },
};

const fallbackOrder: ReadonlyArray<FallbackModel> = [
  {
    aiModelId: workspaceOllama.id,
    modelId: "qwen3-coder",
    alias: "Qwen3 Coder",
    provider: "Ollama",
  },
  {
    aiModelId: registeredWorkspaceOpenAI.id,
    modelId: "gpt-5.4",
    alias: "GPT-5.4",
    provider: "OpenAI",
  },
];

// Enabled workspace models outside the order. The default ChatGPT GPT-5.5 isn't one.
const fallbackCandidates: ReadonlyArray<FallbackModel> = [
  {
    aiModelId: workspaceChatGPT.id,
    modelId: "gpt-5.4-mini",
    alias: "Fast",
    provider: "ChatGPT",
  },
  {
    aiModelId: registeredWorkspaceOpenAI.id,
    modelId: "gpt-5.5",
    alias: "GPT-5.5",
    provider: "OpenAI",
  },
];

function ControlledFallbackOrder({
  initialOrder = fallbackOrder,
  saving,
  saveFailed,
}: {
  initialOrder?: ReadonlyArray<FallbackModel>;
  saving?: boolean;
  saveFailed?: boolean;
}) {
  const [order, setOrder] = React.useState(initialOrder);
  const inOrder = (model: FallbackModel) =>
    order.some(
      (item) =>
        item.aiModelId === model.aiModelId && item.modelId === model.modelId,
    );
  const candidates = [
    ...(initialOrder.length ? initialOrder : fallbackOrder),
    ...fallbackCandidates,
  ].filter((model) => !inOrder(model));
  return (
    <Dialog open>
      <FallbackOrderDialogContent
        order={order}
        candidates={candidates}
        onOrderChange={setOrder}
        saving={saving}
        saveFailed={saveFailed}
      />
    </Dialog>
  );
}

/** `Fallback order` opens the order: drag a handle or press its arrow keys, `x` removes, and `Add a model` appends. */
export const FallbackOrder: Story = {
  args: FallbackBadges.args,
  render: (args) => (
    <AgentsAppWindow screen="models">
      <ModelsTab {...args} />
      <ControlledFallbackOrder />
    </AgentsAppWindow>
  ),
};

export const FallbackOrderEmpty: Story = {
  render: () => <ControlledFallbackOrder initialOrder={[]} />,
};

export const FallbackOrderSaving: Story = {
  render: () => <ControlledFallbackOrder saving />,
};

export const FallbackOrderSaveFailed: Story = {
  render: () => <ControlledFallbackOrder saveFailed />,
};

const widths: ReadonlyArray<{ width: number; size: ThreadSize }> = [
  { width: 1424, size: "standard" },
  { width: 710, size: "compact" },
  { width: 480, size: "floating" },
];

/** The screen in a main tab (1424), a split tab (710), and a floating tab (480). */
export const Widths: Story = {
  render: (args) => (
    <div className="flex items-start gap-4 bg-muted p-4">
      {widths.map(({ width, size }) => (
        <div
          key={width}
          className="h-240 shrink-0 overflow-hidden bg-background"
          style={{ width }}
        >
          <ModelsTab {...args} size={size} />
        </div>
      ))}
    </div>
  ),
};

function ControlledAddModel() {
  const [values, setValues] = React.useState<AddModelValues>(openAIKeyValues);
  return (
    <Dialog open>
      <AddModelDialogContent
        values={values}
        onValuesChange={setValues}
        connection={{ state: "idle" }}
        onConnect={() => {}}
        onModelsChange={() => {}}
        onAdd={() => {}}
      />
    </Dialog>
  );
}

/** `Add model` opens the form of Patterns/AI model/Add model. */
export const AddModel: Story = {
  render: (args) => (
    <AgentsAppWindow screen="models">
      <ModelsTab {...args} />
      <ControlledAddModel />
    </AgentsAppWindow>
  ),
};

function ControlledUsage({
  empty = false,
  withMonthlyLimit = false,
  initialState = "ready",
}: {
  empty?: boolean;
  withMonthlyLimit?: boolean;
  initialState?: "loading" | "error" | "ready";
}) {
  const [state, setState] = React.useState(initialState);
  const [period, setPeriod] = React.useState<UsagePeriod>("this-month");
  const [limit, setLimit] = React.useState("2000000");
  const aiModel = withMonthlyLimit
    ? "OpenAI · Key ending in 4F2a"
    : "ChatGPT · jinsu@teamname.com";
  let content: React.ComponentProps<typeof UsageDialogContent>;
  if (state === "loading") {
    content = { state, aiModel };
  } else if (state === "error") {
    content = { state, aiModel, onRetry: () => setState("ready") };
  } else {
    content = {
      aiModel,
      period,
      onPeriodChange: setPeriod,
      limits: withMonthlyLimit
        ? personalOpenAI.limits
        : workspaceChatGPT.limits,
      monthlyLimit: withMonthlyLimit
        ? { value: limit, onValueChange: setLimit, onSave: () => {} }
        : undefined,
      byPurpose: empty ? [] : workspaceUsage,
      records: empty ? [] : workspaceUsageRecords,
    };
  }
  return (
    <Dialog open>
      <UsageDialogContent {...content} />
    </Dialog>
  );
}

/** Usage of the workspace ChatGPT by use, and its latest calls. */
export const Usage: Story = {
  render: (args) => (
    <AgentsAppWindow screen="models">
      <ModelsTab {...args} />
      <ControlledUsage />
    </AgentsAppWindow>
  ),
  play: async ({ canvasElement }) => {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog", {
        name: "Usage",
      }),
    );
    for (const label of [
      "Issue title",
      "PR description",
      "Channel context",
      "Thread context",
    ]) {
      await expect(dialog.getAllByText(label)).toHaveLength(2);
    }
  },
};

export const UsagePersonalRecords: Story = {
  render: () => (
    <Dialog open>
      <UsageDialogContent
        aiModel="ChatGPT · jinsu@teamname.com"
        period="this-month"
        limits={personalChatGPT.limits}
        byPurpose={[
          { purpose: "agent_run", calls: personalUsageRecords.length },
        ]}
        records={personalUsageRecords}
      />
    </Dialog>
  ),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const records = within(
      await page.findByRole("table", { name: "Recent records" }),
    );
    const linked = within(records.getByRole("row", { name: /gpt-5\.5/ }));
    const unlinked = within(records.getByRole("row", { name: /gpt-5\.4/ }));
    const older = within(records.getByRole("row", { name: /Nov 18/ }));
    // The dialog fades in from opacity 0, so wait until it has shown.
    await waitFor(() =>
      expect(
        records.getByRole("columnheader", { name: "Model" }),
      ).toBeVisible(),
    );
    await expect(linked.getByRole("button", { name: "PRA-004" })).toBeVisible();
    await expect(unlinked.queryByRole("button")).not.toBeInTheDocument();
    await expect(older.getByRole("cell", { name: "" })).toBeVisible();
    await expect(older.getByRole("button", { name: "PRA-001" })).toBeVisible();
  },
};

/** The owner of an API key model edits its monthly limit. */
export const UsageWithMonthlyLimit: Story = {
  render: () => <ControlledUsage withMonthlyLimit />,
};

export const UsageEmpty: Story = {
  render: () => <ControlledUsage empty />,
};

export const UsageLoading: Story = {
  render: () => <ControlledUsage initialState="loading" />,
};

export const UsageError: Story = {
  render: () => <ControlledUsage initialState="error" />,
};

// The server's Codex sign-in of a workspace subscription, at the top of the expanded card.
const serverSignInStates: ReadonlyArray<AIModelEntry> = (
  [
    ["checking", { state: "checking" }],
    ["check-failed", { state: "check_failed" }],
    ["unavailable", { state: "unavailable" }],
    ["pending", { state: "pending" }],
  ] satisfies ReadonlyArray<[string, AIModelServerSignIn]>
).map(([id, serverSignIn]) => ({
  ...workspaceChatGPT,
  id: `workspace-chatgpt-${id}`,
  status: { state: "ok" },
  serverSignIn,
}));

const signingOutWorkspaceChatGPT: AIModelEntry = {
  ...workspaceChatGPT,
  id: "workspace-chatgpt-signing-out",
  status: { state: "ok" },
  serverSignIn: {
    state: "signed_in",
    email: "ops-shared-account-with-a-long-name@teamname.com",
    signingOut: true,
  },
};

const signOutFailedWorkspaceChatGPT: AIModelEntry = {
  ...workspaceChatGPT,
  id: "workspace-chatgpt-sign-out-failed",
  status: { state: "ok" },
  serverSignIn: {
    state: "signed_in",
    email: "ops-shared-account-with-a-long-name@teamname.com",
    signOutError: "Couldn't sign out of server Codex. Can't reach the server.",
  },
};

const signedInWorkspaceChatGPT: AIModelEntry = {
  ...workspaceChatGPT,
  status: { state: "ok" },
  serverSignIn: { state: "signed_in", email: "jinsu@teamname.com" },
};

const signedOutWorkspaceChatGPT: AIModelEntry = {
  ...workspaceChatGPT,
  serverSignIn: { state: "signed_out" },
};

/**
 * Signed in on the server. `Sign out of server Codex` asks first, and Sign out calls
 * onSignOutServer.
 */
export const ServerSignIn: Story = {
  args: {
    content: {
      state: "ready",
      personal: [personalChatGPT],
      workspace: [signedInWorkspaceChatGPT, signedOutWorkspaceChatGPT],
    },
    defaultOpenIds: [workspaceChatGPT.id],
    onSignOutServer: fn(),
  },
  play: async ({ args, canvas, canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(
      canvas.getByRole("button", { name: "Sign out of server Codex" }),
    );
    const dialog = await page.findByRole("alertdialog");
    await waitFor(() => expect(dialog).toBeVisible());
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign out" }),
    );
    await expect(args.onSignOutServer).toHaveBeenCalledWith(
      workspaceChatGPT.id,
    );
  },
};

/** The confirmation of `Sign out of server Codex`. */
export const ServerSignOutConfirm: Story = {
  args: ServerSignIn.args,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Sign out of server Codex" }),
    );
    const dialog = await within(canvasElement.ownerDocument.body).findByRole(
      "alertdialog",
    );
    await waitFor(() => expect(dialog).toBeVisible());
  },
};

/**
 * Checking, couldn't check, Codex unavailable, an unfinished sign-in, and a sign-out that
 * failed. A signed-out card keeps Sign in again in its header only.
 */
export const ServerSignInStates: Story = {
  args: {
    content: {
      state: "ready",
      personal: [personalChatGPT],
      workspace: [
        ...serverSignInStates,
        signOutFailedWorkspaceChatGPT,
        signedOutWorkspaceChatGPT,
      ],
    },
    defaultOpenIds: [
      ...serverSignInStates.map((model) => model.id),
      signOutFailedWorkspaceChatGPT.id,
      workspaceChatGPT.id,
    ],
  },
};

/** Members see the server sign-in of Anna's subscription without its actions. */
export const ServerSignInMemberView: Story = {
  args: {
    ...ServerSignInStates.args,
    canManageWorkspace: false,
    content: {
      state: "ready",
      personal: [personalChatGPT],
      workspace: [
        ...serverSignInStates,
        { ...signedInWorkspaceChatGPT, id: signOutFailedWorkspaceChatGPT.id },
        signedOutWorkspaceChatGPT,
      ].map((model) => ({
        ...model,
        addedBy: "Anna",
        permissions: undefined,
      })),
    },
  },
  play: async ({ canvas }) => {
    // Checking the status again is read-only, so Try again stays.
    for (const name of ["Sign in again", "Continue sign-in", "Signing out…"]) {
      await expect(canvas.queryByRole("button", { name })).toBeNull();
    }
  },
};

/** A member who added the subscription signs the server in and out like an Owner or Admin. */
export const ServerSignInRegistrant: Story = {
  args: { ...ServerSignInStates.args, canManageWorkspace: false },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Sign in again" }),
    ).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: "Continue sign-in" }),
    ).toBeEnabled();
  },
};

/** The signed-in and signing-out states in a main tab (1424), a split tab (710), and a floating tab (480). */
export const ServerSignInWidths: Story = {
  args: {
    content: {
      state: "ready",
      personal: [],
      workspace: [signedInWorkspaceChatGPT, signingOutWorkspaceChatGPT],
    },
    defaultOpenIds: [workspaceChatGPT.id, signingOutWorkspaceChatGPT.id],
  },
  render: Widths.render,
};

export const RepairRegistration: Story = {
  args: {
    canManageWorkspace: false,
    onEdit: fn(),
    content: {
      state: "ready",
      personal: [],
      workspace: [true, false].map((canEdit) => ({
        ...registeredWorkspaceOpenAI,
        id: canEdit ? "mine" : "another",
        permissions: { canEdit, canRemove: canEdit, canChangeScope: false },
        models: registeredWorkspaceOpenAI.models.map((m) => ({
          ...m,
          alias: canEdit ? "Notes" : "Drafts",
        })),
        status: {
          state: "needs_attention",
          reason: "credentials_rejected",
          message: canEdit
            ? "Server can't read credentials. Edit to reconnect."
            : "Server can't read credentials.",
        },
      })),
    },
  },
  play: async ({ canvas, args }) => {
    await expect(
      canvas.getByText(/Ask a workspace admin to reconnect it/),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Edit Drafts" }),
    ).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Edit Notes" }));
    await expect(args.onEdit).toHaveBeenCalledWith("mine");
  },
};

export const FallbackSameAlias: Story = {
  render: () => (
    <ControlledFallbackOrder
      initialOrder={["a", "b"].map((id) => ({
        aiModelId: id,
        provider: "Ollama",
        alias: "Research",
        modelId: `local/team/shared/summary-preview-${id}`,
      }))}
    />
  ),
};

const scopeTarget = {
  provider: "OpenAI compatible",
  alias: "Notes",
  workspace: "Editorial",
  modelIds: [
    "editorial/reasoning-model-for-monthly-publications",
    "editorial/fast",
  ],
  onClose: fn(),
  onConfirm: fn(),
};
export const RemoveWorkspaceModel: Story = {
  render: () => <ModelScopeDialog {...scopeTarget} action="remove" />,
};
export const MakeWorkspaceModelPersonal: Story = {
  render: () => <ModelScopeDialog {...scopeTarget} action="demote" />,
};
