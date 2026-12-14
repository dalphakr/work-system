import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { useId } from "react";

export type PermissionScope = "turn" | "session";
const scopeLabels = { turn: "This run", session: "This session" };
const allScopes: readonly PermissionScope[] = ["turn", "session"];
export type AgentPermission = {
  /** Required limits bound to this grant, for example excluded paths. */ constraints?: readonly string[];
} & (
  | { id: string; kind: "network" }
  | { id: string; kind: "read" | "write"; path: string }
  | { id: string; kind: "other"; label: string }
);

export function permissionLabel(permission: AgentPermission): string {
  switch (permission.kind) {
    case "network":
      return "All network access";
    case "read":
      return `Read ${permission.path}`;
    case "write":
      return `Write ${permission.path}`;
    case "other":
      return permission.label;
  }
}

export interface PermissionGrant {
  permissionIds: readonly string[];
  scope: PermissionScope;
  strictAutoReview?: boolean;
}

export interface PermissionRequestFields {
  permissions: readonly AgentPermission[];
  /** Durations the harness accepts, in display order. An empty list permits no grant. */
  scopes?: readonly PermissionScope[];
  /** Used until the member selects a duration. Defaults to This run when offered. */
  defaultScope?: PermissionScope;
  offerStrictAutoReview?: boolean;
}

export interface PermissionGrantsProps extends PermissionRequestFields {
  grant?: PermissionGrant;
  onChange?: (grant: PermissionGrant) => void;
}

/** Resolve both the displayed grant and the response against the latest request. */
export function resolvePermissionGrant(
  {
    permissions,
    scopes = allScopes,
    defaultScope = "turn",
    offerStrictAutoReview,
  }: PermissionRequestFields,
  selection?: PermissionGrant,
): PermissionGrant | undefined {
  const scope =
    [selection?.scope, defaultScope].find(
      (candidate) => candidate !== undefined && scopes.includes(candidate),
    ) ?? scopes[0];
  if (!scope) return undefined;
  const selectedIds = selection && new Set(selection.permissionIds);
  return {
    scope,
    permissionIds: permissions
      .filter(({ id }) => !selectedIds || selectedIds.has(id))
      .map(({ id }) => id),
    ...(offerStrictAutoReview &&
      selection?.strictAutoReview !== undefined && {
        strictAutoReview: selection.strictAutoReview,
      }),
  };
}

export function PermissionGrants(props: PermissionGrantsProps) {
  const {
    permissions,
    scopes = allScopes,
    offerStrictAutoReview,
    onChange,
  } = props;
  const grant = resolvePermissionGrant(props, props.grant);
  const groupId = useId();
  const hasNetwork =
    grant &&
    permissions.some(
      (p) => p.kind === "network" && grant.permissionIds.includes(p.id),
    );
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <fieldset className="flex min-w-0 flex-col gap-1.5">
        <legend className="mb-1 font-medium">Permissions</legend>
        {permissions.map((permission) => (
          <div
            key={permission.id}
            className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1"
          >
            {onChange && grant && (
              <Checkbox
                id={groupId + permission.id}
                className="mt-0.5"
                checked={grant.permissionIds.includes(permission.id)}
                onCheckedChange={(checked) =>
                  onChange({
                    ...grant,
                    permissionIds: checked
                      ? [...grant.permissionIds, permission.id]
                      : grant.permissionIds.filter(
                          (id) => id !== permission.id,
                        ),
                  })
                }
              />
            )}
            {onChange && grant ? (
              <label
                htmlFor={groupId + permission.id}
                className="min-w-0 wrap-anywhere"
              >
                {permissionLabel(permission)}
              </label>
            ) : (
              <span className="min-w-0 wrap-anywhere">
                {permissionLabel(permission)}
              </span>
            )}
            {permission.constraints?.length ? (
              <ul className="w-full list-inside list-disc pl-6 text-xs text-muted-foreground">
                {permission.constraints.map((limit) => (
                  <li key={limit} className="wrap-anywhere">
                    {limit}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ))}
      </fieldset>
      {onChange && grant && (
        <div className="flex flex-col gap-1.5">
          <span id={groupId} className="font-medium">
            Duration
          </span>
          <RadioGroup
            value={grant.scope}
            onValueChange={(value) => {
              const scope = scopes.find((candidate) => candidate === value);
              if (scope) onChange({ ...grant, scope });
            }}
            aria-labelledby={groupId}
            className="flex flex-wrap gap-x-4 gap-y-1"
          >
            {Array.from(new Set(scopes), (scope) => (
              <label
                key={scope}
                htmlFor={`${groupId}-${scope}`}
                className="flex items-center gap-2"
              >
                <RadioGroupItem id={`${groupId}-${scope}`} value={scope} />
                {scopeLabels[scope]}
              </label>
            ))}
          </RadioGroup>
        </div>
      )}
      {offerStrictAutoReview && onChange && grant && (
        <label
          htmlFor={`${groupId}-review`}
          className="flex min-w-0 items-center gap-2"
        >
          <Checkbox
            id={`${groupId}-review`}
            checked={grant.strictAutoReview ?? false}
            onCheckedChange={(checked) =>
              onChange({ ...grant, strictAutoReview: checked })
            }
          />
          Review subsequent commands in this run
        </label>
      )}
      {hasNetwork && onChange && (
        <p className="rounded-md bg-muted px-2.5 py-2 text-sm">
          {grant.scope === "turn"
            ? "This allows all network access for this run."
            : "This allows all network access for this session."}
        </p>
      )}
    </div>
  );
}
