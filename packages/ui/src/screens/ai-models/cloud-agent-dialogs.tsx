import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldSet,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import {
  PublicAddressGuide,
  type PublicAddressViewer,
} from "@work-system/ui/screens/settings/public-address-guide";
import {
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  CopyIcon,
  GlobeIcon,
  RotateCwIcon,
} from "lucide-react";
import { useId } from "react";
import { type CloudAgentRole, cloudAgentRoleLabels } from "./cloud-agents";

/** Aliases are unique in the workspace and members mention them, so they stay short. */
export const cloudAgentAliasMaxLength = 40;

/**
 * Whether a cloud service can reach this server. The integrated app serves on
 * 127.0.0.1 and the LAN until the owner sets a public HTTPS address (02 A-62).
 */
export type CloudAgentReach =
  | { state: "reachable" }
  | {
      state: "no-public-address";
      /** The viewer can set the address. Draws `Set public address` with onSetPublicAddress. */
      canSetAddress: boolean;
      /**
       * Who is looking, so the notice names where they can set it (P-263). Without it,
       * canSetAddress picks `this-device` or `member`.
       */
      viewer?: PublicAddressViewer;
    };

/** In place of the form or the instructions while the server has no public address. */
function NoPublicAddressNotice({
  service,
  reach,
  onSetPublicAddress,
}: {
  service: string;
  reach: Extract<CloudAgentReach, { state: "no-public-address" }>;
  onSetPublicAddress?: () => void;
}) {
  const fallback: PublicAddressViewer = reach.canSetAddress
    ? "this-device"
    : "member";
  return (
    <Alert data-slot="no-public-address">
      <GlobeIcon />
      <AlertTitle>{service} can't reach this server</AlertTitle>
      <AlertDescription>
        <p>Cloud agents need a public HTTPS address for this workspace.</p>
        <PublicAddressGuide
          viewer={reach.viewer ?? fallback}
          onSetPublicAddress={onSetPublicAddress}
        />
      </AlertDescription>
    </Alert>
  );
}

const roleOptions: ReadonlyArray<{
  value: CloudAgentRole;
  description: string;
}> = [
  { value: "member", description: "Sees and does what a member can." },
  { value: "admin", description: "Sees and does what an admin can." },
];

export interface AddCloudAgentService {
  id: string;
  /** For example `ChatGPT Dot`. */
  name: string;
}

export interface AddCloudAgentDialogContentProps {
  /** v0.1 has ChatGPT Dot only. */
  services: ReadonlyArray<AddCloudAgentService>;
  serviceId: string;
  onServiceChange?: (serviceId: string) => void;
  alias: string;
  onAliasChange?: (alias: string) => void;
  /** For example `This name is already used in this workspace.` */
  aliasError?: string;
  role: CloudAgentRole;
  onRoleChange?: (role: CloudAgentRole) => void;
  /** Owners and admins can give an agent the admin role (P-249). */
  canChooseAdmin: boolean;
  reach: CloudAgentReach;
  /** Opens `Settings › Workspace › Server` (02 A-60). */
  onSetPublicAddress?: () => void;
  /** `Add` is running. */
  adding?: boolean;
  /** Why `Add` failed, other than the alias. */
  error?: string;
  onCancel?: () => void;
  /** Creates the agent. The app then shows ConnectCloudAgentDialogContent in the same Dialog. */
  onAdd?: () => void;
}

/** `Add cloud agent`: the service, the alias, and the role (상세 기획 04, 클라우드 AI Agent 등록). */
export function AddCloudAgentDialogContent({
  services,
  serviceId,
  onServiceChange,
  alias,
  onAliasChange,
  aliasError,
  role,
  onRoleChange,
  canChooseAdmin,
  reach,
  onSetPublicAddress,
  adding = false,
  error,
  onCancel,
  onAdd,
}: AddCloudAgentDialogContentProps) {
  const serviceFieldId = useId();
  const aliasFieldId = useId();
  const roleFieldId = useId();
  const service = services.find((item) => item.id === serviceId);
  const reachable = reach.state === "reachable";
  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Add cloud agent</DialogTitle>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-4">
        {reach.state === "no-public-address" && (
          <NoPublicAddressNotice
            service={service?.name ?? "The service"}
            reach={reach}
            onSetPublicAddress={onSetPublicAddress}
          />
        )}
        <Field>
          <FieldLabel htmlFor={serviceFieldId}>Service</FieldLabel>
          <Select
            items={services.map((item) => ({
              value: item.id,
              label: item.name,
            }))}
            value={serviceId}
            onValueChange={(value) => {
              const next = services.find((item) => item.id === value);
              if (next) onServiceChange?.(next.id);
            }}
          >
            <SelectTrigger id={serviceFieldId} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {services.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field data-invalid={aliasError ? true : undefined}>
          <FieldLabel htmlFor={aliasFieldId}>Name</FieldLabel>
          <Input
            id={aliasFieldId}
            maxLength={cloudAgentAliasMaxLength}
            placeholder="Dot"
            aria-invalid={aliasError ? true : undefined}
            value={alias}
            onChange={(event) => onAliasChange?.(event.target.value)}
          />
          {aliasError ? (
            <FieldError>{aliasError}</FieldError>
          ) : (
            <FieldDescription>
              Members mention it as @{alias.trim() || "name"}.
            </FieldDescription>
          )}
        </Field>
        <FieldSet className="gap-3">
          <FieldLabel id={roleFieldId}>Role</FieldLabel>
          <RadioGroup
            aria-labelledby={roleFieldId}
            value={role}
            onValueChange={(next) => {
              const option = roleOptions.find(
                (candidate) => candidate.value === next,
              );
              if (option) onRoleChange?.(option.value);
            }}
          >
            {roleOptions.map((option) => {
              const disabled = option.value === "admin" && !canChooseAdmin;
              const optionId = `${roleFieldId}-${option.value}`;
              return (
                <Field
                  key={option.value}
                  orientation="horizontal"
                  data-disabled={disabled ? true : undefined}
                >
                  <RadioGroupItem
                    id={optionId}
                    value={option.value}
                    disabled={disabled}
                  />
                  <FieldContent>
                    <FieldLabel htmlFor={optionId}>
                      {cloudAgentRoleLabels[option.value]}
                    </FieldLabel>
                    <FieldDescription>
                      {disabled
                        ? "Only owners and admins can choose this."
                        : option.description}
                    </FieldDescription>
                  </FieldContent>
                </Field>
              );
            })}
          </RadioGroup>
          <FieldDescription>
            It can't read private posts or private channels it hasn't joined.
          </FieldDescription>
        </FieldSet>
        {error && <FieldError>{error}</FieldError>}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={!reachable || !alias.trim() || !!aliasError || adding}
          onClick={onAdd}
        >
          {adding && <Spinner data-icon="inline-start" />}
          Add
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/** The one-time code inside the instructions. */
export type CloudAgentConnectionCode =
  | {
      state: "valid";
      /** Time left, for example `9 minutes`. */
      expiresIn: string;
    }
  | { state: "expired" }
  /** `Create new code` is running. */
  | { state: "creating" };

export interface ConnectCloudAgentDialogContentProps {
  alias: string;
  service: string;
  reach: CloudAgentReach;
  onSetPublicAddress?: () => void;
  /** What the member pastes into a chat with the service. It has the server address and the code. */
  instructions: string;
  code: CloudAgentConnectionCode;
  /** The service used the code. Shows the result and `Done`. */
  connected: boolean;
  /** The instructions were copied a moment ago. */
  copied?: boolean;
  onCopy?: () => void;
  /** Replaces the code. The old one stops working. */
  onCreateCode?: () => void;
  /** `Close` while waiting and `Done` after the agent connects. */
  onClose?: () => void;
}

/**
 * The connection guide after `Add`, `Connect`, and `Reconnect…`. The member pastes
 * the instructions into a chat with Dot, and Dot connects with the CLI on its cloud computer.
 */
export function ConnectCloudAgentDialogContent({
  alias,
  service,
  reach,
  onSetPublicAddress,
  instructions,
  code,
  connected,
  copied = false,
  onCopy,
  onCreateCode,
  onClose,
}: ConnectCloudAgentDialogContentProps) {
  let body: React.ReactNode;
  if (reach.state === "no-public-address") {
    body = (
      <NoPublicAddressNotice
        service={service}
        reach={reach}
        onSetPublicAddress={onSetPublicAddress}
      />
    );
  } else if (connected) {
    body = (
      <p
        role="status"
        data-slot="cloud-agent-connected"
        className="flex items-center gap-2 text-sm"
      >
        <CircleCheckIcon className="size-4 shrink-0 text-success-foreground" />
        <span className="min-w-0 break-words">
          {alias} is connected. Anyone in the workspace can mention @{alias}.
        </span>
      </p>
    );
  } else {
    const expired = code.state !== "valid";
    body = (
      <>
        <pre
          data-slot="cloud-agent-instructions"
          className={cn(
            "max-h-52 overflow-y-auto rounded-lg border bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap break-words",
            expired && "text-muted-foreground opacity-50",
          )}
        >
          {instructions}
        </pre>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {expired ? (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={code.state === "creating"}
                onClick={onCreateCode}
              >
                {code.state === "creating" ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <RotateCwIcon data-icon="inline-start" />
                )}
                Create new code
              </Button>
              <span className="text-sm text-destructive">
                The code expired.
              </span>
            </>
          ) : (
            <>
              <Button variant="outline" size="sm" onClick={onCopy}>
                {copied ? (
                  <CheckIcon data-icon="inline-start" />
                ) : (
                  <CopyIcon data-icon="inline-start" />
                )}
                {copied ? "Copied" : "Copy instructions"}
              </Button>
              <span className="text-sm text-muted-foreground">
                Code expires in {code.expiresIn}
              </span>
            </>
          )}
        </div>
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Spinner className="shrink-0" />
          Waiting for {service} to connect…
        </p>
      </>
    );
  }

  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle className="break-words">Connect {alias}</DialogTitle>
        {reach.state === "reachable" && !connected && (
          <DialogDescription>
            Paste these instructions into a chat with {service}. It connects
            with the one-time code in them.
          </DialogDescription>
        )}
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">{body}</DialogBody>
      <DialogFooter>
        {connected ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

export interface ConnectChatGPTAppDialogContentProps {
  alias: string;
  reach: CloudAgentReach;
  onSetPublicAddress?: () => void;
  /** The read-only MCP address, `{public address}/api/cloud-agents/mcp`. */
  mcpUrl: string;
  /** The address was copied a moment ago. */
  copied?: boolean;
  onCopy?: () => void;
  /** The service is subscribed to the agent's mention events. */
  subscribed: boolean;
  onDone?: () => void;
}

/**
 * `Connect ChatGPT app…` on a connected agent (04 9-17, P-302). The member adds
 * the read-only MCP as a custom app in ChatGPT so a mention wakes the agent.
 */
export function ConnectChatGPTAppDialogContent({
  alias,
  reach,
  onSetPublicAddress,
  mcpUrl,
  copied = false,
  onCopy,
  subscribed,
  onDone,
}: ConnectChatGPTAppDialogContentProps) {
  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle className="break-words">
          Wake @{alias} on mentions
        </DialogTitle>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-4">
        {reach.state === "no-public-address" ? (
          <NoPublicAddressNotice
            service="ChatGPT"
            reach={reach}
            onSetPublicAddress={onSetPublicAddress}
          />
        ) : (
          <>
            <ol
              data-slot="chatgpt-app-steps"
              className="flex list-decimal flex-col gap-3 ps-5 text-sm marker:text-muted-foreground"
            >
              <li>
                In ChatGPT settings, turn on developer mode in Apps, then create
                an app.
              </li>
              <li>
                Paste this address as the MCP server URL and choose OAuth.
                <div className="mt-2 flex items-center gap-2">
                  <Input
                    readOnly
                    aria-label="MCP server URL"
                    value={mcpUrl}
                    className="min-w-0 flex-1 font-mono text-xs"
                  />
                  <Button variant="outline" onClick={onCopy}>
                    {copied ? (
                      <CheckIcon data-icon="inline-start" />
                    ) : (
                      <CopyIcon data-icon="inline-start" />
                    )}
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
              </li>
              <li className="break-words">
                Sign in to Work System when asked, and choose @{alias}.
              </li>
              <li className="break-words">
                Ask @{alias} to subscribe to its mentions.
              </li>
            </ol>
            <p
              role="status"
              data-slot="chatgpt-app-subscription"
              className="flex items-start gap-2 text-sm"
            >
              {subscribed ? (
                <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-success-foreground" />
              ) : (
                <ClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              )}
              <span
                className={cn(
                  "min-w-0 break-words",
                  !subscribed && "text-muted-foreground",
                )}
              >
                {subscribed
                  ? `Subscribed. @${alias} wakes when it's mentioned.`
                  : `Not subscribed yet. @${alias} checks every 15 minutes.`}
              </span>
            </p>
          </>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </DialogContent>
  );
}

export interface RenameCloudAgentDialogContentProps {
  alias: string;
  onAliasChange?: (alias: string) => void;
  /** For example `This name is already used in this workspace.` */
  aliasError?: string;
  saving?: boolean;
  onCancel?: () => void;
  onSave?: () => void;
}

/** `Rename…` on the connecting member's agent. Posts keep showing the new name. */
export function RenameCloudAgentDialogContent({
  alias,
  onAliasChange,
  aliasError,
  saving = false,
  onCancel,
  onSave,
}: RenameCloudAgentDialogContentProps) {
  const aliasFieldId = useId();
  return (
    <DialogContent className="sm:max-w-sm">
      <DialogHeader>
        <DialogTitle>Rename agent</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <Field data-invalid={aliasError ? true : undefined}>
          <FieldLabel htmlFor={aliasFieldId}>Name</FieldLabel>
          <Input
            id={aliasFieldId}
            autoFocus
            maxLength={cloudAgentAliasMaxLength}
            aria-invalid={aliasError ? true : undefined}
            value={alias}
            onChange={(event) => onAliasChange?.(event.target.value)}
          />
          {aliasError && <FieldError>{aliasError}</FieldError>}
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={!alias.trim() || !!aliasError || saving}
          onClick={onSave}
        >
          {saving && <Spinner data-icon="inline-start" />}
          Save
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

export interface DisconnectCloudAgentDialogContentProps {
  alias: string;
  pending?: boolean;
  error?: string;
  onDisconnect?: () => void;
}

/** Confirms `Disconnect…`. The agent's credential stops working and its posts stay. */
export function DisconnectCloudAgentDialogContent({
  alias,
  pending = false,
  error,
  onDisconnect,
}: DisconnectCloudAgentDialogContentProps) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle className="break-words">
          {`Disconnect ${alias}?`}
        </AlertDialogTitle>
        <AlertDialogDescription>
          It stops getting mentions and can't use this workspace anymore. Posts
          it wrote stay in their threads.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {error && <FieldError>{error}</FieldError>}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
        <Button variant="destructive" disabled={pending} onClick={onDisconnect}>
          {pending && <Spinner data-icon="inline-start" />}
          Disconnect
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
