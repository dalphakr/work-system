import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Button, buttonVariants } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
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
  FieldError,
  FieldLabel,
  FieldSet,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { cn } from "@work-system/ui/lib/utils";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleUserRoundIcon,
  CopyIcon,
  ExternalLinkIcon,
  RotateCwIcon,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";

/** How the AI Model connects to its provider (12-2). */
export type ModelMethod = "subscription" | "api_key" | "local_llm";
export type ModelProvider =
  | "chatgpt"
  | "claude"
  | "openai"
  | "anthropic"
  | "compatible"
  | "ollama"
  | "lmstudio";
export type SubscriptionProvider = Extract<ModelProvider, "chatgpt" | "claude">;

export interface ModelAccount {
  email: string;
  /** Plan name the provider reports, such as ChatGPT Pro. */
  plan?: string;
}

export interface AddModelValues {
  method: ModelMethod;
  /** One of the providers of the method. */
  provider: ModelProvider;
  apiKey: string;
  baseUrl: string;
  /** Use as a workspace model (12-3). */
  workspace: boolean;
  /**
   * The connecting member accepted the subscription notice (12-22, D-54). Connect stays off
   * until it is checked when a subscription is registered as a workspace model.
   */
  acceptedRisk?: boolean;
}

/** A model the provider listed after Connect (12-9). */
export interface ModelChoice {
  modelId: string;
  /** Name the provider gives. The alias starts as this name. */
  displayName: string;
  alias: string;
  selected: boolean;
  /** Such as an alias that another model already uses. */
  aliasError?: string;
}

export type AddModelConnection =
  | { state: "idle" }
  /** Checking the key or the URL, or starting a sign-in. */
  | { state: "connecting"; retrying?: boolean }
  /** The provider's or Codex's error sentence. */
  | { state: "failed"; message: string }
  /**
   * Workspace ChatGPT subscription: the server's Codex waits for the one-time code (12-14).
   * Leave out url and code while the server is getting them.
   */
  | { state: "device_code"; url?: string; code?: string }
  /**
   * Personal subscription: the harness's sign-in command (codex login, claude auth login)
   * opened the provider's sign-in in the browser (1-3). A failed sign-in is "failed" with
   * "Couldn't sign in to {harness}." and the harness's reason.
   */
  | { state: "browser_sign_in" }
  /**
   * @deprecated 04 1-3 removed the terminal sign-in. Use browser_sign_in for Claude too.
   * Kept until the app stops passing it, and drawn as browser_sign_in.
   */
  | { state: "terminal_sign_in" }
  | {
      state: "connected";
      /** Subscription account that the models belong to. */
      account?: ModelAccount;
      models: ModelChoice[];
      /** Add is running. */
      adding?: boolean;
      /** Add failed. */
      error?: string;
    };

export interface AddModelEnvironment {
  /** Codex is installed on the server (12-13). */
  serverCodexInstalled: boolean;
  /** Harness of each subscription on this device, and the account signed in to it (12-12). */
  harnesses: Record<
    SubscriptionProvider,
    { installed: boolean; account?: ModelAccount }
  >;
}

const defaultEnvironment: AddModelEnvironment = {
  serverCodexInstalled: true,
  harnesses: {
    chatgpt: { installed: true },
    claude: { installed: true },
  },
};

const methods: { value: ModelMethod; label: string }[] = [
  { value: "subscription", label: "Subscription" },
  { value: "api_key", label: "API key" },
  { value: "local_llm", label: "Local LLM" },
];

export const methodProviders: Record<ModelMethod, ModelProvider[]> = {
  subscription: ["chatgpt", "claude"],
  api_key: ["openai", "anthropic", "compatible"],
  local_llm: ["ollama", "lmstudio", "compatible"],
};

export const providerLabels: Record<ModelProvider, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  openai: "OpenAI",
  anthropic: "Anthropic",
  compatible: "OpenAI compatible",
  ollama: "Ollama",
  lmstudio: "LM Studio",
};

const harnessNames: Record<SubscriptionProvider, string> = {
  chatgpt: "Codex",
  claude: "Claude Code",
};

/** Base URL that a provider starts with (12-2). */
export const defaultBaseUrls: Partial<Record<ModelProvider, string>> = {
  ollama: "http://localhost:11434/v1",
  lmstudio: "http://localhost:1234/v1",
};

// Until the server supports another subscription, keep the personal choice
// for switching back but require an explicit selection in the workspace.
export function needsWorkspaceProvider(values: AddModelValues) {
  return (
    values.workspace &&
    values.method === "subscription" &&
    values.provider !== "chatgpt"
  );
}

export interface AddModelFormProps {
  values: AddModelValues;
  onValuesChange: (values: AddModelValues) => void;
  connection: AddModelConnection;
  environment?: AddModelEnvironment;
  /** The initial workspace model and existing registrations have a fixed scope. */
  workspaceLocked?: boolean;
  /** Connect or Try again. */
  onConnect: () => void;
  onModelsChange: (models: ModelChoice[]) => void;
  /** Add the selected models. */
  onAdd: () => void;
  /**
   * Cancel. In a Dialog it closes the Dialog. In the card it leaves sign-in or the model list.
   * Either way the server cancels a running sign-in (12-14).
   */
  onCancel?: () => void;
  /** Copy code. Show the Sonner "Code copied" after it. */
  onCopy?: (text: string) => void;
  /** `dialog` puts Cancel and the button in a Dialog footer. `card` stacks full-width buttons. */
  layout?: "dialog" | "card";
}

function subscriptionProvider(provider: ModelProvider): SubscriptionProvider {
  return provider === "claude" ? "claude" : "chatgpt";
}

/** Why Connect is off for the chosen subscription (12-12, 12-13). */
function subscriptionNotice(
  values: AddModelValues,
  environment: AddModelEnvironment,
) {
  if (values.method !== "subscription") return undefined;
  const provider = subscriptionProvider(values.provider);
  if (values.workspace && !environment.serverCodexInstalled)
    return { text: "Codex isn't installed on the server.", destructive: true };
  if (!values.workspace && !environment.harnesses[provider].installed)
    return {
      text: `Install ${harnessNames[provider]} to use your ${providerLabels[provider]} subscription.`,
      destructive: false,
    };
  return undefined;
}

/** Add model form: Subscription, API key, and Local LLM (12-2, 12-12, 12-14). */
export function AddModelForm({
  values,
  onValuesChange,
  connection: current,
  environment = defaultEnvironment,
  workspaceLocked = false,
  onConnect,
  onModelsChange,
  onAdd,
  onCancel,
  onCopy,
  layout = "dialog",
}: AddModelFormProps) {
  const needsProvider = needsWorkspaceProvider(values);
  const connection: AddModelConnection = needsProvider
    ? { state: "idle" }
    : current;
  const notice = needsProvider
    ? undefined
    : subscriptionNotice(values, environment);
  const workspaceSubscription =
    values.method === "subscription" && values.workspace && !needsProvider;
  // The agreement only shows when Connect could run otherwise.
  const riskProvider =
    workspaceSubscription && !notice
      ? subscriptionProvider(values.provider)
      : undefined;
  const blocked =
    needsProvider ||
    Boolean(notice) ||
    (riskProvider !== undefined && !values.acceptedRisk);
  // After Connect, the server's ChatGPT sign-in replaces the inputs (04, 서버의 ChatGPT 로그인).
  const serverSignIn = workspaceSubscription && connection.state !== "idle";
  const editable = connection.state === "idle" || connection.state === "failed";
  const harnessAccount =
    values.method === "subscription" && !values.workspace
      ? environment.harnesses[subscriptionProvider(values.provider)].account
      : undefined;
  const account =
    connection.state === "connected" ? connection.account : harnessAccount;
  const modelList = connection.state === "connected" && (
    <ModelList
      models={connection.models}
      disabled={connection.adding === true}
      onModelsChange={onModelsChange}
    />
  );

  const inputs = (
    <>
      <FieldSet disabled={!editable}>
        <MethodFields values={values} onValuesChange={onValuesChange} />
        {notice && (
          <Alert variant={notice.destructive ? "destructive" : "default"}>
            <CircleAlertIcon />
            <AlertTitle>{notice.text}</AlertTitle>
          </Alert>
        )}
        <WorkspaceCheckbox
          checked={values.workspace}
          locked={workspaceLocked || !editable}
          onCheckedChange={(workspace) =>
            onValuesChange({ ...values, workspace, acceptedRisk: false })
          }
        />
        {riskProvider && (
          <SubscriptionRisk
            provider={riskProvider}
            checked={values.acceptedRisk === true}
            onCheckedChange={(acceptedRisk) =>
              onValuesChange({ ...values, acceptedRisk })
            }
          />
        )}
      </FieldSet>
      {account && !notice && (
        <AccountItem
          account={account}
          harness={harnessNames[subscriptionProvider(values.provider)]}
        />
      )}
      {(connection.state === "browser_sign_in" ||
        connection.state === "terminal_sign_in") && (
        <Waiting>
          Finish signing in to{" "}
          {providerLabels[subscriptionProvider(values.provider)]} in your
          browser.
        </Waiting>
      )}
      {modelList}
      {connection.state === "failed" && (
        <FieldError>{connection.message}</FieldError>
      )}
    </>
  );

  const body = serverSignIn ? (
    <ServerSignIn
      connection={connection}
      onCopy={onCopy}
      onRetry={onConnect}
      signedIn={modelList}
    />
  ) : (
    inputs
  );

  const primary = primaryAction(connection, values, blocked, serverSignIn);
  const primaryButton = primary && (
    <Button
      type="submit"
      variant={primary.label === "Try again" ? "outline" : "default"}
      disabled={primary.disabled || primary.pending}
      className={layout === "card" ? "w-full" : undefined}
    >
      {primary.pending ? (
        <Spinner data-icon="inline-start" />
      ) : (
        primary.label === "Try again" && (
          <RotateCwIcon data-icon="inline-start" />
        )
      )}
      {primary.label}
    </Button>
  );
  const showCancel =
    onCancel &&
    (layout === "dialog" ||
      !(
        connection.state === "idle" ||
        (connection.state === "connecting" && !serverSignIn) ||
        (connection.state === "failed" && !serverSignIn)
      ));
  const submit = () => {
    if (!primary || primary.disabled || primary.pending) return;
    if (connection.state === "connected") onAdd();
    else onConnect();
  };
  const addError = connection.state === "connected" && connection.error && (
    <FieldError>{connection.error}</FieldError>
  );

  if (layout === "card") {
    return (
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {body}
        {addError}
        {(primaryButton || showCancel) && (
          <div className="flex flex-col gap-2">
            {primaryButton}
            {showCancel && (
              <Button variant="ghost" className="w-full" onClick={onCancel}>
                Cancel
              </Button>
            )}
          </div>
        )}
      </form>
    );
  }
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogBody>
        {body}
        {addError}
      </DialogBody>
      <DialogFooter>
        {showCancel && (
          <Button
            variant={
              values.provider === "claude" && primary?.label === "Try again"
                ? "ghost"
                : "outline"
            }
            onClick={onCancel}
          >
            Cancel
          </Button>
        )}
        {primaryButton}
      </DialogFooter>
    </form>
  );
}

export type AddModelDialogContentProps = Omit<AddModelFormProps, "layout">;

/** Add model Dialog of the Models screen. Closing the Dialog should call onCancel too. */
export function AddModelDialogContent(props: AddModelDialogContentProps) {
  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Add model</DialogTitle>
      </DialogHeader>
      <AddModelForm {...props} layout="dialog" />
    </DialogContent>
  );
}

function primaryAction(
  connection: AddModelConnection,
  values: AddModelValues,
  blocked: boolean,
  serverSignIn: boolean,
) {
  switch (connection.state) {
    case "idle":
      return { label: "Connect", disabled: blocked, pending: false };
    case "connecting":
      return serverSignIn
        ? undefined
        : {
            label: connection.retrying ? "Try again" : "Connect",
            disabled: false,
            pending: true,
          };
    case "failed":
      if (serverSignIn) return undefined;
      return {
        label: values.method === "subscription" ? "Try again" : "Connect",
        disabled: blocked,
        pending: false,
      };
    case "connected":
      return {
        label: "Add",
        disabled: !connection.models.some((model) => model.selected),
        pending: Boolean(connection.adding),
      };
    default:
      return undefined;
  }
}

function MethodFields({
  values,
  onValuesChange,
}: Pick<AddModelFormProps, "values" | "onValuesChange">) {
  const providerId = useId();
  const keyId = useId();
  const urlId = useId();
  const providers = methodProviders[values.method].filter(
    (provider) => !needsWorkspaceProvider({ ...values, provider }),
  );
  const showBaseUrl =
    values.method === "local_llm" || values.provider === "compatible";
  const changeProvider = (provider: ModelProvider) =>
    onValuesChange({
      ...values,
      provider,
      acceptedRisk: false,
      baseUrl: defaultBaseUrls[provider] ?? "",
    });
  return (
    <>
      <Tabs
        value={values.method}
        onValueChange={(value) => {
          const method = methods.find((item) => item.value === value)?.value;
          if (!method) return;
          const provider = methodProviders[method][0] ?? "openai";
          onValuesChange({
            ...values,
            method,
            provider,
            acceptedRisk: false,
            baseUrl: defaultBaseUrls[provider] ?? "",
          });
        }}
      >
        <TabsList className="w-full">
          {methods.map((method) => (
            <TabsTrigger key={method.value} value={method.value}>
              {method.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Field>
        <FieldLabel htmlFor={providerId}>Provider</FieldLabel>
        {/* Discard the old menu's initial selection. When an item disappears,
            Select can otherwise silently reinstate the initial provider. */}
        <Select
          key={values.workspace ? "workspace" : "personal"}
          items={providers.map((provider) => ({
            value: provider,
            label: providerLabels[provider],
          }))}
          value={needsWorkspaceProvider(values) ? null : values.provider}
          onValueChange={(value) => {
            const provider = providers.find((item) => item === value);
            if (provider) changeProvider(provider);
          }}
        >
          <SelectTrigger id={providerId} className="w-full">
            <SelectValue placeholder="Select provider" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {providers.map((provider) => (
                <SelectItem key={provider} value={provider}>
                  {providerLabels[provider]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      {showBaseUrl && (
        <Field>
          <FieldLabel htmlFor={urlId}>Base URL</FieldLabel>
          <Input
            id={urlId}
            type="url"
            required
            placeholder="https://api.example.com/v1"
            value={values.baseUrl}
            onChange={(event) =>
              onValuesChange({ ...values, baseUrl: event.target.value })
            }
          />
        </Field>
      )}
      {values.method !== "subscription" && (
        <Field>
          <FieldLabel htmlFor={keyId}>
            {values.method === "local_llm" ? "API key (optional)" : "API key"}
          </FieldLabel>
          <Input
            id={keyId}
            type="password"
            autoComplete="off"
            required={values.method === "api_key"}
            value={values.apiKey}
            onChange={(event) =>
              onValuesChange({ ...values, apiKey: event.target.value })
            }
          />
        </Field>
      )}
    </>
  );
}

function WorkspaceCheckbox({
  checked,
  locked,
  onCheckedChange,
}: {
  checked: boolean;
  /** Checked and fixed, as on the first-run screen. */
  locked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <Field orientation="horizontal" data-disabled={locked || undefined}>
      <Checkbox
        id={id}
        checked={checked}
        disabled={locked}
        onCheckedChange={onCheckedChange}
      />
      <FieldLabel htmlFor={id} className="font-normal">
        Use as a workspace model
      </FieldLabel>
    </Field>
  );
}

const subscriptionRiskMessages: Record<SubscriptionProvider, string> = {
  chatgpt:
    "OpenAI's terms don't allow sharing an account with other people. OpenAI may restrict this account, and you're responsible for connecting it.",
  claude:
    "Anthropic doesn't allow this use of a Claude subscription. Anthropic may restrict this account, and you're responsible for connecting it.",
};

/** Shared notice for subscription connections that require consent (12-22). */
function SubscriptionRisk({
  provider,
  checked,
  onCheckedChange,
}: {
  provider: SubscriptionProvider;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <>
      <Alert>
        <CircleAlertIcon />
        <AlertTitle>{subscriptionRiskMessages[provider]}</AlertTitle>
      </Alert>
      <Field orientation="horizontal">
        <Checkbox id={id} checked={checked} onCheckedChange={onCheckedChange} />
        <FieldLabel htmlFor={id} className="font-normal">
          I understand and accept this responsibility.
        </FieldLabel>
      </Field>
    </>
  );
}

/** This connection belongs to the current member, not to the workspace server. */
export function PersonalPlanConsent({
  onCancel,
  onConnect,
}: {
  onCancel: () => void;
  onConnect: () => void;
}) {
  const [accepted, setAccepted] = useState(false);
  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Sign in with ChatGPT</DialogTitle>
        <DialogDescription>
          Use your ChatGPT plan with the Work System harness on this device.
          Only you can use this connection. It isn't shared with your workspace.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <SubscriptionRisk
          provider="chatgpt"
          checked={accepted}
          onCheckedChange={setAccepted}
        />
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={!accepted}
          onClick={() => {
            if (accepted) onConnect();
          }}
        >
          Connect
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function AccountItem({
  account,
  harness,
}: {
  account: ModelAccount;
  /** The local harness the account is signed in to. */
  harness: string;
}) {
  const details = [account.plan, `Signed in to ${harness}`]
    .filter(Boolean)
    .join(" · ");
  return (
    <Item variant="outline" size="sm">
      <ItemMedia variant="icon">
        <CircleUserRoundIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{account.email}</ItemTitle>
        <ItemDescription>{details}</ItemDescription>
      </ItemContent>
    </Item>
  );
}

function Waiting({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner />
      {children}
    </p>
  );
}

export type ServerSignInState =
  | { state: "connecting"; retrying?: boolean }
  | { state: "device_code"; url?: string; code?: string }
  | { state: "failed"; message: string }
  | { state: "connected"; account?: ModelAccount };

/**
 * Sign in to ChatGPT on the server: the one-time code of the server's Codex (12-14).
 * The Add model form and Sign in again use it.
 */
function ServerSignIn({
  connection,
  onCopy,
  onRetry,
  signedIn,
}: {
  connection: ServerSignInState | AddModelConnection;
  onCopy?: (text: string) => void;
  onRetry?: () => void;
  /** Shown under the signed-in Alert, such as the model list. */
  signedIn?: ReactNode;
}) {
  const waiting =
    connection.state === "connecting" || connection.state === "device_code";
  const url = connection.state === "device_code" ? connection.url : undefined;
  const code = connection.state === "device_code" ? connection.code : undefined;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">
          Sign in to ChatGPT on the server
        </h3>
        {connection.state !== "connected" && (
          <p className="text-sm text-muted-foreground">
            Sign in from any browser with this code. The server uses this
            ChatGPT plan for summaries, issue titles, and pull request
            descriptions.
          </p>
        )}
      </div>
      {connection.state === "connecting" && connection.retrying ? (
        <Button type="button" disabled>
          <Spinner data-icon="inline-start" />
          Start sign-in again
        </Button>
      ) : (
        waiting && <ChatGptDeviceCode url={url} code={code} onCopy={onCopy} />
      )}
      {connection.state === "failed" && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>{connection.message}</AlertTitle>
          <Button
            type="button"
            className="col-start-2 mt-2 h-auto min-h-8 max-w-full justify-self-start whitespace-normal"
            onClick={onRetry}
          >
            <RotateCwIcon aria-hidden data-icon="inline-start" />
            Start sign-in again
          </Button>
        </Alert>
      )}
      {connection.state === "connected" && connection.account && (
        <Alert>
          <CircleCheckIcon />
          <AlertTitle>
            {connection.account.plan
              ? `Signed in as ${connection.account.email} (${connection.account.plan})`
              : `Signed in as ${connection.account.email}`}
          </AlertTitle>
        </Alert>
      )}
      {connection.state === "connected" && signedIn}
    </div>
  );
}

export type SignInAgainState =
  /** Before the sign-in starts: the subscription notice and agreement (12-22, D-54). */
  | { state: "consent" }
  | { state: "connecting"; retrying?: boolean }
  | { state: "device_code"; url?: string; code?: string }
  | { state: "failed"; message: string }
  | {
      state: "done";
      account: ModelAccount;
      /** The account before, when the admin signed in to a different ChatGPT account. */
      previousEmail?: string;
      /** Aliases of models the new model list no longer has. They were turned off (12-16). */
      removedModels: string[];
    };

export interface SignInAgainDialogContentProps {
  connection: SignInAgainState;
  /** Identifies the workspace registration without displaying account credentials. */
  target?: { alias?: string; modelId: string };
  /** The viewer checked the agreement. Connect stays off until then (12-22). */
  acceptedRisk?: boolean;
  onAcceptedRiskChange?: (acceptedRisk: boolean) => void;
  /** Starts the sign-in after the agreement. */
  onConnect?: () => void;
  onCopy?: (text: string) => void;
  onRetry?: () => void;
  /** Cancel and closing cancel the sign-in (aiModel.cancelServerLogin). */
  onCancel?: () => void;
  onDone?: () => void;
}

/** Sign in again from a Models card of a signed-out workspace subscription (12-16). */
export function SignInAgainDialogContent({
  connection,
  target,
  acceptedRisk = false,
  onAcceptedRiskChange,
  onConnect,
  onCopy,
  onRetry,
  onCancel,
  onDone,
}: SignInAgainDialogContentProps) {
  const done = connection.state === "done";
  const consent = connection.state === "consent";
  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Sign in again</DialogTitle>
        {consent && (
          <DialogDescription className="wrap-anywhere">
            Workspace ChatGPT subscription
            {target?.alias && (
              <span className="block text-foreground">{target.alias}</span>
            )}
            {target?.modelId && target.modelId !== target.alias && (
              <span className="block font-mono text-xs break-all">
                {target.modelId}
              </span>
            )}
          </DialogDescription>
        )}
      </DialogHeader>
      <DialogBody>
        {connection.state === "consent" ? (
          <SubscriptionRisk
            provider="chatgpt"
            checked={acceptedRisk}
            onCheckedChange={(checked) => onAcceptedRiskChange?.(checked)}
          />
        ) : (
          <ServerSignIn
            connection={
              connection.state === "done"
                ? { state: "connected", account: connection.account }
                : connection
            }
            onCopy={onCopy}
            onRetry={onRetry}
            signedIn={
              connection.state === "done" && (
                <SignInChanges
                  previousEmail={connection.previousEmail}
                  removedModels={connection.removedModels}
                />
              )
            }
          />
        )}
      </DialogBody>
      <DialogFooter>
        {done ? (
          <Button onClick={onDone}>Done</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            {consent && (
              <Button
                variant={acceptedRisk ? "default" : "secondary"}
                disabled={!acceptedRisk}
                onClick={onConnect}
              >
                Connect
              </Button>
            )}
          </>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

function SignInChanges({
  previousEmail,
  removedModels,
}: {
  previousEmail?: string;
  removedModels: string[];
}) {
  if (!previousEmail && removedModels.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        The models and their usage are unchanged.
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {previousEmail && <li>{`The account changed from ${previousEmail}.`}</li>}
      {removedModels.length > 0 && (
        <li className="flex flex-col gap-1">
          <span>These models aren't in the new plan and were turned off:</span>
          <span className="text-muted-foreground">
            {removedModels.join(", ")}
          </span>
        </li>
      )}
    </ul>
  );
}

function ModelList({
  models,
  disabled,
  onModelsChange,
}: {
  models: ModelChoice[];
  disabled: boolean;
  onModelsChange: (models: ModelChoice[]) => void;
}) {
  const update = (modelId: string, change: Partial<ModelChoice>) =>
    onModelsChange(
      models.map((model) =>
        model.modelId === modelId ? { ...model, ...change } : model,
      ),
    );
  return (
    <FieldSet className="gap-2" disabled={disabled}>
      <div className="flex items-center justify-between text-sm font-medium">
        <span>Models</span>
        <span className="font-normal text-muted-foreground">Alias</span>
      </div>
      <ul className="flex max-h-72 flex-col overflow-y-auto rounded-lg border">
        {models.map((model) => (
          <ModelRow
            key={model.modelId}
            model={model}
            disabled={disabled}
            onChange={(change) => update(model.modelId, change)}
          />
        ))}
      </ul>
    </FieldSet>
  );
}

function ModelRow({
  model,
  disabled,
  onChange,
}: {
  model: ModelChoice;
  disabled: boolean;
  onChange: (change: Partial<ModelChoice>) => void;
}) {
  const id = useId();
  return (
    <li className="flex flex-col gap-1 border-b px-3 py-2 last:border-b-0">
      <div className="flex items-center gap-3">
        <Checkbox
          id={id}
          checked={model.selected}
          disabled={disabled}
          className="data-disabled:opacity-50"
          onCheckedChange={(selected) => onChange({ selected })}
        />
        <label htmlFor={id} className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium">
            {model.displayName}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {model.modelId}
          </span>
        </label>
        <Input
          aria-label={`Alias for ${model.displayName}`}
          aria-invalid={model.aliasError ? true : undefined}
          className="w-36"
          maxLength={40}
          disabled={disabled || !model.selected}
          value={model.alias}
          onChange={(event) => onChange({ alias: event.target.value })}
        />
      </div>
      {model.aliasError && <FieldError>{model.aliasError}</FieldError>}
    </li>
  );
}

export function ChatGptDeviceCode({
  url,
  code,
  onCopy,
}: {
  url?: string;
  code?: string;
  onCopy?: (text: string) => void;
}) {
  return (
    <>
      <ol className="flex flex-col gap-1 text-sm">
        <li>1. Open the sign-in page and sign in to ChatGPT.</li>
        <li>2. Enter this code.</li>
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        {code ? (
          <span className="select-all break-all font-mono text-2xl font-semibold tracking-widest">
            {code}
          </span>
        ) : (
          <Skeleton className="h-8 w-40" />
        )}
        <Button
          variant="ghost"
          size="sm"
          disabled={!code}
          onClick={() => code && onCopy?.(code)}
        >
          <CopyIcon />
          Copy code
        </Button>
      </div>
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          // The desktop app opens links with this name in the default browser.
          aria-label="Open ChatGPT sign-in"
          className={cn(buttonVariants({ variant: "outline" }), "self-start")}
        >
          <ExternalLinkIcon />
          Open sign-in page
        </a>
      ) : (
        <Button variant="outline" disabled className="self-start">
          <ExternalLinkIcon />
          Open sign-in page
        </Button>
      )}
      <Waiting>Waiting for sign-in...</Waiting>
    </>
  );
}
