import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Switch } from "@work-system/ui/components/ui/switch";
import { cn } from "@work-system/ui/lib/utils";
import type { DatabaseSummary } from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import { SettingsIcon, TriangleAlertIcon, UsersIcon } from "lucide-react";
import { type ReactNode, useId } from "react";
import {
  ConnectionFields,
  type ConnectionTest,
  ConnectionTestAlert,
  type ConnectionValues,
  SchemaCheckboxes,
  VisibilityField,
} from "./database-dialogs";

export function DatabaseSettingsTabHeader({
  layout,
  databaseName,
}: {
  layout: TabHeaderLayout;
  databaseName: string;
}) {
  return (
    <TabHeader
      layout={layout}
      path={[databaseName]}
      current={{ label: "Settings", icon: <SettingsIcon /> }}
    />
  );
}

export type DatabaseSettingsScreenProps = {
  /** DatabaseSettingsTabHeader. Leave it out in a floating tab. */
  header?: ReactNode;
  database: DatabaseSummary;
  /** RDB Admins and Owners change the fields. Others read them as text (08 DP-05). */
  canManage: boolean;
  changingVisibility?: boolean;
  changingReview?: boolean;
  sqlSetup?: ReactNode;
  /** Who may replace the connection, when different from general settings. */
  canManageConnection?: boolean;
  /** Danger zone for those who can disconnect the external RDB (08 DX-08). */
  canDisconnect: boolean;
  draftDisplayName: string;
  onDraftDisplayNameChange?: (name: string) => void;
  onSaveDisplayName?: () => void;
  savingDisplayName?: boolean;
  memberCount: number;
  onVisibilityChange?: (visibility: "public" | "private") => void;
  onOpenMembers?: () => void;
  /** Turning review off asks with TurnOffReviewAlertContent first. Turning it on doesn't. */
  onReviewChange?: (required: boolean) => void;
  /** The external RDB's connection, for Admins and Owners. */
  connection?: {
    values: ConnectionValues;
    onValuesChange?: (values: ConnectionValues) => void;
    test: ConnectionTest;
    onTest?: () => void;
    canTest?: boolean;
    allowedSslModes?: readonly ConnectionValues["sslMode"][];
    hostError?: string;
    saving?: boolean;
    onSave?: () => void;
  };
  /** The external RDB's schemas and whether each is shown (08 DX-03). */
  schemas?: { name: string; selected: boolean }[];
  onSchemaToggle?: (schema: string, selected: boolean) => void;
  onDisconnect?: () => void;
  className?: string;
};

/** Database settings (08 화면의 Database settings). Each field saves on its own and confirms with Sonner. */
export function DatabaseSettingsScreen({
  header,
  database,
  canManage,
  changingVisibility,
  changingReview,
  sqlSetup,
  canManageConnection = canManage,
  canDisconnect,
  draftDisplayName,
  onDraftDisplayNameChange,
  onSaveDisplayName,
  savingDisplayName = false,
  memberCount,
  onVisibilityChange,
  onOpenMembers,
  onReviewChange,
  connection,
  schemas,
  onSchemaToggle,
  onDisconnect,
  className,
}: DatabaseSettingsScreenProps) {
  const external = database.source.kind === "postgres";
  return (
    <div
      data-slot="database-settings-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      <div className="@container/db-settings min-h-0 flex-1 overflow-y-auto">
        <div className={settingsColumn}>
          {sqlSetup}
          <Section title="General">
            {canManage ? (
              <DisplayNameField
                value={database.displayName}
                draft={draftDisplayName}
                onDraftChange={onDraftDisplayNameChange}
                onSave={onSaveDisplayName}
                saving={savingDisplayName}
              />
            ) : (
              <ReadOnlyField
                label="Display name"
                value={database.displayName}
              />
            )}
            <ReadOnlyField
              label="Name"
              value={database.name}
              mono
              description="Used as connection= in queries."
            />
          </Section>
          <Separator />
          <Section title="Access">
            {canManage ? (
              <VisibilityField
                value={database.visibility}
                onChange={onVisibilityChange}
                disabled={changingVisibility}
              />
            ) : (
              <ReadOnlyField
                label="Visibility"
                value={database.visibility === "public" ? "Public" : "Private"}
              />
            )}
            <Field
              orientation="horizontal"
              className="flex-wrap justify-between"
            >
              <FieldTitle>Members</FieldTitle>
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onOpenMembers}
                  disabled={!onOpenMembers}
                >
                  <UsersIcon />
                  Members
                  <span className="text-muted-foreground">{memberCount}</span>
                </Button>
              </div>
            </Field>
          </Section>
          <Separator />
          <DatabaseReviewSection
            required={database.reviewRequired}
            canManage={canManage}
            onReviewChange={onReviewChange}
            pending={changingReview}
          />
          {external && canManageConnection && connection && (
            <>
              <Separator />
              <Section title="Connection">
                <ConnectionFields
                  values={connection.values}
                  allowedSslModes={connection.allowedSslModes}
                  disabled={connection.saving}
                  hostError={connection.hostError}
                  onChange={connection.onValuesChange}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={
                      connection.saving ||
                      connection.canTest === false ||
                      connection.test.state === "testing"
                    }
                    onClick={connection.onTest}
                  >
                    {connection.test.state === "testing" && <Spinner />}
                    Test connection
                  </Button>
                  <Button
                    disabled={
                      connection.saving || connection.test.state !== "connected"
                    }
                    onClick={connection.onSave}
                  >
                    {connection.saving && <Spinner />}
                    Save
                  </Button>
                </div>
                <ConnectionTestAlert test={connection.test} />
              </Section>
            </>
          )}
          {external && schemas && (
            <>
              <Separator />
              <Section title="Schemas">
                <SchemaCheckboxes
                  schemas={schemas}
                  onToggle={onSchemaToggle}
                  disabled={!canManage || !onSchemaToggle || connection?.saving}
                />
              </Section>
            </>
          )}
          {external && canDisconnect && (
            <>
              <Separator />
              <Section title="Danger zone">
                <Button
                  variant="destructive"
                  className="self-start"
                  onClick={onDisconnect}
                >
                  Disconnect database
                </Button>
              </Section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function DatabaseReviewSection({
  required,
  canManage,
  pending = false,
  onReviewChange,
}: {
  required: boolean;
  canManage: boolean;
  pending?: boolean;
  onReviewChange?: (required: boolean) => void;
}) {
  const id = useId();
  return (
    <Section title="Review">
      {!required && (
        <Alert className="border-transparent bg-badge-amber text-badge-amber-foreground">
          <TriangleAlertIcon />
          <AlertTitle className="font-normal">
            Review is off. Members can apply changes to this database without a
            pull request.
          </AlertTitle>
        </Alert>
      )}
      {canManage ? (
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor={id}>Require review</FieldLabel>
            <FieldDescription className="text-caption/5 tracking-normal">
              Changes are applied only through pull requests approved by another
              member.
            </FieldDescription>
          </FieldContent>
          <Switch
            id={id}
            disabled={pending}
            checked={required}
            onCheckedChange={onReviewChange}
          />
        </Field>
      ) : (
        <Field>
          <FieldTitle>Require review</FieldTitle>
          <p className="text-sm">
            {required ? "Review is on" : "Review is off"}
          </p>
          <FieldDescription className="text-caption/5 tracking-normal">
            Changes are applied only through pull requests approved by another
            member.
          </FieldDescription>
        </Field>
      )}
    </Section>
  );
}

const settingsColumn =
  "mx-auto flex w-full max-w-160 flex-col gap-6 px-4 py-6 @lg/db-settings:px-6";

function DisplayNameField({
  value,
  draft,
  onDraftChange,
  onSave,
  saving,
}: {
  value: string;
  draft: string;
  onDraftChange?: (value: string) => void;
  onSave?: () => void;
  saving: boolean;
}) {
  const id = useId();
  const changed = draft.trim() !== "" && draft.trim() !== value;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !saving) onSave?.();
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>Display name</FieldLabel>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={id}
            className="grow basis-40"
            value={draft}
            maxLength={80}
            disabled={saving}
            onChange={(event) => onDraftChange?.(event.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            aria-busy={saving}
            disabled={!changed || saving}
          >
            {saving && <Spinner aria-hidden />}
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </Field>
    </form>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <FieldSet className="min-w-0">
      <FieldLegend>{title}</FieldLegend>
      <FieldGroup className="gap-4 pt-2 [&_[data-slot=radio-group]_label]:font-normal">
        {children}
      </FieldGroup>
    </FieldSet>
  );
}

function ReadOnlyField({
  label,
  value,
  description,
  mono = false,
}: {
  label: string;
  value: string;
  description?: string;
  mono?: boolean;
}) {
  return (
    <Field>
      <FieldTitle>{label}</FieldTitle>
      <p className={cn("text-sm wrap-anywhere", mono && "font-mono")}>
        {value}
      </p>
      {description && (
        <FieldDescription className="text-caption/5 tracking-normal">
          {description}
        </FieldDescription>
      )}
    </Field>
  );
}

/** Keeps the header and field sections in place until database settings load. */
export function DatabaseSettingsLoading({ header }: { header?: ReactNode }) {
  return (
    <div className="flex size-full min-h-0 flex-col" aria-busy="true">
      {header}
      <div className="@container/db-settings min-h-0 flex-1 overflow-y-auto">
        <div className={settingsColumn}>
          {["General", "Access", "Review"].map((section) => (
            <Section key={section} title={section}>
              <div className="space-y-2">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-8 w-2/3" />
              </div>
            </Section>
          ))}
        </div>
      </div>
    </div>
  );
}
