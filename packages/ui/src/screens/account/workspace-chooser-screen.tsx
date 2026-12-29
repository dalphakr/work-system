import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
} from "@work-system/ui/components/ui/item";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { WorkspaceAvatar } from "@work-system/ui/patterns/account/workspace-menu";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import {
  CheckIcon,
  ChevronLeftIcon,
  EllipsisIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { AuthCard, AuthScreen } from "./auth-layout";

export interface WorkspaceChooserRow {
  key: string;
  workspaceName: string;
  email: string;
  serverAddress: string;
  signedIn: boolean;
  current?: boolean;
  opening?: boolean;
  failure?: string;
  /** Offer the same action as opening the row, next to the failure. */
  retryable?: boolean;
}

export interface WorkspaceChooserScreenProps {
  rows: WorkspaceChooserRow[];
  problem?: string;
  listFailed?: boolean;
  onRetryList?: () => void;
  server?: { state: "failed"; reason: string };
  onRetryServer?: () => void;
  onOpenServerLog?: () => void;
  retrying?: "list" | "server";
  onSelect: (key: string) => void;
  onUpdateAddress: (key: string) => void;
  onRemove: (key: string) => void;
  onAdd: () => void;
  onOpenThisMac?: () => void;
  onBack?: () => void;
  /** Keep controls locked if a list refresh drops the opening row. */
  busy?: boolean;
}

export function RegistrationAlerts({
  server,
  onRetryServer,
  onOpenServerLog,
  problem,
  listFailed,
  onRetryList,
  retrying,
  busy,
}: Pick<
  WorkspaceChooserScreenProps,
  | "server"
  | "onRetryServer"
  | "onOpenServerLog"
  | "problem"
  | "listFailed"
  | "onRetryList"
  | "retrying"
  | "busy"
>) {
  return (
    <>
      {server && (
        <Alert
          variant="destructive"
          aria-label="Built-in server"
          className="mb-3"
        >
          <AlertTitle>Server status: Error</AlertTitle>
          <AlertDescription className="wrap-anywhere">
            {server.reason}
          </AlertDescription>
          <div className="mt-2 flex flex-wrap gap-2 text-foreground">
            <RetryButton
              size="xs"
              disabled={busy}
              pending={retrying === "server"}
              onClick={onRetryServer}
            />
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={onOpenServerLog}
            >
              View server log
            </Button>
          </div>
        </Alert>
      )}
      {problem && (
        <Alert variant="destructive" className="mb-3 wrap-anywhere">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      {listFailed && (
        <Alert variant="destructive" className="mb-3">
          <AlertTitle>Couldn't load saved workspaces.</AlertTitle>
          <div className="mt-2 flex flex-wrap gap-2 text-foreground">
            <RetryButton
              size="xs"
              disabled={busy}
              pending={retrying === "list"}
              onClick={onRetryList}
            />
          </div>
        </Alert>
      )}
    </>
  );
}

function SavedRow({
  row,
  disabled,
  onSelect,
  onUpdateAddress,
  onRemove,
}: {
  row: WorkspaceChooserRow;
  disabled: boolean;
} & Pick<
  WorkspaceChooserScreenProps,
  "onSelect" | "onUpdateAddress" | "onRemove"
>) {
  const failureId = useId();
  const label = useRef<HTMLSpanElement>(null);
  const [showName, setShowName] = useState(false);
  return (
    <Item
      role="listitem"
      variant="outline"
      size="sm"
      className="relative flex-nowrap"
    >
      <ItemMedia>
        {row.opening ? (
          <span className="flex size-8 items-center justify-center">
            <Spinner aria-hidden />
          </span>
        ) : (
          <WorkspaceAvatar name={row.workspaceName} />
        )}
      </ItemMedia>
      <ItemContent>
        <Tooltip
          open={!disabled && showName}
          onOpenChange={(open) => {
            const name = label.current;
            setShowName(
              open && name !== null && name.scrollHeight > name.clientHeight,
            );
          }}
        >
          <TooltipTrigger
            render={
              <button
                type="button"
                disabled={disabled}
                aria-busy={row.opening || undefined}
                aria-describedby={row.failure ? failureId : undefined}
                onClick={() => onSelect(row.key)}
                className="flex min-w-0 flex-col gap-1 text-left outline-none after:absolute after:inset-0 after:rounded-lg enabled:hover:after:bg-muted/30 focus-visible:after:ring-2 focus-visible:after:ring-ring"
              />
            }
          >
            <span className="flex w-full items-start gap-1 text-sm font-medium">
              <span ref={label} className="min-w-0 line-clamp-2 wrap-anywhere">
                {row.workspaceName}
              </span>
              {row.current && (
                <CheckIcon
                  className="size-4 shrink-0"
                  aria-label="Current workspace"
                />
              )}
            </span>
            <span className="flex w-full flex-wrap items-center gap-1 text-xs text-muted-foreground">
              <span className="min-w-0 wrap-anywhere">{row.email}</span>
              {!row.signedIn && <Badge variant="outline">Signed out</Badge>}
            </span>
            <span className="w-full font-mono text-xs break-all text-muted-foreground">
              {row.serverAddress}
            </span>
          </TooltipTrigger>
          <TooltipContent className="wrap-anywhere">
            {row.workspaceName}
          </TooltipContent>
        </Tooltip>
        {row.failure && (
          <span
            role="alert"
            id={failureId}
            className="wrap-anywhere text-xs text-destructive"
          >
            {row.failure}
          </span>
        )}
        {row.failure && row.retryable && (
          <RetryButton
            size="sm"
            className="relative z-1 self-start"
            disabled={disabled}
            aria-describedby={failureId}
            onClick={() => onSelect(row.key)}
          />
        )}
      </ItemContent>
      <ItemActions className="relative shrink-0">
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled}
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`More options for ${row.workspaceName}, ${row.email}`}
              />
            }
          >
            <EllipsisIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto">
            <DropdownMenuItem
              disabled={disabled}
              onClick={() => onUpdateAddress(row.key)}
            >
              <PencilIcon />
              Update server address
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={disabled}
              variant="destructive"
              onClick={() => onRemove(row.key)}
            >
              <Trash2Icon />
              Remove from this app
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ItemActions>
    </Item>
  );
}

export function WorkspaceChooserScreen(props: WorkspaceChooserScreenProps) {
  const { rows, onAdd, onBack, onOpenThisMac } = props;
  const opening = rows.find((row) => row.opening);
  const disabled = !!(opening || props.busy || props.retrying);
  return (
    <AuthScreen
      start={
        onBack && (
          <Button variant="ghost" disabled={disabled} onClick={onBack}>
            <ChevronLeftIcon data-icon="inline-start" />
            Back
          </Button>
        )
      }
    >
      <AuthCard title="Choose a workspace">
        <RegistrationAlerts {...props} busy={disabled} />
        <nav aria-label="Saved workspaces">
          <ItemGroup className="has-data-[size=sm]:gap-2">
            {rows.map((row) => (
              <SavedRow
                key={row.key}
                row={row}
                disabled={disabled}
                onSelect={props.onSelect}
                onUpdateAddress={props.onUpdateAddress}
                onRemove={props.onRemove}
              />
            ))}
          </ItemGroup>
        </nav>
        {opening && (
          <p role="status" className="sr-only">
            Opening {opening.workspaceName}…
          </p>
        )}
        <div className="mt-4 flex flex-col gap-2">
          <Button
            variant="outline"
            className="w-full"
            disabled={disabled}
            onClick={onAdd}
          >
            <PlusIcon data-icon="inline-start" />
            Add a workspace
          </Button>
          {onOpenThisMac && (
            <Button
              variant="ghost"
              className="w-full"
              disabled={disabled}
              onClick={onOpenThisMac}
            >
              Open this Mac's workspace
            </Button>
          )}
        </div>
      </AuthCard>
    </AuthScreen>
  );
}
