import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import {
  SettingsDialogContent,
  type SettingsDialogContentProps,
} from "@work-system/ui/screens/settings/settings-dialog";
import { useState } from "react";
import { GitHubAppAddresses } from "./github-app-addresses";
import type { GitHubAccount } from "./github-parts";
import {
  GitHubWebhookControls,
  type GitHubWebhookControlsProps,
} from "./github-webhook-controls";
import type {
  GitHubInstallation,
  GitHubMemberConnections,
} from "./workspace-github-settings";

export const teamnameOrganization: GitHubAccount = { login: "teamname" };
export const jinsuGitHub: GitHubAccount = { login: "jinsu-choi" };

export const organizationInstallation: GitHubInstallation = {
  id: "installation-teamname",
  account: teamnameOrganization,
  repositories: "all",
};

export const personalInstallation: GitHubInstallation = {
  id: "installation-jinsu-choi",
  account: jinsuGitHub,
  repositories: 2,
};

const sora: ThreadPerson = { name: "Sora" };
const daniel: ThreadPerson = { name: "Daniel" };

/** Jinsu Choi, Anna, James, and Mina connected. Sora and Daniel haven't. */
export const memberConnections: GitHubMemberConnections = {
  connected: 4,
  total: 6,
  notConnected: [sora, daniel],
};

export const workspaceMembers = { jinsu, anna, james };

export const webhookUrl = "https://work.example.com/github/webhook";
export const longWorkspaceAddress =
  "https://work-system-engineering-north-america.product-development.workspace.example.com:43123";

export function AppAddressesExample({
  appCreated = true,
  verified = false,
  origin = "https://work.example.com",
}: {
  appCreated?: boolean;
  verified?: boolean;
  origin?: string | null;
}) {
  const [copied, setCopied] = useState<string>();
  return (
    <GitHubAppAddresses
      appCreated={appCreated}
      callback={{
        url: origin && `${origin}/github/callback`,
        verified: appCreated,
      }}
      webhook={{ url: origin && `${origin}/github/webhook`, verified }}
      viewer="this-device"
      onSetPublicAddress={() => {}}
      onCopy={setCopied}
      copied={copied}
    />
  );
}

export function WebhookExample({
  url = webhookUrl,
  secretConfigured = true,
  verified = false,
  ...props
}: Partial<GitHubWebhookControlsProps["webhook"]> &
  Pick<GitHubWebhookControlsProps, "active" | "error" | "showAddress">) {
  const [copied, setCopied] = useState<string>();
  return (
    <GitHubWebhookControls
      webhook={{ url, secretConfigured, verified }}
      showAddress={false}
      onCopy={setCopied}
      copied={copied}
      onSave={() => {}}
      onCheck={() => {}}
      onDisable={() => {}}
      {...props}
    />
  );
}

export function GitHubSettingsDialog(props: SettingsDialogContentProps) {
  return (
    <Dialog defaultOpen>
      <SettingsDialogContent {...props} />
    </Dialog>
  );
}
