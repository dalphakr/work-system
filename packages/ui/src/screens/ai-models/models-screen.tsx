import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@work-system/ui/components/ui/collapsible";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Switch } from "@work-system/ui/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@work-system/ui/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import type { ModelMethod } from "@work-system/ui/patterns/ai-model/add-model-form";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { LoadErrorEmpty } from "@work-system/ui/screens/structured-data/structured-data-states";
import {
  BoxIcon,
  Building2Icon,
  ChartLineIcon,
  ChevronDownIcon,
  ListOrderedIcon,
  PencilIcon,
  PlusIcon,
  RotateCwIcon,
  StarIcon,
  Trash2Icon,
  UserIcon,
} from "lucide-react";
import * as React from "react";
import {
  InlineEdit,
  ItemSkeletons,
  ScreenBody,
  ScreenSection,
} from "./screen-parts";

/** Why the server can't call a workspace model (v0.1 04, rule 12-16). */
export type AIModelAttentionReason =
  | "signed_out"
  | "credentials_rejected"
  | "usage_limit"
  | "unreachable"
  | "default_model_unavailable";

export type AIModelStatus =
  | { state: "ok" }
  | {
      state: "needs_attention";
      reason: AIModelAttentionReason;
      /** The sentence of rule 12-16, for example `Signed out of ChatGPT on the server.` */
      message: string;
    }
  /** A personal model added on another device. Its key is only on that device (rule 12-12). */
  | { state: "needs_credentials" };

/**
 * The workspace server's own Codex sign-in for a workspace subscription. The expanded card
 * shows it first, under Server sign-in.
 */
export type AIModelServerSignIn =
  | { state: "checking" }
  | { state: "check_failed" }
  | { state: "unavailable" }
  | { state: "signed_out" }
  /** A sign-in was started and not finished: Continue sign-in. */
  | { state: "pending" }
  | {
      state: "signed_in";
      /** The ChatGPT account. Without it the line reads `signed in to ChatGPT`. */
      email?: string;
      signingOut?: boolean;
      /** P-257: `Couldn't sign out of server Codex.` and the reason. */
      signOutError?: string;
    };

/** One model of an AI Model (rule 12-9). */
export interface AIModelModel {
  id: string;
  /** 1 to 40 characters. */
  alias: string;
  modelId: string;
  /** Reasoning efforts the model supports, for example `Low`, `Medium`, `High`. */
  efforts: ReadonlyArray<string>;
  enabled: boolean;
  /** The workspace default model for server tasks (rule 12-7). */
  isDefault?: boolean;
  /** The position in the workspace fallback order, from 1 (rule 12-23). */
  fallbackPosition?: number;
}

/** A line of the `Limit & usage` summary (rule 12-11). */
export interface AIModelLimit {
  /** For example `5-hour limit` or `Monthly limit`. */
  label: string;
  /** For example `42% used · Resets 3:10 PM` or `Not available`. */
  value: string;
}

/** The current viewer's permissions for this registration, before default/last-model restrictions. */
export interface AIModelPermissions {
  /** Edit aliases and enabled models. */
  canEdit: boolean;
  /** Credential changes and catalog refresh also require the connection to be available. */
  canManageConnection?: boolean;
  /** The registrant, or an Owner/Admin of a workspace model. */
  canRemove: boolean;
  /** Only the registrant can change scope. Subscriptions have a fixed scope (04, 12-3). */
  canChangeScope: boolean;
}

export interface AIModelEntry {
  id: string;
  /** For example `ChatGPT`, `OpenAI`, or `Ollama`. */
  provider: string;
  method: ModelMethod;
  /** The subscription account. */
  account?: { email: string; plan?: string };
  /** The last 4 characters of the API key. */
  keyLast4?: string;
  /** The Base URL of a local LLM or an OpenAI-compatible provider. */
  baseUrl?: string;
  /** Workspace models show the member who added it. */
  addedBy?: string;
  status: AIModelStatus;
  /** The highest use of a limit. From 80 the card shows `{n}% used` (rules 12-11, 12-17). */
  usagePercent?: number;
  models: ReadonlyArray<AIModelModel>;
  limits: ReadonlyArray<AIModelLimit>;
  /**
   * Without an override, personal models belong to the viewer. Workspace Owners/Admins
   * can edit and remove shared models. Pass permissions to grant the registrant's actions.
   */
  permissions?: AIModelPermissions;
  /** The last workspace model can't be removed or made personal (rule 12-6). */
  lastWorkspaceModel?: boolean;
  /** Workspace subscriptions only. Leave it out where the server sign-in isn't known. */
  serverSignIn?: AIModelServerSignIn;
}

export type ModelsScreenContent =
  | { state: "loading" }
  | { state: "error"; onRetry: () => void }
  | {
      state: "ready";
      personal: ReadonlyArray<AIModelEntry>;
      workspace: ReadonlyArray<AIModelEntry>;
    };

export interface ModelsScreenProps {
  size?: ThreadSize;
  /** Usually AgentsAppTabHeader. */
  header?: React.ReactNode;
  content: ModelsScreenContent;
  /** The viewer is an Owner or Admin: `Sign in again` and `Set as workspace default`. */
  canManageWorkspace?: boolean;
  /** Cards that start expanded. */
  defaultOpenIds?: ReadonlyArray<string>;
  /** Draws `Add model` in the empty Personal section (rules 12-2, 12-3). Leave it out while adding isn't possible. */
  onAddModel?: () => void;
  /**
   * Opens FallbackOrderDialogContent (rule 12-23). The `Fallback order` button shows
   * beside the Workspace title when the viewer can manage the workspace and this is set.
   */
  onOpenFallbackOrder?: () => void;
  onSignInAgain?: (aiModelId: string) => void;
  /** Try again after the server sign-in couldn't be checked. */
  onCheckServerSignIn?: (aiModelId: string) => void;
  /** Called after the member confirms `Sign out of server Codex?`. */
  onSignOutServer?: (aiModelId: string) => void;
  onEnterKey?: (aiModelId: string) => void;
  onAliasChange?: (aiModelId: string, modelId: string, alias: string) => void;
  onModelEnabledChange?: (
    aiModelId: string,
    modelId: string,
    enabled: boolean,
  ) => void;
  onSetWorkspaceDefault?: (aiModelId: string, modelId: string) => void;
  onEdit?: (aiModelId: string) => void;
  onRefreshModels?: (aiModelId: string) => void;
  onViewUsage?: (aiModelId: string) => void;
  onUseAsWorkspaceModel?: (aiModelId: string) => void;
  onMakePersonal?: (aiModelId: string) => void;
  onRemove?: (aiModelId: string) => void;
  className?: string;
}

const methodLabels: Record<ModelMethod, string> = {
  subscription: "Subscription",
  api_key: "API key",
  local_llm: "Local LLM",
};

const lastWorkspaceModelMessage =
  "A workspace needs at least one workspace model.";
const defaultModelMessage = "Choose another workspace default first.";

/**
 * The Models screen of the AI Models & Agents app: personal and workspace AI Models,
 * each a card that expands to its models and limits (v0.1 04, 화면). Figma has no design for it yet.
 */
export function ModelsScreen({
  size = "standard",
  header,
  content,
  canManageWorkspace = false,
  defaultOpenIds = [],
  onAddModel,
  onOpenFallbackOrder,
  className,
  ...handlers
}: ModelsScreenProps) {
  const firstRecovery =
    content.state === "ready"
      ? content.workspace.find(
          (model) => model.status.state === "needs_attention",
        )?.id
      : undefined;
  const cards = (models: ReadonlyArray<AIModelEntry>, scope: AIModelScope) =>
    models.map((model) => (
      <AIModelCard
        key={model.id}
        model={model}
        attentionTarget={model.id === firstRecovery}
        scope={scope}
        canManageWorkspace={canManageWorkspace}
        defaultOpen={defaultOpenIds.includes(model.id)}
        {...handlers}
      />
    ));

  return (
    <div
      data-slot="models-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      {content.state === "error" ? (
        <LoadErrorEmpty
          message="Couldn't load models."
          onRetry={content.onRetry}
        />
      ) : (
        <ScreenBody size={size}>
          {content.state === "loading" && <ItemSkeletons count={2} />}
          {content.state === "ready" && (
            <>
              <ScreenSection title="Personal">
                {content.personal.length > 0 ? (
                  <div className="flex flex-col gap-3">
                    {cards(content.personal, "personal")}
                  </div>
                ) : (
                  <Empty className="border">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <BoxIcon />
                      </EmptyMedia>
                      <EmptyTitle>No personal models yet</EmptyTitle>
                    </EmptyHeader>
                    {onAddModel && (
                      <EmptyContent>
                        <Button
                          variant={firstRecovery ? "ghost" : "default"}
                          onClick={onAddModel}
                        >
                          <PlusIcon data-icon="inline-start" />
                          {firstRecovery ? "Add personal model" : "Add model"}
                        </Button>
                      </EmptyContent>
                    )}
                  </Empty>
                )}
              </ScreenSection>
              <ScreenSection
                title="Workspace"
                actions={
                  canManageWorkspace &&
                  onOpenFallbackOrder && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={onOpenFallbackOrder}
                    >
                      <ListOrderedIcon data-icon="inline-start" />
                      Fallback order
                    </Button>
                  )
                }
              >
                <div className="flex flex-col gap-3">
                  {cards(content.workspace, "workspace")}
                </div>
              </ScreenSection>
            </>
          )}
        </ScreenBody>
      )}
    </div>
  );
}

type AIModelScope = "personal" | "workspace";

type AIModelCardHandlers = Omit<
  ModelsScreenProps,
  | "size"
  | "header"
  | "content"
  | "canManageWorkspace"
  | "defaultOpenIds"
  | "onAddModel"
  | "onOpenFallbackOrder"
  | "className"
>;

function credentialLine(model: AIModelEntry) {
  const parts = [
    model.account &&
      [model.account.email, model.account.plan].filter(Boolean).join(" · "),
    model.keyLast4 && `Key ending in ${model.keyLast4}`,
    model.baseUrl,
    model.addedBy && `Added by ${model.addedBy}`,
  ];
  return parts.filter(Boolean).join(" · ");
}

/** A disabled menu item stays reachable by pointer and arrow keys to explain the restriction. */
function ModelMenuAction({
  reason,
  variant,
  onClick,
  icon,
  children,
}: {
  reason?: string;
  icon: React.ReactNode;
  variant?: "destructive";
  onClick: () => void;
  children: string;
}) {
  const item = (
    <ContextMenuItem
      variant={variant}
      disabled={Boolean(reason)}
      className="data-disabled:pointer-events-auto"
      onClick={onClick}
    >
      {icon}
      {children}
    </ContextMenuItem>
  );
  if (!reason) return item;
  return (
    <Tooltip>
      <TooltipTrigger render={item} />
      <TooltipContent side="right">{reason}</TooltipContent>
    </Tooltip>
  );
}

// One AI Model: provider, method, credentials, and state. It expands to its models and limits.
function AIModelCard({
  attentionTarget,
  model,
  scope,
  canManageWorkspace,
  defaultOpen,
  onSignInAgain,
  onCheckServerSignIn,
  onSignOutServer,
  onEnterKey,
  onAliasChange,
  onModelEnabledChange,
  onSetWorkspaceDefault,
  onEdit,
  onRefreshModels,
  onViewUsage,
  onUseAsWorkspaceModel,
  onMakePersonal,
  onRemove,
}: AIModelCardHandlers & {
  attentionTarget: boolean;
  model: AIModelEntry;
  scope: AIModelScope;
  canManageWorkspace: boolean;
  defaultOpen: boolean;
}) {
  const { status } = model;
  const card = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (attentionTarget) card.current?.scrollIntoView?.({ block: "nearest" });
  }, [attentionTarget]);
  const primary =
    model.models.find((item) => item.isDefault) ?? model.models[0];
  const target = primary?.alias || primary?.modelId || model.provider;
  const isWorkspace = scope === "workspace";
  const isSubscription = model.method === "subscription";
  const canManage = !isWorkspace || canManageWorkspace;
  const { canEdit, canRemove, canChangeScope } = model.permissions ?? {
    canEdit: canManage,
    canRemove: canManage,
    canChangeScope: !isWorkspace,
  };
  const canManageConnection =
    canEdit && model.permissions?.canManageConnection !== false;
  const showScopeAction = canChangeScope && !isSubscription;
  // A refresh may remove the default row. The registration is still the workspace default.
  const hasDefault =
    isWorkspace &&
    (model.models.some((item) => item.isDefault) ||
      (status.state === "needs_attention" &&
        status.reason === "default_model_unavailable"));
  const scopeOrRemovalReason = hasDefault
    ? defaultModelMessage
    : model.lastWorkspaceModel
      ? lastWorkspaceModelMessage
      : undefined;
  const changeScope = isWorkspace ? onMakePersonal : onUseAsWorkspaceModel;
  const showUsage =
    model.usagePercent !== undefined && model.usagePercent >= 80;
  // The member who added a workspace subscription, an Owner, or an Admin signs the server in
  // again (04 12-16, P-148). The connection must be available.
  const reconnect =
    isWorkspace &&
    status.state === "needs_attention" &&
    status.reason !== "usage_limit" &&
    status.reason !== "default_model_unavailable";
  const headerSignIn =
    status.state === "needs_attention" &&
    status.reason === "signed_out" &&
    isWorkspace &&
    isSubscription &&
    canManageConnection;

  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div
            ref={card}
            data-slot="ai-model-card"
            className={cn(
              "rounded-lg border",
              attentionTarget && "bg-muted/50",
            )}
          />
        }
      >
        <Collapsible defaultOpen={defaultOpen}>
          <Item className="items-start">
            <ItemMedia variant="icon">
              <BoxIcon />
            </ItemMedia>
            <ItemContent className="basis-48">
              <ItemTitle>
                {model.provider}
                <Badge variant="secondary">{methodLabels[model.method]}</Badge>
              </ItemTitle>
              <ItemDescription className="line-clamp-1">
                {credentialLine(model)}
              </ItemDescription>
              {isWorkspace && status.state === "needs_attention" && primary && (
                <div className="text-sm wrap-anywhere">
                  {target}
                  <div className="font-mono text-xs break-all text-muted-foreground">
                    {primary.modelId}
                  </div>
                </div>
              )}
              {status.state === "needs_attention" && (
                <ItemDescription className="line-clamp-none text-destructive wrap-anywhere">
                  {status.message}
                  {reconnect &&
                    !canManageConnection &&
                    " Ask a workspace admin to reconnect it."}
                </ItemDescription>
              )}
            </ItemContent>
            <ItemActions className="flex-wrap justify-end">
              {status.state === "needs_attention" && (
                <Badge variant="destructive">Needs attention</Badge>
              )}
              {showUsage && (
                <Badge variant="amber">{model.usagePercent}% used</Badge>
              )}
              {reconnect && canManageConnection && !headerSignIn && onEdit && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Edit ${target}`}
                  onClick={() => onEdit(model.id)}
                >
                  Edit
                </Button>
              )}
              {headerSignIn && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onSignInAgain?.(model.id)}
                >
                  Sign in again
                </Button>
              )}
              {status.state === "needs_credentials" && (
                <>
                  <span className="text-xs text-muted-foreground">
                    Needs credentials on this device
                  </span>
                  {canManageConnection && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onEnterKey?.(model.id)}
                    >
                      Enter key
                    </Button>
                  )}
                </>
              )}
              <CollapsibleTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Models of ${model.provider}`}
                    className="group/model-toggle"
                  />
                }
              >
                <ChevronDownIcon className="transition-transform group-aria-expanded/model-toggle:rotate-180" />
              </CollapsibleTrigger>
            </ItemActions>
          </Item>
          <CollapsibleContent>
            <div className="flex flex-col gap-4 border-t p-3">
              {isWorkspace && isSubscription && model.serverSignIn && (
                <ServerSignIn
                  model={model}
                  serverSignIn={model.serverSignIn}
                  canManage={canManageConnection}
                  showSignIn={!headerSignIn}
                  onSignInAgain={onSignInAgain}
                  onCheckServerSignIn={onCheckServerSignIn}
                  onSignOutServer={onSignOutServer}
                />
              )}
              <ModelTable
                model={model}
                canEdit={canEdit}
                canSetDefault={isWorkspace && canManageWorkspace}
                onAliasChange={onAliasChange}
                onModelEnabledChange={onModelEnabledChange}
                onSetWorkspaceDefault={onSetWorkspaceDefault}
              />
              <div className="flex flex-col gap-1 text-sm">
                <span className="text-xs font-medium text-muted-foreground">
                  Limit & usage
                </span>
                {model.limits.map((limit) => (
                  <div key={limit.label} className="flex gap-4">
                    <span className="w-32 shrink-0 text-muted-foreground">
                      {limit.label}
                    </span>
                    <span className="min-w-0">{limit.value}</span>
                  </div>
                ))}
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-60">
        {canManageConnection && (
          <ContextMenuItem onClick={() => onEdit?.(model.id)}>
            <PencilIcon aria-hidden />
            Edit
          </ContextMenuItem>
        )}
        {canManageConnection && (
          <ContextMenuItem onClick={() => onRefreshModels?.(model.id)}>
            <RotateCwIcon aria-hidden />
            Refresh models
          </ContextMenuItem>
        )}
        <ContextMenuItem onClick={() => onViewUsage?.(model.id)}>
          <ChartLineIcon aria-hidden />
          View usage
        </ContextMenuItem>
        {showScopeAction && (
          <ModelMenuAction
            icon={
              isWorkspace ? (
                <UserIcon aria-hidden />
              ) : (
                <Building2Icon aria-hidden />
              )
            }
            reason={scopeOrRemovalReason}
            onClick={() => changeScope?.(model.id)}
          >
            {isWorkspace ? "Make personal" : "Use as a workspace model"}
          </ModelMenuAction>
        )}
        {canRemove && (
          <>
            <ContextMenuSeparator />
            <ModelMenuAction
              variant="destructive"
              icon={<Trash2Icon aria-hidden />}
              reason={scopeOrRemovalReason}
              onClick={() => onRemove?.(model.id)}
            >
              Remove
            </ModelMenuAction>
          </>
        )}
        {model.lastWorkspaceModel && (canRemove || showScopeAction) && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            {lastWorkspaceModelMessage}
          </p>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

// The server's Codex sign-in of a workspace subscription: one line and its action.
function ServerSignIn({
  model,
  serverSignIn,
  canManage,
  showSignIn,
  onSignInAgain,
  onCheckServerSignIn,
  onSignOutServer,
}: Pick<
  AIModelCardHandlers,
  "onSignInAgain" | "onCheckServerSignIn" | "onSignOutServer"
> & {
  model: AIModelEntry;
  serverSignIn: AIModelServerSignIn;
  /** The member who added the subscription, an Owner, or an Admin signs the server in and out. */
  canManage: boolean;
  /** False while the card header already shows Sign in again. */
  showSignIn: boolean;
}) {
  const [confirming, setConfirming] = React.useState(false);
  let line: React.ReactNode;
  let action: React.ReactNode = null;
  switch (serverSignIn.state) {
    case "checking":
      line = (
        <span className="flex items-center gap-2 text-muted-foreground">
          <Spinner />
          Checking server sign-in…
        </span>
      );
      break;
    case "check_failed":
      line = (
        <span className="text-muted-foreground">
          Couldn't check server sign-in.
        </span>
      );
      action = (
        <Button
          variant="outline"
          size="sm"
          onClick={() => onCheckServerSignIn?.(model.id)}
        >
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      );
      break;
    case "unavailable":
      line = (
        <span className="text-muted-foreground">
          Codex is unavailable on the workspace server.
        </span>
      );
      break;
    case "signed_out":
      line = "Server Codex is signed out.";
      if (canManage && showSignIn) {
        action = (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onSignInAgain?.(model.id)}
          >
            Sign in again
          </Button>
        );
      }
      break;
    case "pending":
      line = "Sign-in on the server isn't finished.";
      if (canManage) {
        action = (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onSignInAgain?.(model.id)}
          >
            Continue sign-in
          </Button>
        );
      }
      break;
    case "signed_in":
      line = serverSignIn.email
        ? `Server Codex is signed in as ${serverSignIn.email}.`
        : "Server Codex is signed in to ChatGPT.";
      if (canManage) {
        action = (
          <Button
            variant="outline"
            size="sm"
            disabled={serverSignIn.signingOut}
            onClick={() => setConfirming(true)}
          >
            {serverSignIn.signingOut && <Spinner data-icon="inline-start" />}
            {serverSignIn.signingOut
              ? "Signing out…"
              : "Sign out of server Codex"}
          </Button>
        );
      }
      break;
  }
  return (
    <div data-slot="server-sign-in" className="flex flex-col gap-1 text-sm">
      <span className="text-xs font-medium text-muted-foreground">
        Server sign-in
      </span>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span role="status" className="min-w-0 flex-1 wrap-anywhere">
          {line}
        </span>
        {action}
      </div>
      {serverSignIn.state === "signed_in" && serverSignIn.signOutError && (
        <p role="alert" className="text-destructive wrap-anywhere">
          {serverSignIn.signOutError}
        </p>
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out of server Codex?</AlertDialogTitle>
            <AlertDialogDescription>
              The server can't use {model.provider} models until the member who
              added it, an Owner, or an Admin signs in again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirming(false);
                onSignOutServer?.(model.id);
              }}
            >
              Sign out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ModelTable({
  model,
  canEdit,
  canSetDefault,
  onAliasChange,
  onModelEnabledChange,
  onSetWorkspaceDefault,
}: Pick<
  AIModelCardHandlers,
  "onAliasChange" | "onModelEnabledChange" | "onSetWorkspaceDefault"
> & {
  model: AIModelEntry;
  canEdit: boolean;
  canSetDefault: boolean;
}) {
  // Below 28rem the Model ID and Reasoning effort columns move under the alias, so the
  // Use switch stays in view in a 480 tab instead of behind a horizontal scroll.
  return (
    <div className="@container/model-table">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Alias</TableHead>
            <TableHead className="hidden @md/model-table:table-cell">
              Model ID
            </TableHead>
            <TableHead className="hidden whitespace-normal @md/model-table:table-cell">
              Reasoning effort
            </TableHead>
            <TableHead className="text-right">Use</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {model.models.map((item) => {
            const useSwitch = (
              <Switch
                aria-label={`Use ${item.alias}`}
                checked={item.enabled}
                disabled={!canEdit || item.isDefault}
                onCheckedChange={(enabled) =>
                  onModelEnabledChange?.(model.id, item.id, enabled)
                }
              />
            );
            const cells = (
              <>
                <TableCell className="whitespace-normal">
                  <div className="flex flex-wrap items-center gap-2">
                    {canEdit ? (
                      <InlineEdit
                        label="Alias"
                        value={item.alias}
                        maxLength={40}
                        onValueChange={(alias) =>
                          onAliasChange?.(model.id, item.id, alias)
                        }
                      />
                    ) : (
                      <span>{item.alias}</span>
                    )}
                    {item.isDefault && <Badge variant="outline">Default</Badge>}
                    {item.fallbackPosition !== undefined && (
                      <Badge variant="outline">
                        Fallback {item.fallbackPosition}
                      </Badge>
                    )}
                  </div>
                  <div className="text-muted-foreground @md/model-table:hidden">
                    <div className="font-mono text-xs wrap-anywhere">
                      {item.modelId}
                    </div>
                    {item.efforts.length > 0 && (
                      <div className="text-xs">{item.efforts.join(", ")}</div>
                    )}
                  </div>
                </TableCell>
                <TableCell className="hidden font-mono text-xs text-muted-foreground @md/model-table:table-cell">
                  {item.modelId}
                </TableCell>
                <TableCell className="hidden whitespace-normal text-muted-foreground @md/model-table:table-cell">
                  {item.efforts.join(", ")}
                </TableCell>
                <TableCell className="text-right">
                  {item.isDefault ? (
                    <Tooltip>
                      <TooltipTrigger render={useSwitch} tabIndex={0} />
                      <TooltipContent>{defaultModelMessage}</TooltipContent>
                    </Tooltip>
                  ) : (
                    useSwitch
                  )}
                </TableCell>
              </>
            );
            if (!canSetDefault || !item.enabled) {
              return <TableRow key={item.id}>{cells}</TableRow>;
            }
            return (
              <ContextMenu key={item.id}>
                <ContextMenuTrigger render={<TableRow />}>
                  {cells}
                </ContextMenuTrigger>
                <ContextMenuContent className="w-60">
                  <ContextMenuItem
                    disabled={item.isDefault}
                    onClick={() => onSetWorkspaceDefault?.(model.id, item.id)}
                  >
                    <StarIcon aria-hidden />
                    Set as workspace default
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
