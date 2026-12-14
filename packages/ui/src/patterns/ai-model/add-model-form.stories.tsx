import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { useState } from "react";
import {
  chatGPTAccount,
  deviceCode,
  openAIKeyValues,
  openAIModels,
  workspaceChatGPTValues,
} from "./add-model.fixtures";
import {
  type AddModelConnection,
  AddModelDialogContent,
  type AddModelEnvironment,
  type AddModelValues,
  ChatGptDeviceCode,
  type ModelChoice,
  SignInAgainDialogContent,
} from "./add-model-form";

const meta = {
  title: "Patterns/AI model/Add model",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

const personalChatGPT: AddModelValues = {
  method: "subscription",
  provider: "chatgpt",
  apiKey: "",
  baseUrl: "",
  workspace: false,
};

const signedInHere: AddModelEnvironment = {
  serverCodexInstalled: true,
  harnesses: {
    chatgpt: { installed: true, account: chatGPTAccount },
    claude: { installed: true },
  },
};

const nothingInstalled: AddModelEnvironment = {
  serverCodexInstalled: true,
  harnesses: {
    chatgpt: { installed: false },
    claude: { installed: false },
  },
};

/** Add model Dialog of the Models screen, open over an empty window. */
function AddModelDialog({
  initialValues = personalChatGPT,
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
    <div className="h-screen w-screen bg-background">
      <Dialog open>
        <AddModelDialogContent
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
        />
      </Dialog>
    </div>
  );
}

export const PersonalSubscriptionSignedIn: Story = {
  render: () => (
    <AddModelDialog connection={{ state: "idle" }} environment={signedInHere} />
  ),
};
export const PersonalSubscriptionSigningIn: Story = {
  render: () => <AddModelDialog connection={{ state: "browser_sign_in" }} />,
};
export const PersonalClaudeSubscription: Story = {
  render: () => (
    <AddModelDialog
      initialValues={{ ...personalChatGPT, provider: "claude" }}
      connection={{ state: "browser_sign_in" }}
    />
  ),
};
export const PersonalClaudeSignInFailed: Story = {
  render: () => (
    <AddModelDialog
      initialValues={{ ...personalChatGPT, provider: "claude" }}
      connection={{
        state: "failed",
        message:
          "Couldn't sign in to Claude Code. The sign-in was canceled in the browser.",
      }}
    />
  ),
};
export const PersonalSubscriptionNotInstalled: Story = {
  render: () => (
    <AddModelDialog
      connection={{ state: "idle" }}
      environment={nothingInstalled}
    />
  ),
};
export const PersonalSubscriptionConnected: Story = {
  render: () => (
    <AddModelDialog
      initialModels={openAIModels}
      connection={{
        state: "connected",
        account: chatGPTAccount,
        models: [],
      }}
      environment={signedInHere}
    />
  ),
};
export const APIKey: Story = {
  render: () => (
    <AddModelDialog
      initialValues={{ ...openAIKeyValues, workspace: false }}
      connection={{ state: "idle" }}
    />
  ),
};
export const OpenAICompatible: Story = {
  render: () => (
    <AddModelDialog
      initialValues={{
        ...openAIKeyValues,
        provider: "compatible",
        baseUrl: "https://llm.example.com/v1",
        workspace: false,
      }}
      connection={{ state: "idle" }}
    />
  ),
};
export const APIKeyConnected: Story = {
  render: () => (
    <AddModelDialog
      initialValues={{ ...openAIKeyValues, workspace: false }}
      initialModels={openAIModels}
      connection={{ state: "connected", models: [] }}
    />
  ),
};

/** Subscription, ChatGPT, and Use as a workspace model: Connect waits for the agreement (12-22). */
export const WorkspaceSubscription: Story = {
  render: () => (
    <AddModelDialog
      initialValues={workspaceChatGPTValues}
      connection={{ state: "idle" }}
    />
  ),
};
export const WorkspaceSubscriptionAccepted: Story = {
  render: () => (
    <AddModelDialog
      initialValues={{ ...workspaceChatGPTValues, acceptedRisk: true }}
      connection={{ state: "idle" }}
    />
  ),
};
/** After switching from personal Claude, explicitly select a server provider. */
export const WorkspaceSubscriptionNeedsProvider: Story = {
  render: () => (
    <AddModelDialog
      initialValues={{ ...workspaceChatGPTValues, provider: "claude" }}
      connection={{ state: "idle" }}
    />
  ),
};
export const ServerSignInGettingCode: Story = {
  render: () => (
    <AddModelDialog
      initialValues={workspaceChatGPTValues}
      connection={{ state: "device_code" }}
    />
  ),
};
export const ServerSignInCode: Story = {
  render: () => (
    <AddModelDialog
      initialValues={workspaceChatGPTValues}
      connection={{ state: "device_code", ...deviceCode }}
    />
  ),
};
export const ServerSignInFailed: Story = {
  render: () => (
    <AddModelDialog
      initialValues={workspaceChatGPTValues}
      connection={{
        state: "failed",
        message: "The code expired. Start sign-in again.",
      }}
    />
  ),
};
export const ServerSignInDone: Story = {
  render: () => (
    <AddModelDialog
      initialValues={workspaceChatGPTValues}
      initialModels={openAIModels}
      connection={{ state: "connected", account: chatGPTAccount, models: [] }}
    />
  ),
};

/** Sign in again starts with the subscription notice; Connect is off until the agreement (12-22, D-54). */
export const SignInAgainConsent: Story = {
  render: () => (
    <div className="h-screen w-screen bg-background">
      <Dialog open>
        <SignInAgainDialogContent
          connection={{ state: "consent" }}
          target={{ alias: "Codex", modelId: "gpt-5.3-codex" }}
        />
      </Dialog>
    </div>
  ),
};
export const SignInAgainConsentAccepted: Story = {
  render: () => (
    <div className="h-screen w-screen bg-background">
      <Dialog open>
        <SignInAgainDialogContent
          connection={{ state: "consent" }}
          target={{ alias: "Codex", modelId: "gpt-5.3-codex" }}
          acceptedRisk
        />
      </Dialog>
    </div>
  ),
};
export const SignInAgain: Story = {
  render: () => (
    <div className="h-screen w-screen bg-background">
      <Dialog open>
        <SignInAgainDialogContent
          connection={{ state: "device_code", ...deviceCode }}
        />
      </Dialog>
    </div>
  ),
};
export const SignInAgainDone: Story = {
  render: () => (
    <div className="h-screen w-screen bg-background">
      <Dialog open>
        <SignInAgainDialogContent
          connection={{
            state: "done",
            account: { email: "team@example.com", plan: "ChatGPT Business" },
            previousEmail: "jinsu@example.com",
            removedModels: ["GPT-5.3 Codex Spark"],
          }}
        />
      </Dialog>
    </div>
  ),
};

export const PersonalSignInCode: Story = {
  render: () => (
    <Dialog open>
      <DialogContent>
        <DialogTitle>Sign in to ChatGPT on this device</DialogTitle>
        <ChatGptDeviceCode {...deviceCode} />
        <Button variant="outline">Cancel</Button>
      </DialogContent>
    </Dialog>
  ),
};
