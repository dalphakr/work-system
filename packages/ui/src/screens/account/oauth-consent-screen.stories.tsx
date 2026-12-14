import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, within } from "storybook/test";
import {
  type OAuthConsentAgent,
  type OAuthConsentClient,
  type OAuthConsentContent,
  OAuthConsentScreen,
  type OAuthConsentScreenProps,
} from "./oauth-consent-screen";

// The page a member opens from ChatGPT to let its custom app read a cloud agent's
// mentions (04 9-17, P-302). Before sign-in the app shows Sign in from Before sign-in.

const meta = {
  title: "Screens/Account/OAuth consent",
  component: OAuthConsentScreen,
  parameters: { layout: "fullscreen" },
  args: { content: { state: "loading" } },
} satisfies Meta<typeof OAuthConsentScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

const narrow = { viewport: { value: "narrow", isRotated: false } };

const chatGPT: OAuthConsentClient = { name: "ChatGPT", host: "chatgpt.com" };
const dot: OAuthConsentAgent = {
  id: "dot",
  alias: "Dot",
  service: "ChatGPT Dot",
};
const agents: OAuthConsentAgent[] = [
  dot,
  {
    id: "release-dot",
    alias: "Customer feedback summarizer for PRA",
    service: "ChatGPT Dot",
  },
];

function ready(list: ReadonlyArray<OAuthConsentAgent>): OAuthConsentContent {
  return {
    state: "ready",
    client: chatGPT,
    workspaceName: "TeamName",
    agents: list,
  };
}

function Consent({
  initialAgentId,
  ...props
}: Omit<OAuthConsentScreenProps, "agentId" | "onAgentChange"> & {
  initialAgentId?: string;
}) {
  const [agentId, setAgentId] = useState(initialAgentId);
  return (
    <OAuthConsentScreen
      {...props}
      agentId={agentId}
      onAgentChange={setAgentId}
    />
  );
}

/** The member has one cloud agent, so it's chosen in advance. */
export const OneAgent: Story = {
  render: () => <Consent content={ready([dot])} initialAgentId="dot" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("radio", { name: "@Dot" })).toBeChecked();
    await expect(canvas.getByRole("button", { name: "Allow" })).toBeEnabled();
  },
};

/** Two agents: Allow waits until the member chooses one. */
export const ChooseAgent: Story = {
  render: () => <Consent content={ready(agents)} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "Allow" })).toBeDisabled();
  },
};

export const ChooseAgentNarrow: Story = {
  globals: narrow,
  render: () => (
    <Consent content={ready(agents)} initialAgentId="release-dot" />
  ),
};

export const Allowing: Story = {
  render: () => (
    <Consent content={ready([dot])} initialAgentId="dot" pending="allow" />
  ),
};

/** The answer failed. The page keeps the choice (P-257). */
export const AllowFailed: Story = {
  render: () => (
    <Consent
      content={ready([dot])}
      initialAgentId="dot"
      error="Couldn't allow access. Can't reach the server."
    />
  ),
};

/** The member has no connected cloud agent. Cancel returns to ChatGPT. */
export const NoAgent: Story = {
  render: () => <Consent content={ready([])} />,
};

export const NoAgentNarrow: Story = {
  globals: narrow,
  render: () => <Consent content={ready([])} />,
};

export const Returning: Story = {
  render: () => <Consent content={{ state: "returning", client: chatGPT }} />,
};

/** Opened without a request, or the request expired. */
export const RequestExpired: Story = {
  render: () => <Consent content={{ state: "invalid" }} />,
};

export const Loading: Story = {
  render: () => <Consent content={{ state: "loading" }} />,
};

export const LoadError: Story = {
  render: () => (
    <Consent content={{ state: "load-error" }} onRetry={() => {}} />
  ),
};
