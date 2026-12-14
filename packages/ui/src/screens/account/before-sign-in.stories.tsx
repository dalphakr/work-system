import type { Meta, StoryObj } from "@storybook/react-vite";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  chatGPTAccount,
  deviceCode,
  ollamaModels,
  ollamaValues,
  openAIKeyValues,
  openAIModels,
  workspaceChatGPTValues,
} from "@work-system/ui/patterns/ai-model/add-model.fixtures";
import {
  type AddModelConnection,
  AddModelDialogContent,
  type AddModelEnvironment,
  type AddModelValues,
  type ModelChoice,
} from "@work-system/ui/patterns/ai-model/add-model-form";
import { useState } from "react";
import { expect, fn } from "storybook/test";
import {
  AddWorkspaceScreen,
  type AddWorkspaceScreenProps,
} from "./add-workspace-screen";
import {
  ForgotPasswordScreen,
  type ForgotPasswordScreenProps,
} from "./forgot-password-screen";
import { JoinScreen, type JoinScreenProps } from "./join-screen";
import {
  ResetPasswordScreen,
  type ResetPasswordScreenProps,
} from "./reset-password-screen";
import {
  SetupWorkspaceScreen,
  type SetupWorkspaceScreenProps,
  type SetupWorkspaceValues,
} from "./setup-workspace-screen";
import {
  SignInScreen,
  type SignInScreenProps,
  type SignInValues,
} from "./sign-in-screen";
import { WorkspaceModelScreen } from "./workspace-model-screen";

const meta = {
  title: "Screens/Account/Before sign-in",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const narrow = { viewport: { value: "narrow", isRotated: false } };
const noop = () => {};

function AddWorkspace(props: Partial<AddWorkspaceScreenProps>) {
  const [address, setAddress] = useState(props.address ?? "");
  return (
    <AddWorkspaceScreen
      onSubmit={noop}
      {...props}
      address={address}
      onAddressChange={setAddress}
    />
  );
}

export const AddAWorkspace: Story = { render: () => <AddWorkspace /> };
export const AddAWorkspaceWithBack: Story = {
  render: () => <AddWorkspace onBack={noop} />,
};
export const AddAWorkspaceChecking: Story = {
  render: () => <AddWorkspace address="work.example.com" pending />,
};
export const AddAWorkspaceUnreachable: Story = {
  render: () => <AddWorkspace address="work.exampel.com" error="unreachable" />,
};
export const AddAWorkspaceNotWorkSystem: Story = {
  render: () => <AddWorkspace address="example.com" error="not_work_system" />,
};

const emptySetup: SetupWorkspaceValues = {
  setupCode: "",
  workspaceName: "",
  name: "",
  email: "",
  password: "",
};
const filledSetup: SetupWorkspaceValues = {
  setupCode: "7KQ2MX9A",
  workspaceName: "TeamName",
  name: "Jinsu Choi",
  email: "jinsu@example.com",
  password: "correct-horse",
};

function SetupWorkspace(props: Partial<SetupWorkspaceScreenProps>) {
  const [values, setValues] = useState(props.values ?? emptySetup);
  return (
    <SetupWorkspaceScreen
      serverAddress="work.example.com"
      needsSetupCode={false}
      onSubmit={noop}
      onGoToSignIn={noop}
      {...props}
      values={values}
      onValuesChange={setValues}
    />
  );
}

export const SetUpYourWorkspace: Story = { render: () => <SetupWorkspace /> };
export const SetupNameValidation: StoryObj<typeof SetupWorkspace> = {
  args: { onSubmit: fn() },
  render: ({ onSubmit }) => (
    <SetupWorkspace
      values={{ ...filledSetup, workspaceName: "   ", name: "" }}
      onSubmit={onSubmit}
    />
  ),
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.click(
      canvas.getByRole("button", { name: "Create workspace" }),
    );
    await expect(
      canvas.getByLabelText("Workspace name"),
    ).toHaveAccessibleDescription("Enter a workspace name.");
    await expect(
      canvas.getByLabelText("Your name"),
    ).toHaveAccessibleDescription("Enter your name.");
    await expect(args.onSubmit).not.toHaveBeenCalled();
  },
};
export const SetUpYourWorkspaceFromAnotherComputer: Story = {
  render: () => <SetupWorkspace needsSetupCode />,
};
export const SetUpYourWorkspaceCreating: Story = {
  render: () => <SetupWorkspace needsSetupCode values={filledSetup} pending />,
};
export const SetUpYourWorkspaceWrongCode: Story = {
  render: () => (
    <SetupWorkspace
      needsSetupCode
      values={{ ...filledSetup, setupCode: "7KQ2MX9B" }}
      error="invalid_setup_code"
    />
  ),
};
export const SetUpYourWorkspaceAlreadySetUp: Story = {
  render: () => <SetupWorkspace error="setup_already_completed" />,
};

const filledSignIn: SignInValues = {
  email: "anna@example.com",
  password: "correct-horse",
};

function SignIn(props: Partial<SignInScreenProps>) {
  const [values, setValues] = useState(
    props.values ?? { email: "", password: "" },
  );
  return (
    <SignInScreen
      workspaceName="TeamName"
      serverAddress="work.example.com"
      passwordReset="email"
      onSubmit={noop}
      onForgotPassword={noop}
      {...props}
      values={values}
      onValuesChange={setValues}
    />
  );
}

export const SignInDefault: Story = {
  name: "Sign in",
  render: () => <SignIn />,
};
export const SignInWithoutMail: Story = {
  render: () => <SignIn passwordReset="admin" />,
};
export const SignInDesktop: Story = {
  render: () => <SignIn onUseDifferentServer={noop} />,
};
export const SignInSigningIn: Story = {
  render: () => <SignIn values={filledSignIn} pending />,
};
export const SignInIncorrectPassword: Story = {
  render: () => <SignIn values={filledSignIn} error="invalid_credentials" />,
};
export const SignInDeactivated: Story = {
  render: () => <SignIn values={filledSignIn} error="account_deactivated" />,
};
export const SignInTooManyAttempts: Story = {
  render: () => <SignIn values={filledSignIn} error="rate_limited" />,
};
export const SignInSessionEnded: Story = {
  render: () => <SignIn notice="session_ended" />,
};
export const SignInPasswordUpdated: Story = {
  render: () => <SignIn notice="password_updated" />,
};
export const SignInNarrow: Story = {
  globals: narrow,
  render: () => <SignIn notice="session_ended" onUseDifferentServer={noop} />,
};

const pendingInvite: JoinScreenProps["invite"] = {
  state: "pending",
  workspaceName: "TeamName",
  inviterName: "Jinsu Choi",
  email: "anna@example.com",
};

function Join(props: Partial<JoinScreenProps>) {
  const [values, setValues] = useState(
    props.values ?? { name: "", password: "" },
  );
  return (
    <JoinScreen
      invite={pendingInvite}
      onSubmit={noop}
      onGoToSignIn={noop}
      {...props}
      values={values}
      onValuesChange={setValues}
    />
  );
}

export const JoinWorkspace: Story = { render: () => <Join /> };
export const JoinNameValidation: StoryObj<typeof Join> = {
  args: { onSubmit: fn() },
  render: ({ onSubmit }) => (
    <Join
      values={{ name: "\u3000", password: filledSignIn.password }}
      onSubmit={onSubmit}
    />
  ),
  play: async ({ args, canvas, userEvent }) => {
    const name = canvas.getByLabelText("Your name");
    await userEvent.click(name);
    await userEvent.keyboard("{Enter}");
    await expect(name).toHaveAccessibleDescription("Enter your name.");
    await expect(args.onSubmit).not.toHaveBeenCalled();
    await userEvent.clear(name);
    await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.type(name, "Anna{Enter}");
    await expect(args.onSubmit).toHaveBeenCalledTimes(1);
  },
};
export const JoinLoading: Story = {
  render: () => <Join invite={{ state: "loading" }} />,
};
export const JoinJoining: Story = {
  render: () => (
    <Join values={{ name: "Anna", password: "correct-horse" }} pending />
  ),
};
export const JoinExpired: Story = {
  render: () => <Join invite={{ state: "expired" }} />,
};
export const JoinRevoked: Story = {
  render: () => <Join invite={{ state: "revoked" }} />,
};
export const JoinAlreadyUsed: Story = {
  render: () => <Join invite={{ state: "accepted" }} />,
};
export const JoinInvalidLink: Story = {
  render: () => <Join invite={{ state: "invalid" }} />,
};
export const JoinLoadFailed: Story = {
  render: () => <Join invite={{ state: "failed" }} onRetry={noop} />,
};
export const JoinNarrow: Story = { globals: narrow, render: () => <Join /> };

function ResetPassword(props: Partial<ResetPasswordScreenProps>) {
  const [password, setPassword] = useState(props.password ?? "");
  return (
    <ResetPasswordScreen
      link={{ state: "ready", email: "anna@example.com" }}
      onSubmit={noop}
      onGoToSignIn={noop}
      {...props}
      password={password}
      onPasswordChange={setPassword}
    />
  );
}

export const ResetPasswordDefault: Story = {
  name: "Reset password",
  render: () => <ResetPassword />,
};
export const ResetPasswordLoading: Story = {
  render: () => <ResetPassword link={{ state: "loading" }} />,
};
export const ResetPasswordResetting: Story = {
  render: () => <ResetPassword password="new-horse-battery" pending />,
};
export const ResetPasswordLinkInvalid: Story = {
  render: () => <ResetPassword link={{ state: "invalid" }} />,
};
export const ResetPasswordLoadFailed: Story = {
  render: () => <ResetPassword link={{ state: "failed" }} onRetry={noop} />,
};

function ForgotPassword(props: Partial<ForgotPasswordScreenProps>) {
  const [email, setEmail] = useState(props.email ?? "");
  return (
    <ForgotPasswordScreen
      onSubmit={noop}
      onBackToSignIn={noop}
      {...props}
      email={email}
      onEmailChange={setEmail}
    />
  );
}

export const ForgotPasswordDefault: Story = {
  name: "Forgot password",
  render: () => <ForgotPassword />,
};
export const ForgotPasswordSending: Story = {
  render: () => <ForgotPassword email="anna@example.com" pending />,
};
export const ForgotPasswordSent: Story = {
  render: () => <ForgotPassword email="anna@example.com" sent />,
};
export const ForgotPasswordFailed: Story = {
  render: () => <ForgotPassword email="anna@example.com" failed />,
};

function WorkspaceModel({
  initialValues = workspaceChatGPTValues,
  initialModels = [],
  connection,
  environment,
}: {
  initialValues?: AddModelValues;
  initialModels?: ModelChoice[];
  connection: AddModelConnection;
  environment?: AddModelEnvironment;
}) {
  const [values, setValues] = useState(initialValues);
  const [models, setModels] = useState(initialModels);
  return (
    <WorkspaceModelScreen
      values={values}
      onValuesChange={setValues}
      connection={
        connection.state === "connected"
          ? { ...connection, models }
          : connection
      }
      environment={environment}
      onConnect={noop}
      onModelsChange={setModels}
      onAdd={noop}
      onCancel={noop}
      onSignOut={noop}
    />
  );
}

export const WorkspaceModelLoading: Story = {
  render: () => <WorkspaceModelScreen state="loading" onSignOut={noop} />,
};
export const WorkspaceModelLoadFailed: StoryObj<{ onRetry: () => void }> = {
  args: { onRetry: fn() },
  render: ({ onRetry }) => (
    <WorkspaceModelScreen state="error" onRetry={onRetry} onSignOut={noop} />
  ),
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await expect(args.onRetry).toHaveBeenCalledOnce();
  },
};
export const WorkspaceModelSubscription: Story = {
  render: () => <WorkspaceModel connection={{ state: "idle" }} />,
};
export const WorkspaceModelCodexMissing: Story = {
  render: () => (
    <WorkspaceModel
      connection={{ state: "idle" }}
      environment={{
        serverCodexInstalled: false,
        harnesses: {
          chatgpt: { installed: true },
          claude: { installed: true },
        },
      }}
    />
  ),
};
export const WorkspaceModelStartingSignIn: Story = {
  render: () => <WorkspaceModel connection={{ state: "connecting" }} />,
};
/** The server is getting the one-time code from Codex. */
export const WorkspaceModelGettingCode: Story = {
  render: () => <WorkspaceModel connection={{ state: "device_code" }} />,
};
export const WorkspaceModelDeviceCode: Story = {
  render: () => (
    <WorkspaceModel connection={{ state: "device_code", ...deviceCode }} />
  ),
};
export const WorkspaceModelSignInFailed: Story = {
  render: () => (
    <WorkspaceModel
      connection={{
        state: "failed",
        message: "The code expired. Start sign-in again.",
      }}
    />
  ),
};
export const WorkspaceModelSignedIn: Story = {
  render: () => (
    <WorkspaceModel
      initialModels={openAIModels}
      connection={{
        state: "connected",
        account: chatGPTAccount,
        models: openAIModels,
      }}
    />
  ),
};
type SavingStory = StoryObj<{ adding: boolean }>;

export const WorkspaceModelAdding: SavingStory = {
  args: { adding: true },
  render: ({ adding }) => (
    <WorkspaceModel
      initialModels={openAIModels}
      connection={{
        state: "connected",
        account: chatGPTAccount,
        models: openAIModels,
        adding,
      }}
    />
  ),
};
export const WorkspaceModelAPIKey: Story = {
  render: () => (
    <WorkspaceModel
      initialValues={openAIKeyValues}
      connection={{ state: "idle" }}
    />
  ),
};
export const WorkspaceModelAPIKeyChecking: Story = {
  render: () => (
    <WorkspaceModel
      initialValues={openAIKeyValues}
      connection={{ state: "connecting" }}
    />
  ),
};
export const WorkspaceModelAPIKeyRejected: Story = {
  render: () => (
    <WorkspaceModel
      initialValues={openAIKeyValues}
      connection={{
        state: "failed",
        message:
          "Incorrect API key provided: sk-proj-****e8. You can find your API key at https://platform.openai.com/account/api-keys.",
      }}
    />
  ),
};
export const WorkspaceModelAPIKeyConnected: Story = {
  render: () => (
    <WorkspaceModel
      initialValues={openAIKeyValues}
      initialModels={openAIModels.map((model, index) =>
        index === 1
          ? {
              ...model,
              alias: "GPT-5.5",
              aliasError: "Another model uses this alias.",
            }
          : model,
      )}
      connection={{ state: "connected", models: [] }}
    />
  ),
};
export const WorkspaceModelLocalLLM: Story = {
  render: () => (
    <WorkspaceModel
      initialValues={ollamaValues}
      connection={{ state: "idle" }}
    />
  ),
};
export const WorkspaceModelLocalLLMConnected: Story = {
  render: () => (
    <WorkspaceModel
      initialValues={ollamaValues}
      initialModels={ollamaModels}
      connection={{ state: "connected", models: [] }}
    />
  ),
};
export const WorkspaceModelNarrow: Story = {
  globals: narrow,
  render: () => (
    <WorkspaceModel connection={{ state: "device_code", ...deviceCode }} />
  ),
};

export const PersonalModelDialogAdding: SavingStory = {
  args: { adding: true },
  render: function PersonalModelDialog({ adding }) {
    const [models, setModels] = useState(openAIModels);
    return (
      <Dialog open>
        <AddModelDialogContent
          values={{ ...openAIKeyValues, workspace: false }}
          connection={{ state: "connected", models, adding }}
          onModelsChange={setModels}
          onValuesChange={noop}
          onConnect={noop}
          onAdd={noop}
          onCancel={noop}
        />
      </Dialog>
    );
  },
};
