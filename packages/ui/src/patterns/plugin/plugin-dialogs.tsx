import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@work-system/ui/components/ui/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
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
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@work-system/ui/components/ui/input-group";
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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { formatFileSize } from "@work-system/ui/patterns/files/file-format";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { PluginDirectory, type PluginDirectoryProps } from "./plugin-directory";
import { PluginIcon } from "./plugin-icon";
import {
  getPluginConnectionStatus,
  type PluginConnection,
  type PluginIdentity,
} from "./plugin-types";
import { PluginRunCommand } from "./plugin-view";

/** Where a plugin is added from (PA-02). */
export type AddPluginSource = "browse" | "project" | "package" | "remote";

export type AddPluginSourceValues = {
  source: AddPluginSource;
  projectId: string | null;
  /** A folder of the project's default branch. An empty string is the root, null is unselected. */
  folderPath: string | null;
  /** The chosen `.zip` file. */
  packageFile: { name: string; size: number } | null;
  serverUrl: string;
  /** A corrected address name for a remote server whose suggested name is taken. */
  remoteName?: string;
};

export const initialAddPluginValues: AddPluginSourceValues = {
  source: "browse",
  projectId: null,
  folderPath: null,
  packageFile: null,
  serverUrl: "",
};

/** Where a plugin server runs (PX-12). */
export type PluginRunOn = "server" | "device";

/** What the declaration check read from the source (PA-04), for the second step. */
export type AddPluginReview = {
  plugin: PluginIdentity;
  version: string;
  /** Home, Thread, and File or Preview with extensions, such as `File (.company)`. */
  entryPoints: string[];
  editable?: readonly string[];
  conditional?: readonly string[];
  fileTypes: { extension: string; name: string }[];
  /** Domains of connectDomains, resourceDomains, and frameDomains. */
  domains: string[];
  skillCount: number;
  /** A custom file extension with no Global entry point to browse its files (PA-04). */
  noHomeExtension?: string;
  /**
   * package: a plugin with a server, which picks where it runs.
   * screens: a package with screens only (PK-08). remote: an MCP server.
   */
  kind: "package" | "screens" | "remote";
  /** Environment variables that mcp.json leaves empty (PA-05). */
  secretKeys: string[];
  /** Present when the remote server requires OAuth (PA-14). */
  connection?: PluginConnection;
};

type AddPluginNameConflict = { name: string; reason: string };

export type AddPluginDialogContent =
  | {
      step: "source";
      values: AddPluginSourceValues;
      projects: { id: string; name: string }[];
      /** Folders of the chosen project (plugin.listCandidates). Null while they load. */
      folders: string[] | null;
      /** The declaration check is running. */
      checking?: boolean;
      /** Why the check failed, one line per item (PA-04). */
      problems?: string[];
      /** A reserved or occupied name returned by inspection (PA-04). */
      nameConflict?: AddPluginNameConflict;
    }
  | {
      step: "review";
      review: AddPluginReview;
      runOn: PluginRunOn;
      /** Values of secretKeys while the plugin runs on the server. */
      secrets: Record<string, string>;
      /** The started plugin is being checked (PA-14). */
      starting?: boolean;
      /** Why the check of the started plugin failed. */
      startError?: string;
      /** Another installation claimed the name after inspection (PA-04). */
      nameConflict?: AddPluginNameConflict;
    };

export type AddPluginDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  workspaceName: string;
  content: AddPluginDialogContent;
  /** Omit when discovery is unavailable. Only manual sources are shown then. */
  directory?: PluginDirectoryProps;
  onValuesChange?: (values: AddPluginSourceValues) => void;
  /** Opens the file chooser for a package. */
  onChooseFile?: () => void;
  /** A file dropped on the package area. */
  onDropFile?: (file: File) => void;
  /** Runs the declaration check (plugin.inspect). */
  onContinue?: () => void;
  onCancel?: () => void;
  onRunOnChange?: (runOn: PluginRunOn) => void;
  /**
   * serverPlugins.reason when this server can't run plugin servers (PX-19).
   * The Workspace server row stays disabled and shows the reason.
   */
  serverUnavailableReason?: string;
  onSecretsChange?: (secrets: Record<string, string>) => void;
  /** Starts OAuth with a remote server that needs it (PA-14). */
  onConnect?: () => void;
  onBack?: () => void;
  onAdd?: () => void;
};

const sourceTabs: ReadonlyArray<{ value: AddPluginSource; label: string }> = [
  { value: "browse", label: "Browse plugins" },
  { value: "project", label: "Project folder" },
  { value: "package", label: "Package" },
  { value: "remote", label: "MCP server" },
];

/** The two steps of Add plugin (07 Dialog, PA-02~PA-05, PA-14). */
export function AddPluginDialog({
  open,
  onOpenChange,
  workspaceName,
  content,
  directory,
  ...props
}: AddPluginDialogProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const installRef = useRef<HTMLButtonElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const projectTab = useRef<HTMLButtonElement>(null);
  const source =
    content.step === "source"
      ? content.values.source === "browse" && !directory
        ? "project"
        : content.values.source
      : null;
  const browsing = source === "browse";
  const checking =
    content.step === "source" && (!!content.checking || !!directory?.pending);
  const previous = useRef(source);

  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = source;
    if (!open || from === source) return;
    if (source === null) {
      reviewTitle.current?.focus();
    } else if (from === null) {
      const trigger =
        source === "browse" ? installRef.current : continueRef.current;
      if (trigger?.isConnected && !trigger.disabled) trigger.focus();
      else if (source === "browse") searchRef.current?.focus();
      else projectTab.current?.focus();
    } else if (from === "browse" && !directory) {
      projectTab.current?.focus();
    }
  }, [open, source, directory]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="add-plugin-dialog"
        initialFocus={browsing ? searchRef : undefined}
        className={
          browsing
            ? "h-180 translate-y-0 overflow-hidden sm:max-w-2xl"
            : "translate-y-0 overflow-hidden sm:max-w-120"
        }
        style={{
          top: "max(2rem, calc(50% - 22.5rem))",
          width: "calc(100% - 8 * var(--spacing))",
          maxHeight: "calc(100dvh - 16 * var(--spacing))",
        }}
      >
        <Tabs
          className="min-h-0 flex-auto gap-0"
          value={source}
          onValueChange={(next: AddPluginSource) => {
            if (
              content.step !== "source" ||
              checking ||
              (next === "browse" && !directory)
            )
              return;
            props.onValuesChange?.({ ...content.values, source: next });
          }}
        >
          {content.step === "source" && (
            <DialogHeader className="shrink-0 border-b wrap-anywhere group-has-data-[slot=dialog-body]/dialog-content:pb-0">
              <DialogTitle className="pr-8">Add plugin</DialogTitle>
              <TabsList
                variant="line"
                aria-label="Add from"
                activateOnFocus
                className="max-w-full self-center"
              >
                {sourceTabs.map((tab) =>
                  tab.value === "browse" && !directory ? null : (
                    <TabsTrigger
                      key={tab.value}
                      ref={tab.value === "project" ? projectTab : undefined}
                      value={tab.value}
                      disabled={checking}
                    >
                      {tab.label}
                    </TabsTrigger>
                  ),
                )}
              </TabsList>
            </DialogHeader>
          )}
          {directory && (
            <TabsContent
              value="browse"
              keepMounted
              hidden={!browsing}
              tabIndex={-1}
              className="flex min-h-0 flex-col hidden:hidden"
            >
              <PluginDirectory
                {...directory}
                searchRef={searchRef}
                installRef={installRef}
              />
            </TabsContent>
          )}
          {content.step === "review" ? (
            <AddPluginReviewStep
              content={content}
              titleRef={reviewTitle}
              workspaceName={workspaceName}
              {...props}
            />
          ) : source && source !== "browse" ? (
            <TabsContent
              key={source}
              value={source}
              tabIndex={-1}
              className="flex min-h-0 flex-auto flex-col"
            >
              <AddPluginSourceStep
                content={{
                  ...content,
                  checking,
                  values: { ...content.values, source },
                }}
                continueRef={continueRef}
                {...props}
              />
            </TabsContent>
          ) : null}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function pluginFolderLabel(path: string) {
  return path === "" ? "Project root" : path;
}

function AddPluginSourceStep({
  content,
  continueRef,
  onValuesChange,
  onChooseFile,
  onDropFile,
  onContinue,
  onCancel,
}: Omit<
  AddPluginDialogProps,
  "open" | "onOpenChange" | "workspaceName" | "content"
> & {
  content: Extract<AddPluginDialogContent, { step: "source" }>;
  continueRef: RefObject<HTMLButtonElement | null>;
}) {
  const ids = {
    project: useId(),
    folder: useId(),
    serverUrl: useId(),
    name: useId(),
  };
  const {
    values,
    projects,
    folders,
    checking = false,
    problems,
    nameConflict,
  } = content;
  const update = (patch: Partial<AddPluginSourceValues>) =>
    onValuesChange?.({ ...values, ...patch });
  const project = projects.find((item) => item.id === values.projectId);
  const selectedFolder =
    project &&
    values.folderPath !== null &&
    folders?.includes(values.folderPath)
      ? values.folderPath
      : null;
  const ready =
    (values.source === "project" && selectedFolder !== null) ||
    (values.source === "package" && values.packageFile !== null) ||
    (values.source === "remote" &&
      values.serverUrl.trim() !== "" &&
      (!nameConflict ||
        (Boolean(values.remoteName?.trim()) &&
          values.remoteName?.trim() !== nameConflict.name)));

  return (
    <>
      <DialogBody className="min-h-0 overflow-y-auto pt-4 wrap-anywhere [&>*]:shrink-0">
        <fieldset
          disabled={checking}
          className="flex min-w-0 flex-col gap-4 disabled:*:opacity-50"
        >
          {values.source === "project" && (
            <>
              <Field>
                <FieldLabel className="leading-5" htmlFor={ids.project}>
                  Project
                </FieldLabel>
                <Select
                  value={project?.id ?? null}
                  onValueChange={(projectId: string | null) =>
                    update({ projectId, folderPath: null })
                  }
                >
                  <SelectTrigger id={ids.project} className="w-full">
                    <SelectValue
                      className="min-w-0"
                      placeholder="Select a project"
                    >
                      {project && (
                        <span className="truncate">{project.name}</span>
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {projects.map((project) => (
                        <SelectItem key={project.id} value={project.id}>
                          {project.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel className="leading-5" htmlFor={ids.folder}>
                  Folder
                </FieldLabel>
                <Combobox
                  items={folders ?? []}
                  itemToStringLabel={pluginFolderLabel}
                  value={selectedFolder}
                  onValueChange={(folderPath: string | null) =>
                    update({ folderPath })
                  }
                >
                  <ComboboxInput
                    id={ids.folder}
                    placeholder="Search folders"
                    disabled={!project}
                    showTrigger={!!project && folders !== null}
                  >
                    {project && folders === null && (
                      <InputGroupAddon align="inline-end">
                        <Spinner />
                      </InputGroupAddon>
                    )}
                  </ComboboxInput>
                  <ComboboxContent>
                    <ComboboxEmpty>No plugin folders found</ComboboxEmpty>
                    <ComboboxList>
                      {(folderPath: string) => (
                        <ComboboxItem key={folderPath} value={folderPath}>
                          <span className="truncate font-mono text-xs">
                            {pluginFolderLabel(folderPath)}
                          </span>
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </ComboboxContent>
                </Combobox>
              </Field>
            </>
          )}
          {values.source === "package" && (
            <section
              aria-label="Package file"
              className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-center"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const file = event.dataTransfer.files[0];
                if (file && !checking) onDropFile?.(file);
              }}
            >
              {values.packageFile ? (
                <p className="text-sm">
                  <span className="font-medium">{values.packageFile.name}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {formatFileSize(values.packageFile.size)}
                  </span>
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Drop a .zip file here
                </p>
              )}
              <Button variant="outline" size="sm" onClick={onChooseFile}>
                Choose file
              </Button>
            </section>
          )}
          {values.source === "remote" && (
            <Field>
              <FieldLabel className="leading-5" htmlFor={ids.serverUrl}>
                Server URL
              </FieldLabel>
              <Input
                id={ids.serverUrl}
                type="url"
                className="text-sm"
                placeholder="https://"
                value={values.serverUrl}
                onChange={(event) => update({ serverUrl: event.target.value })}
              />
            </Field>
          )}
          {values.source === "remote" &&
            (nameConflict || values.remoteName !== undefined) && (
              <Field>
                <FieldLabel className="leading-5" htmlFor={ids.name}>
                  Name
                </FieldLabel>
                <Input
                  id={ids.name}
                  className="text-sm"
                  value={values.remoteName ?? nameConflict?.name ?? ""}
                  onChange={(event) =>
                    update({ remoteName: event.currentTarget.value })
                  }
                />
              </Field>
            )}
        </fieldset>
        <DeclarationProblems problems={problems} nameConflict={nameConflict} />
      </DialogBody>
      <DialogFooter className="shrink-0">
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          ref={continueRef}
          disabled={!ready || checking}
          onClick={onContinue}
        >
          {checking ? (
            <>
              <Spinner />
              Checking…
            </>
          ) : (
            "Continue"
          )}
        </Button>
      </DialogFooter>
    </>
  );
}

function AddPluginReviewStep({
  content,
  titleRef,
  workspaceName,
  onRunOnChange,
  serverUnavailableReason,
  onSecretsChange,
  onConnect,
  onBack,
  onAdd,
}: Omit<AddPluginDialogProps, "open" | "onOpenChange" | "content"> & {
  content: Extract<AddPluginDialogContent, { step: "review" }>;
  titleRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { review, runOn, secrets, starting = false, startError } = content;
  const { plugin } = review;
  const choosesRunOn = review.kind === "package";
  const needsSecrets = choosesRunOn && runOn === "server";
  const connection = getPluginConnectionStatus(review.connection);
  const secretsFilled = review.secretKeys.every(
    (key) => (secrets[key] ?? "") !== "",
  );
  const canAdd =
    !starting &&
    !content.nameConflict &&
    connection?.connected !== false &&
    (!needsSecrets || secretsFilled);

  return (
    <>
      <DialogHeader className="shrink-0 wrap-anywhere">
        <DialogTitle ref={titleRef} tabIndex={-1} className="pr-8 outline-none">
          Add {plugin.displayName}
        </DialogTitle>
      </DialogHeader>
      <DialogBody className="min-h-0 overflow-y-auto wrap-anywhere [&>*]:shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
            <PluginIcon
              icon={plugin.icon}
              className={plugin.icon ? "size-10" : "size-5"}
            />
          </div>
          <div className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{plugin.displayName}</span>
            <span className="truncate text-sm text-muted-foreground">
              {plugin.name} · v{review.version}
            </span>
          </div>
        </div>
        <dl className="flex flex-col gap-2 text-sm">
          <ReviewRow label="Entry points">
            {review.entryPoints.join(", ")}
          </ReviewRow>
          {!!review.editable?.length && (
            <ReviewRow label="Editing">
              {review.editable.map((ext) => `.${ext}`).join(", ")}
            </ReviewRow>
          )}
          {!!review.conditional?.length && (
            <ReviewRow label="Conditional">
              {review.conditional.map((ext) => `.${ext}`).join(", ")} with an
              editable document inside
            </ReviewRow>
          )}
          {review.fileTypes.length > 0 && (
            <ReviewRow label="File types">
              {review.fileTypes.length > 5 ? (
                <details className="group/formats">
                  <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-sm [&::-webkit-details-marker]:hidden">
                    <ChevronRightIcon
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground transition-transform group-open/formats:rotate-90"
                    />
                    {review.fileTypes.length} formats
                    {review.editable &&
                    review.editable.length + (review.conditional?.length ?? 0) <
                      review.fileTypes.length
                      ? " including read-only imports"
                      : ""}
                  </summary>
                  <ul className="mt-2 flex flex-col gap-1">
                    {review.fileTypes.map((type) => (
                      <li key={type.extension}>
                        <span className="font-medium">.{type.extension}</span>{" "}
                        <span className="text-muted-foreground">
                          {type.name}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : (
                review.fileTypes
                  .map((type) => `.${type.extension} · ${type.name}`)
                  .join(", ")
              )}
            </ReviewRow>
          )}
          {review.domains.length > 0 && (
            <ReviewRow label="Network access">
              {review.domains.join(", ")}
            </ReviewRow>
          )}
          {review.skillCount > 0 && (
            <ReviewRow label="Skills">{review.skillCount}</ReviewRow>
          )}
        </dl>
        {review.noHomeExtension && (
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>
              This plugin has no home screen, so members can't browse all .
              {review.noHomeExtension} files.
            </AlertTitle>
          </Alert>
        )}
        {(choosesRunOn || connection) && (
          <fieldset disabled={starting} className="flex min-w-0 flex-col gap-4">
            {choosesRunOn && (
              <RunOnField
                value={runOn}
                serverUnavailableReason={serverUnavailableReason}
                onValueChange={(value) => onRunOnChange?.(value)}
              />
            )}
            {needsSecrets && (
              <SecretFields
                keys={review.secretKeys}
                values={secrets}
                onValuesChange={onSecretsChange}
              />
            )}
            {connection && (
              <Field>
                <FieldLabel>Account</FieldLabel>
                {connection.connected ? (
                  <span className="text-sm">{connection.label}</span>
                ) : (
                  <div>
                    <Button variant="outline" onClick={onConnect}>
                      Connect
                    </Button>
                  </div>
                )}
              </Field>
            )}
          </fieldset>
        )}
        <DeclarationProblems nameConflict={content.nameConflict} />
        {startError && !content.nameConflict && (
          <Alert variant="destructive">
            <CircleAlertIcon />
            <AlertTitle>{plugin.displayName} didn't start</AlertTitle>
            <AlertDescription>{startError}</AlertDescription>
          </Alert>
        )}
        <p className="text-sm text-muted-foreground">
          Everyone in {workspaceName} can use this plugin.
        </p>
      </DialogBody>
      <DialogFooter className="shrink-0">
        <Button variant="outline" disabled={starting} onClick={onBack}>
          Back
        </Button>
        <Button disabled={!canAdd} onClick={onAdd}>
          {starting ? (
            <>
              <Spinner />
              Starting…
            </>
          ) : (
            "Add"
          )}
        </Button>
      </DialogFooter>
    </>
  );
}

function DeclarationProblems({
  problems = [],
  nameConflict,
}: {
  problems?: readonly string[];
  nameConflict?: AddPluginNameConflict;
}) {
  if (!nameConflict && problems.length === 0) return null;
  return (
    <Alert variant="destructive">
      <CircleAlertIcon />
      <AlertTitle>This plugin can't be added</AlertTitle>
      <AlertDescription>
        <ul className="list-disc pl-4">
          {nameConflict && (
            <li>
              Name: {nameConflict.name}. {nameConflict.reason}
            </li>
          )}
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function ReviewRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex gap-3">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

const runOnOptions: ReadonlyArray<{
  value: PluginRunOn;
  label: string;
  description: string;
}> = [
  {
    value: "device",
    label: "Each member's computer",
    description:
      "Runs on each member's computer. Can use local files and apps.",
  },
  {
    value: "server",
    label: "Workspace server",
    description: "Everyone shares one copy. Use it for shared keys and data.",
  },
];

/** The Run on Radio Group of Add plugin and the plugin details' Settings (PX-12). */
export function RunOnField({
  value,
  onValueChange,
  disabled = false,
  serverUnavailableReason,
}: {
  value: PluginRunOn;
  onValueChange?: (value: PluginRunOn) => void;
  /** Only plugin admins change where a plugin runs. */
  disabled?: boolean;
  /**
   * serverPlugins.reason when this server can't run plugin servers (PX-19).
   * Only the Workspace server row is disabled. A saved server choice stays selected.
   */
  serverUnavailableReason?: string;
}) {
  const id = useId();
  return (
    <Field data-slot="run-on-field">
      <FieldLabel id={id}>Run on</FieldLabel>
      <RadioGroup
        aria-labelledby={id}
        value={value}
        disabled={disabled}
        onValueChange={(runOn: PluginRunOn) => onValueChange?.(runOn)}
      >
        {runOnOptions.map((option) => {
          const unavailableReason =
            option.value === "server" ? serverUnavailableReason : undefined;
          const rowDisabled = disabled || unavailableReason !== undefined;
          return (
            <Field
              key={option.value}
              orientation="horizontal"
              data-disabled={rowDisabled}
            >
              <RadioGroupItem
                value={option.value}
                id={`${id}-${option.value}`}
                disabled={rowDisabled}
              />
              <FieldContent>
                <FieldLabel htmlFor={`${id}-${option.value}`}>
                  {option.label}
                </FieldLabel>
                <FieldDescription className="wrap-anywhere">
                  {option.description}
                  {unavailableReason && (
                    <span className="block">{unavailableReason}</span>
                  )}
                </FieldDescription>
              </FieldContent>
            </Field>
          );
        })}
      </RadioGroup>
    </Field>
  );
}

/** A password field per environment variable, labeled with its key (PA-05, PX-16). */
function SecretFields({
  keys,
  values,
  onValuesChange,
}: {
  keys: string[];
  values: Record<string, string>;
  onValuesChange?: (values: Record<string, string>) => void;
}) {
  const id = useId();
  return keys.map((key) => (
    <Field key={key}>
      <FieldLabel htmlFor={`${id}-${key}`} className="font-mono">
        {key}
      </FieldLabel>
      <Input
        id={`${id}-${key}`}
        type="password"
        autoComplete="off"
        value={values[key] ?? ""}
        onChange={(event) =>
          onValuesChange?.({ ...values, [key]: event.target.value })
        }
      />
    </Field>
  ));
}

export type SetUpPluginDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  plugin: PluginIdentity;
  error?: string;
  /** The viewer's empty environment variables of a device plugin (PX-16). */
  keys: string[];
  values: Record<string, string>;
  onValuesChange?: (values: Record<string, string>) => void;
  saving?: boolean;
  onSave?: () => void;
  onCancel?: () => void;
};

/** Set up {display name} (PX-16). */
export function SetUpPluginDialog({
  open,
  onOpenChange,
  plugin,
  keys,
  values,
  onValuesChange,
  saving = false,
  error,
  onSave,
  onCancel,
}: SetUpPluginDialogProps) {
  const filled = keys.every((key) => (values[key] ?? "") !== "");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="set-up-plugin-dialog"
        className="overflow-hidden sm:max-w-120"
        style={{ maxHeight: "calc(100dvh - 16 * var(--spacing))" }}
      >
        <DialogHeader className="shrink-0 wrap-anywhere">
          <DialogTitle>Set up {plugin.displayName}</DialogTitle>
        </DialogHeader>
        <DialogBody className="min-h-0 overflow-y-auto wrap-anywhere [&>*]:shrink-0">
          <fieldset disabled={saving} className="flex min-w-0 flex-col gap-4">
            <SecretFields
              keys={keys}
              values={values}
              onValuesChange={onValuesChange}
            />
          </fieldset>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <p className="text-sm text-muted-foreground">
            Only you can see these values. They're sent to your computers only.
          </p>
        </DialogBody>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={!filled || saving} onClick={onSave}>
            {saving && <Spinner />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type AllowPluginDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  plugin: PluginIdentity;
  addedBy: string;
  command: string;
  /** The folder the command runs in (PX-14). */
  cwd?: string;
  source: string;
  onAllow?: () => void;
  onCancel?: () => void;
};

/** Asks before a device plugin first runs on this computer, from a widget's Review (PX-14). */
export function AllowPluginDialog({
  open,
  onOpenChange,
  plugin,
  addedBy,
  command,
  cwd,
  source,
  onAllow,
  onCancel,
}: AllowPluginDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="allow-plugin-dialog"
        className="overflow-hidden sm:max-w-120"
        style={{ maxHeight: "calc(100dvh - 16 * var(--spacing))" }}
      >
        <DialogHeader className="shrink-0 wrap-anywhere">
          <DialogTitle>
            Allow {plugin.displayName} to run on this computer?
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="min-h-0 overflow-y-auto wrap-anywhere [&>*]:shrink-0">
          <p className="text-sm text-muted-foreground">
            It was added by {addedBy}. It can read and change files on this
            computer.
          </p>
          <PluginRunCommand command={command} cwd={cwd} source={source} />
        </DialogBody>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={onAllow}>Allow</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type ChangeRunOnDialogContentProps = {
  plugin: PluginIdentity;
  /** Where the plugin will run. */
  runOn: PluginRunOn;
  /** Moving to the server: environment variables that need shared values (PX-12). */
  secretKeys?: string[];
  secrets?: Record<string, string>;
  onSecretsChange?: (secrets: Record<string, string>) => void;
  /** The plugin is being started and checked on the server (PA-14). */
  starting?: boolean;
  startError?: string;
  onConfirm?: () => void;
};

/** Confirms a change of where the plugin runs (PX-12). */
export function ChangeRunOnDialogContent({
  plugin,
  runOn,
  secretKeys = [],
  secrets = {},
  onSecretsChange,
  starting = false,
  startError,
  onConfirm,
}: ChangeRunOnDialogContentProps) {
  const filled = secretKeys.every((key) => (secrets[key] ?? "") !== "");
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>
          Run {plugin.displayName} on{" "}
          {runOn === "server" ? "Workspace server" : "each member's computer"}?
        </AlertDialogTitle>
        <AlertDialogDescription>
          Running copies will stop. Data stored by the plugin stays where it is
          and won't move.{" "}
          {runOn === "server"
            ? "It won't be able to read files on members' computers."
            : "Each member will be asked to allow it on their computer."}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {secretKeys.length > 0 && (
        <fieldset disabled={starting} className="flex min-w-0 flex-col gap-4">
          <SecretFields
            keys={secretKeys}
            values={secrets}
            onValuesChange={onSecretsChange}
          />
        </fieldset>
      )}
      {startError && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>{plugin.displayName} didn't start</AlertTitle>
          <AlertDescription>{startError}</AlertDescription>
        </Alert>
      )}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={starting}>Cancel</AlertDialogCancel>
        <AlertDialogAction disabled={!filled || starting} onClick={onConfirm}>
          {starting && <Spinner />}
          Change
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

export type RemovePluginDialogContentProps = {
  plugin: PluginIdentity;
  workspaceName: string;
  removing?: boolean;
  error?: string;
  onConfirm?: () => void;
};

/** Confirms Remove… of a plugin. */
export function RemovePluginDialogContent({
  plugin,
  workspaceName,
  removing = false,
  error,
  onConfirm,
}: RemovePluginDialogContentProps) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Remove {plugin.displayName}?</AlertDialogTitle>
        <AlertDialogDescription>
          Everyone in {workspaceName} will lose access. Its releases, settings,
          and stored data will be deleted. Files and messages that use it stay
          as they are.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {error && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>Couldn't remove this plugin.</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
        <AlertDialogAction
          variant="destructive"
          disabled={removing}
          aria-busy={removing}
          onClick={onConfirm}
        >
          {removing && <Spinner aria-hidden />}
          {removing ? "Removing…" : "Remove"}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

export type CloseWithoutSavingDialogContentProps = {
  plugin: PluginIdentity;
  fileName: string;
  onClose?: () => void;
};

/** Closing or leaving a plugin view with unsaved edits (CF-12, PX-18). */
export function CloseWithoutSavingDialogContent({
  plugin,
  fileName,
  onClose,
}: CloseWithoutSavingDialogContentProps) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Close without saving?</AlertDialogTitle>
        <AlertDialogDescription>
          {plugin.displayName} has unsaved changes in {fileName}.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Keep editing</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={onClose}>
          Close
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

export type NewCustomFileProject = {
  id: string;
  name: string;
  /** The branch checked out in the local folder, for the help text. */
  branch: string;
};

const utf8Encoder = new TextEncoder();

export type NewCustomFileDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The plugin's file type, such as `company` named Company (CF-13). */
  fileType: { extension: string; name: string };
  /** Projects with a local folder on this computer. */
  projects: readonly NewCustomFileProject[];
  projectId: string | null;
  onProjectChange?: (projectId: string | null) => void;
  /** Folders of the chosen project. "" is the project root. */
  folders: readonly string[];
  /** The folder the Dialog opened from. */
  folder: string;
  /** The chosen folder is ignored by Git (07 Dialog, PD-68). */
  folderIgnored?: boolean;
  onFolderChange?: (folder: string) => void;
  /** The file name without the extension. */
  name: string;
  onNameChange?: (name: string) => void;
  /** An item already has `{folder}/{name}.{extension}` (CF-13). */
  taken?: boolean;
  creating?: boolean;
  onCreate?: () => void;
  onCancel?: () => void;
};

/** New {name}: a custom file copied from the plugin's template (CF-13). */
export function NewCustomFileDialog({
  open,
  onOpenChange,
  fileType,
  projects,
  projectId,
  onProjectChange,
  folders,
  folder,
  folderIgnored = false,
  onFolderChange,
  name,
  onNameChange,
  taken = false,
  creating = false,
  onCreate,
  onCancel,
}: NewCustomFileDialogProps) {
  const ids = { project: useId(), folder: useId(), name: useId() };
  const project = projects.find((candidate) => candidate.id === projectId);
  const trimmedName = name.trim();
  const nameTooLong =
    trimmedName !== "" &&
    utf8Encoder.encode(`${trimmedName}.${fileType.extension}`).length > 255;
  const nameInvalid = taken || nameTooLong;
  const canCreate =
    project !== undefined && trimmedName !== "" && !nameInvalid && !creating;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="new-custom-file-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New {fileType.name.toLowerCase()}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (canCreate) onCreate?.();
          }}
        >
          <DialogBody>
            <fieldset
              disabled={creating}
              className="flex min-w-0 flex-col gap-4"
            >
              <Field>
                <FieldLabel htmlFor={ids.project}>Project</FieldLabel>
                <Select
                  value={projectId}
                  onValueChange={(value: string | null) =>
                    onProjectChange?.(value)
                  }
                >
                  <SelectTrigger id={ids.project} className="w-full">
                    <SelectValue placeholder="Select a project">
                      {(value: string | null) =>
                        projects.find((candidate) => candidate.id === value)
                          ?.name
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {projects.map((candidate) => (
                        <SelectItem key={candidate.id} value={candidate.id}>
                          {candidate.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor={ids.folder}>Folder</FieldLabel>
                <Combobox
                  items={[...folders]}
                  value={folder}
                  itemToStringLabel={(value: string) =>
                    value === "" ? "/" : value
                  }
                  onValueChange={(value: string | null) =>
                    onFolderChange?.(value ?? "")
                  }
                >
                  <ComboboxInput
                    id={ids.folder}
                    placeholder="Search folders"
                    disabled={project === undefined}
                  />
                  <ComboboxContent>
                    <ComboboxEmpty>No folders found</ComboboxEmpty>
                    <ComboboxList>
                      {(value: string) => (
                        <ComboboxItem key={value} value={value}>
                          {value === "" ? "/" : value}
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </ComboboxContent>
                </Combobox>
                {folderIgnored && (
                  <FieldDescription>
                    This folder is ignored by Git. The file won't appear in pull
                    requests.
                  </FieldDescription>
                )}
              </Field>
              <Field data-invalid={nameInvalid || undefined}>
                <FieldLabel htmlFor={ids.name}>Name</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id={ids.name}
                    value={name}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={nameInvalid || undefined}
                    onChange={(event) => onNameChange?.(event.target.value)}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupText>.{fileType.extension}</InputGroupText>
                  </InputGroupAddon>
                </InputGroup>
                {nameTooLong ? (
                  <FieldError>Name is too long.</FieldError>
                ) : taken ? (
                  <FieldError>A file with this name already exists.</FieldError>
                ) : (
                  project && (
                    <FieldDescription>
                      Created in your local folder on {project.branch}.
                    </FieldDescription>
                  )
                )}
              </Field>
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canCreate}>
              {creating && <Spinner />}
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
