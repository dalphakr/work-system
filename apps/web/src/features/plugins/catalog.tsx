import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { pluginCommands as c } from "@work-system/protocol/plugins";
import { projectCommands } from "@work-system/protocol/projects";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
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
  FieldDescription,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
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
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import {
  CustomAppsMenu as CatalogMenu,
  type CustomAppsPlugin,
} from "@work-system/ui/patterns/plugin/custom-apps-menu";
import {
  ChangeRunOnDialogContent,
  type PluginRunOn,
  RemovePluginDialogContent,
} from "@work-system/ui/patterns/plugin/plugin-dialogs";
import {
  type AddedPluginDetails,
  type BuiltInPluginDetails,
  type PluginDetails as DesignedPluginDetails,
  type PluginDetailsBanner,
  type PluginDetailsContent,
  PluginDetailsHeading,
  PluginDetailsScreen,
  type PluginDetailsSection,
  PluginDetailsTabHeader,
  PluginDisplaySettings,
  type PluginEntryPoint,
  type PluginRemoteRelease,
} from "@work-system/ui/screens/plugin/plugin-details-screen";
import { RotateCwIcon } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { CommandError } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps, SidebarProps } from "../../feature";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform.ts";
import { LoadErrorLine } from "../../load-error";
import { locationUrl } from "../../location-link";
import { hasLocalRuntime, localCommand } from "../local/client";
import { catalogKey, pluginKey, useCatalog } from "./catalog-data";
import { DeviceDetailsPermission } from "./device-card";
import { useDeviceHomes } from "./device-homes";
import { displayOptions } from "./display-options";
import type { PluginItem, Source } from "./gateway";
import {
  type GlobalStatus,
  installedHome,
  missingHomeWarning,
  opensGlobal,
} from "./home-status";
import { InstallPlugin } from "./install-dialog";
import { AppIcon, FileTypeIcon } from "./installed-app-icon";
import { iPadDetails, iPadRequest } from "./ipad-gateway.ts";
import { decodePlugin, decodePluginDetails, pluginLocation } from "./location";
import {
  type PackageUpload,
  selectPackage,
  stagePackage,
} from "./package-install";
import { usePluginPins } from "./pins";
import { remoteConnection } from "./remote-install";
import { useRemoteLogin } from "./remote-login";

function details(source: Source, id: string, displayName: string) {
  return {
    kind: "plugin-details",
    id: pluginKey(source, id),
    title: `${displayName} details`,
  };
}
function isBuiltIn(source: Source, item: PluginItem) {
  return source === "installed" && item.builtIn;
}
function primary(source: Source, item: PluginItem, device?: GlobalStatus) {
  return isBuiltIn(source, item) ||
    (opensGlobal(item, source, device, hasLocalRuntime()) &&
      item.status !== "disabled")
    ? pluginLocation(
        { source, pluginId: item.id, entrypoint: "global" },
        item.displayName,
      )
    : details(source, item.id, item.displayName);
}

function RemoveInstalledPlugin({
  plugin,
  connection,
  close,
}: {
  plugin: Pick<PluginItem, "id" | "name" | "displayName">;
  connection: Pick<SidebarProps, "session" | "command">;
  close: () => void;
}) {
  const client = useQueryClient();
  const queryKey = catalogKey(connection.session);
  const mutationKey = [...queryKey, "remove", plugin.id];
  const removing = useIsMutating({ mutationKey, exact: true }) > 0;
  const remove = useMutation({
    mutationKey,
    mutationFn: () => connection.command(c.remove, { pluginId: plugin.id }),
    onSuccess: () => {
      close();
      return client.invalidateQueries({ queryKey });
    },
  });
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !removing) close();
      }}
    >
      <RemovePluginDialogContent
        plugin={plugin}
        workspaceName={connection.session.workspace.name}
        removing={removing}
        error={remove.error?.message}
        onConfirm={() => {
          if (!client.isMutating({ mutationKey, exact: true })) remove.mutate();
        }}
      />
    </AlertDialog>
  );
}

export function CustomAppsMenu(p: SidebarProps) {
  const data = useCatalog(p.session);
  const deviceHomes = useDeviceHomes(p.session, data.installed.data ?? []);
  const [notices] = useState(() => createToastManager());
  const client = useQueryClient(),
    pins = usePluginPins(p.session);
  const [add, setAdd] = useState<Source | null>(null),
    [remove, setRemove] = useState<string>();
  const workspaceNotices = useFrameToastManager();
  function installer(close: () => void, sidebar: SidebarProps) {
    return (
      <InstallPlugin
        key={JSON.stringify(catalogKey(sidebar.session))}
        {...sidebar}
        onViewPlugin={(plugin) => {
          close();
          sidebar.navigate(details("installed", plugin.id, plugin.displayName));
        }}
        close={close}
        onAdded={(plugin) => {
          (workspaceNotices ?? notices).add({
            type: "success",
            title: `${plugin.displayName} added`,
            description:
              plugin.runOn === "server"
                ? missingHomeWarning(
                    installedHome(plugin, "installed"),
                    plugin.fileTypes,
                  )
                : undefined,
            actionProps:
              installedHome(plugin, "installed") === "present"
                ? {
                    children: "Open",
                    onClick: () =>
                      sidebar.navigate(primary("installed", plugin)),
                  }
                : undefined,
          });
        }}
      />
    );
  }
  function startInstall() {
    if (p.showDialog) p.showDialog(installer);
    else setAdd("installed");
  }
  const byId = new Map(
    data.rows.map((row) => [
      row.source === "dev" ? pluginKey("dev", row.item.id) : row.item.id,
      row,
    ]),
  );
  const rows: CustomAppsPlugin[] = Array.from(
    byId,
    ([id, { source, item }]) => ({
      id,
      name: item.name,
      displayName: item.displayName,
      icon:
        source === "installed" ? (
          <AppIcon session={p.session} plugin={item} />
        ) : undefined,
      description: item.description,
      status: item.status,
      // 07 PE-09: Pin to app list only when the active release has a Global.
      // An unverified device plugin still opens its Global to ask (primary).
      hasHome:
        installedHome(item, source, deviceHomes.get(item.id)) === "present",
      dev: source === "dev",
      source: source === "dev" ? "dev" : item.source,
      pinned: pins.pins.includes(item.id),
      canManage: source !== "dev" && item.canManage,
      updateAvailable: item.updateAvailable,
    }),
  );
  const detail = decodePluginDetails(p.location);
  const active = detail
    ? { source: detail[0], pluginId: detail[1] }
    : decodePlugin(p.location);
  const selected = remove && byId.get(remove);
  const action = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: catalogKey(p.session) }),
  });
  const withRow = (
    id: string,
    run: (entry: (typeof data.rows)[number]) => void,
  ) => {
    const row = byId.get(id);
    if (row) run(row);
  };
  return (
    <>
      <Toaster toastManager={notices} />
      <CatalogMenu
        // A failed Dev query must not hide verified installations. Never
        // offer cached rows after the installation query itself failed.
        plugins={data.installed.isSuccess ? rows : []}
        state={
          data.installed.isError || data.development.isError
            ? "error"
            : data.installed.isPending
              ? "loading"
              : "ready"
        }
        client={hasLocalRuntime() ? "desktop" : "runtime-disconnected"}
        activePluginId={
          active?.source === "dev"
            ? pluginKey("dev", active.pluginId)
            : active?.pluginId
        }
        onAddPlugin={isIPad() ? undefined : startInstall}
        onLoadFromFolder={
          isIPad()
            ? undefined
            : () => {
                if (p.showDialog)
                  p.showDialog((close, sidebar) => (
                    <LoadDevPlugin {...sidebar} close={close} />
                  ));
                else setAdd("dev");
              }
        }
        onRetry={() => {
          void data.installed.refetch();
          if (!isIPad() && hasLocalRuntime()) void data.development.refetch();
        }}
        onSelect={(_, _destination, id) =>
          withRow(id, ({ item, source }) =>
            p.navigate(primary(source, item, deviceHomes.get(item.id))),
          )
        }
        onKeep={(_, id) =>
          withRow(id, ({ item, source }) =>
            p.keepOpen?.(primary(source, item, deviceHomes.get(item.id))),
          )
        }
        onOpen={(_, target, id) =>
          withRow(id, ({ item, source }) =>
            p.navigate(
              primary(source, item, deviceHomes.get(item.id)),
              target === "default" ? undefined : { target },
            ),
          )
        }
        onCopyLink={(_, id) =>
          withRow(id, ({ item, source }) =>
            action.mutate(() =>
              copyText(
                locationUrl(primary(source, item, deviceHomes.get(item.id)))
                  .href,
              ),
            ),
          )
        }
        onOpenDetails={(_, id) =>
          withRow(id, ({ item, source }) =>
            p.navigate(details(source, item.id, item.displayName)),
          )
        }
        onEnabledChange={(_, enabled, id) =>
          withRow(id, ({ item, source }) => {
            if (source === "installed" && item.canManage && !item.builtIn)
              action.mutate(() =>
                p.command(c.enabled, { pluginId: item.id, enabled }),
              );
          })
        }
        onPinnedChange={(_, value, id) =>
          withRow(id, ({ item, source }) => {
            if (source === "installed") pins.set(item.id, value);
          })
        }
        onRemove={(_, id) =>
          withRow(id, ({ item, source }) => {
            if (source === "installed" && item.canManage && !item.builtIn)
              setRemove(id);
          })
        }
      />
      {!!(action.error || pins.error) && (
        <p role="alert">{(action.error ?? pins.error)?.message}</p>
      )}
      {add === "installed" && installer(() => setAdd(null), p)}
      {add === "dev" && <LoadDevPlugin {...p} close={() => setAdd(null)} />}
      {selected && (
        <RemoveInstalledPlugin
          key={selected.item.id}
          plugin={selected.item}
          connection={p}
          close={() => setRemove(undefined)}
        />
      )}
    </>
  );
}
function LoadDevPlugin({ close, ...p }: SidebarProps & { close: () => void }) {
  const id = useId();
  const client = useQueryClient();
  const projectInputId = useId();
  const [projectId, setProject] = useState(""),
    [path, setPath] = useState("");
  const projects = useQuery({
    queryKey: ["plugin-projects", p.session.workspace.id, p.session.member.id],
    queryFn: ({ signal }) => p.command(projectCommands.browse, {}, signal),
  });
  const load = useMutation({
    mutationFn: () => localCommand("local.plugin.loadDev", { projectId, path }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: catalogKey(p.session) });
      close();
    },
  });
  const loadingProjects = projects.isPending;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Load from folder</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel htmlFor={projectInputId}>Project</FieldLabel>
            <Select
              value={projectId || null}
              disabled={loadingProjects || !projects.data || load.isPending}
              onValueChange={(value: string | null) => {
                setProject(value ?? "");
                setPath("");
                load.reset();
              }}
            >
              <SelectTrigger
                className="w-full"
                id={projectInputId}
                aria-busy={loadingProjects}
              >
                <SelectValue
                  placeholder={
                    loadingProjects ? "Loading projects…" : "Select a project"
                  }
                >
                  {(value: string | null) =>
                    projects.data?.projects.find((p) => p.id === value)?.name
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {projects.data?.projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          {projects.isError && (
            <LoadErrorLine
              message="Couldn't load projects."
              error={projects.error}
              onRetry={() => void projects.refetch()}
            />
          )}
          <Field>
            <FieldLabel htmlFor={`${id}path`}>Project folder</FieldLabel>
            <Input
              id={`${id}path`}
              placeholder="plugins/crm"
              disabled={load.isPending}
              value={path}
              onChange={(e) => {
                setPath(e.target.value);
                load.reset();
              }}
            />
            <FieldDescription>
              Enter the folder containing plugin.json, relative to the linked
              project folder.
            </FieldDescription>
          </Field>
          {load.error && (
            <Alert variant="destructive">
              <AlertDescription>{load.error.message}</AlertDescription>
            </Alert>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={load.isPending} onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!projectId || !path || loadingProjects || load.isPending}
            aria-busy={load.isPending}
            onClick={() => load.mutate()}
          >
            {load.isPending && <Spinner aria-hidden />}
            {load.isPending ? "Loading plugin…" : "Load"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
const releaseDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

function remoteReleaseHistory(
  plugin: ReturnType<typeof c.get.output.parse> | undefined,
) {
  if (plugin?.source !== "remote" || !plugin.remoteUrl) return;
  const items: PluginRemoteRelease[] = [];
  for (const release of plugin.releases) {
    // Older servers omit remote metadata. Keep their existing release rows.
    if (release.toolCount === undefined) return;
    items.push({
      id: release.id,
      createdAt: releaseDate.format(new Date(release.createdAt)),
      toolCount: release.toolCount,
      active: release.id === plugin.activeReleaseId,
    });
  }
  return { url: plugin.remoteUrl, items };
}

function formatEntryPoints(
  entrypoints: PluginItem["entrypoints"],
): PluginEntryPoint[] {
  const result: PluginEntryPoint[] = [];
  const seen = new Set<string>();
  for (const entry of entrypoints) {
    if (entry.type === "file" || entry.type === "preview") {
      const key = `${entry.type}:${entry.extensions.join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ type: entry.type, extensions: entry.extensions });
    } else {
      if (seen.has(entry.type)) continue;
      seen.add(entry.type);
      result.push({ type: entry.type });
    }
  }
  return result;
}

function formatTools(tools: Record<string, unknown>[]) {
  return tools.flatMap((tool) => {
    const name = typeof tool.name === "string" ? tool.name : "";
    if (!name) return [];
    const annotations =
      tool.annotations && typeof tool.annotations === "object"
        ? (tool.annotations as Record<string, unknown>)
        : undefined;
    const title =
      typeof tool.title === "string"
        ? tool.title
        : typeof annotations?.title === "string"
          ? annotations.title
          : name;
    const description =
      typeof tool.description === "string" ? tool.description : "";
    const readOnly = annotations?.readOnlyHint === true;
    return [{ title, name, description, readOnly }];
  });
}

function DeviceDisplaySettings({
  workspaceId,
  memberId,
  pluginId,
  options,
}: {
  workspaceId: string;
  memberId: string;
  pluginId: string;
  options: NonNullable<PluginItem["displayOptions"]>;
}) {
  const store = useMemo(
    () => displayOptions(workspaceId, memberId, pluginId, options),
    [workspaceId, memberId, pluginId, options],
  );
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  const [failed, setFailed] = useState(false);
  return (
    <>
      <PluginDisplaySettings
        options={options}
        values={JSON.parse(snapshot)}
        onChange={(key, value) => setFailed(!store.set(key, value))}
      />
      {failed && (
        <Alert variant="destructive">
          <AlertDescription>
            Couldn't save this setting on this device.
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

export function PluginDetails(p: ScreenProps) {
  const [source, id] = decodePluginDetails(p.location) ?? ["installed", ""];
  const placement = useFramePlacement();
  const layout = frameLayouts(p.placement ?? placement);
  const notices = useFrameToastManager();
  const catalog = useCatalog(p.session);
  const pins = usePluginPins(p.session);
  const data = useQuery({
    queryKey: [...catalogKey(p.session), "details", id],
    enabled: source === "installed" && !!id,
    queryFn: ({ signal }) =>
      isIPad()
        ? iPadDetails(id, signal)
        : p.command(c.get, { pluginId: id }, signal),
  });
  const client = useQueryClient();
  const [section, setSection] = useState<PluginDetailsSection>("overview");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pendingRunOn, setPendingRunOn] = useState<PluginRunOn>();
  const [runOnSecrets, setRunOnSecrets] = useState<Record<string, string>>({});
  const [editingSecret, setEditingSecret] = useState<{
    key: string;
    scope: "plugin" | "member";
  }>();
  const [secretValue, setSecretValue] = useState("");
  const [uploadSelection, setUploadSelection] = useState<PackageUpload>();
  const [retryingUpload, retrying] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const uploadAbortRef = useRef<AbortController>(null);
  useEffect(() => () => uploadAbortRef.current?.abort(), []);
  const secretInputId = useId();
  const openingSignIn = useRef(false);
  const managementKey = [...catalogKey(p.session), "manage", source, id];

  const packageUpload = useMutation({
    mutationFn: async (zip: PackageUpload) => {
      uploadAbortRef.current?.abort();
      const controller = new AbortController();
      uploadAbortRef.current = controller;
      return stagePackage(p, id, zip, controller.signal);
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: catalogKey(p.session) }),
  });

  const action = useMutation({
    mutationKey: managementKey,
    mutationFn: async (
      name:
        | "unload"
        | "check"
        | "activate"
        | "restart"
        | { enabled: boolean }
        | { restore: string },
    ) => {
      if (name === "unload")
        return localCommand("local.plugin.unloadDev", { pluginId: id });
      const row = data.data;
      if (!row?.canManage || isBuiltIn(source, row))
        throw new Error("This plugin is managed by the workspace release.");
      if (typeof name === "object") {
        if ("enabled" in name)
          return p.command(c.enabled, { pluginId: id, enabled: name.enabled });
        if (
          row.source === "remote" ||
          row.activeReleaseId === name.restore ||
          !row.releases.some((r) => r.id === name.restore)
        )
          throw new Error("Choose an available previous release.");
        return p.command(c.activate, { pluginId: id, releaseId: name.restore });
      }
      if (name === "activate")
        return p.command(c.activate, {
          pluginId: id,
          releaseId: row.latestReleaseId,
        });
      if (name === "restart") return p.command(c.restart, { pluginId: id });
      return p.command(c.updates, { pluginId: id });
    },
    onSuccess: async (_, act) => {
      if (act === "unload") {
        const key = [...catalogKey(p.session), "dev"];
        await client.cancelQueries({ queryKey: key, exact: true });
        client.setQueryData<PluginItem[]>(key, (rows) =>
          rows?.filter((item) => item.id !== id),
        );
      }
      await client.invalidateQueries({ queryKey: catalogKey(p.session) });
    },
  });
  function managePlugin(next: Parameters<typeof action.mutate>[0]) {
    if (!client.isMutating({ mutationKey: managementKey, exact: true }))
      action.mutate(next);
  }

  const changeRunOn = useMutation({
    mutationFn: async (next: PluginRunOn) =>
      p.command(c.setRunOn, {
        pluginId: id,
        runOn: next,
        ...(next === "server" && Object.keys(runOnSecrets).length
          ? { env: runOnSecrets }
          : {}),
      }),
    onError: (error) => {
      if (
        error instanceof CommandError &&
        error.code === "plugin_unavailable"
      ) {
        void client.invalidateQueries({ queryKey: catalogKey(p.session) });
      }
    },
    onSuccess: async () => {
      setPendingRunOn(undefined);
      setRunOnSecrets({});
      await client.invalidateQueries({ queryKey: catalogKey(p.session) });
    },
  });

  const saveSecret = useMutation({
    mutationFn: async ({
      key,
      scope,
      value,
    }: {
      key: string;
      scope: "plugin" | "member";
      value: string;
    }) =>
      scope === "member"
        ? p.command(c.memberSecrets, { pluginId: id, env: { [key]: value } })
        : p.command(c.secrets, { pluginId: id, env: { [key]: value } }),
    onSuccess: async () => {
      setEditingSecret(undefined);
      setSecretValue("");
      await client.invalidateQueries({ queryKey: catalogKey(p.session) });
    },
  });

  const setDefaultExtension = useMutation({
    mutationFn: ({
      extension,
      kind,
    }: {
      extension: string;
      kind: "file" | "folder";
    }) =>
      isIPad()
        ? iPadRequest(c.defaultExtension, { pluginId: id, extension, kind })
        : p.command(c.defaultExtension, { pluginId: id, extension, kind }),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: catalogKey(p.session) }),
  });

  const installedRow = data.data;
  const remoteLogin = useRemoteLogin(
    p.command,
    source === "installed" && installedRow?.source === "remote"
      ? { pluginId: id }
      : undefined,
    installedRow?.connection?.connected === true,
    async () =>
      (await data.refetch({ throwOnError: true })).data?.connection
        ?.connected === true,
  );
  const disconnectRemote = useMutation({
    mutationFn: () => p.command(c.disconnect, { pluginId: id }),
    onMutate: () =>
      notices?.add({ type: "loading", title: "Disconnecting…", timeout: 0 }),
    onSuccess: async (_result, _input, noticeId) => {
      await data.refetch();
      if (noticeId) notices?.close(noticeId);
    },
    onError: (_error, _input, noticeId) => {
      if (noticeId) notices?.close(noticeId);
    },
  });
  async function connectRemote() {
    if (openingSignIn.current || disconnectRemote.isPending) return;
    openingSignIn.current = true;
    const noticeId = notices?.add({
      type: "loading",
      title: "Opening sign-in…",
      timeout: 0,
    });
    try {
      await remoteLogin.connect();
    } finally {
      openingSignIn.current = false;
      if (noticeId) notices?.close(noticeId);
    }
  }

  const deviceHomes = useDeviceHomes(
    p.session,
    installedRow && source === "installed" ? [installedRow] : [],
  );

  // Dev plugins keep a focused local-development details view with Unload.
  if (source === "dev") {
    const devRow = catalog.rows.find(
      (entry) => entry.source === "dev" && entry.item.id === id,
    )?.item;
    if (!devRow) {
      const development = catalog.development;
      return (
        <PluginDetailsScreen
          layout={layout.body}
          section="overview"
          content={
            development.isLoading
              ? { state: "loading" }
              : development.isError
                ? { state: "error", onRetry: () => void development.refetch() }
                : { state: "no-access" }
          }
        />
      );
    }
    const devHome = installedHome(devRow, "dev");
    return (
      <section className="size-full overflow-y-auto">
        <div className="mx-auto flex w-full max-w-200 flex-col gap-6 py-6 px-4 sm:px-6">
          <PluginDetailsHeading
            displayName={devRow.displayName}
            description={devRow.description}
            badge="Dev"
            actions={
              <div className="flex flex-wrap gap-2">
                {devHome === "present" && (
                  <Button
                    variant="outline"
                    onClick={() =>
                      p.navigate(
                        pluginLocation(
                          { source: "dev", pluginId: id, entrypoint: "global" },
                          devRow.displayName,
                        ),
                      )
                    }
                  >
                    Open
                  </Button>
                )}
                <Button
                  variant="outline"
                  disabled={action.isPending}
                  aria-busy={action.isPending}
                  onClick={() => managePlugin("unload")}
                >
                  {action.isPending && <Spinner aria-hidden />}
                  {action.isPending ? "Unloading…" : "Unload"}
                </Button>
              </div>
            }
          >
            <p className="text-sm text-muted-foreground">
              Version {devRow.version}
            </p>
          </PluginDetailsHeading>
          {action.error && (
            <Alert variant="destructive">
              <AlertDescription>{action.error.message}</AlertDescription>
            </Alert>
          )}
          {devRow.runOn !== null &&
            devRow.status !== "disabled" &&
            hasLocalRuntime() && (
              <DeviceDetailsPermission
                key={JSON.stringify([
                  ...catalogKey(p.session),
                  id,
                  devRow.activeReleaseId,
                ])}
                item={devRow}
                dev={{
                  memberName: p.session.member.name,
                  folder:
                    "sourceFolder" in devRow &&
                    typeof devRow.sourceFolder === "string"
                      ? devRow.sourceFolder
                      : undefined,
                }}
                memberId={p.session.member.id}
                workspaceId={p.session.workspace.id}
                refresh={() => void catalog.development.refetch()}
              />
            )}
        </div>{" "}
      </section>
    );
  }

  const noAccess =
    data.isError &&
    data.error instanceof CommandError &&
    (data.error.code === "not_found" || data.error.code === "forbidden");

  const serverPluginsUnavailable =
    installedRow?.serverPlugins?.available === false;
  const serverUnavailableReason = serverPluginsUnavailable
    ? (installedRow?.serverPlugins?.reason ?? "")
    : undefined;

  let content: PluginDetailsContent;
  let header: React.ReactNode;
  let designedPlugin: DesignedPluginDetails | undefined;

  if (noAccess) {
    content = { state: "no-access" };
  } else if (data.isPending) {
    content = { state: "loading" };
  } else if (data.isError || !installedRow) {
    content = { state: "error", onRetry: () => void data.refetch() };
  } else {
    const home = installedHome(installedRow, "installed", deviceHomes.get(id));
    const prepareError =
      installedRow.source === "project" && installedRow.canManage
        ? installedRow.prepareError
        : undefined;
    const updateAvailable = installedRow.updateAvailable && !prepareError;
    const availableRelease =
      installedRow.canManage && updateAvailable
        ? installedRow.releases.find(
            (release) => release.id === installedRow.latestReleaseId,
          )
        : undefined;
    const remoteHistory = remoteReleaseHistory(installedRow);
    const icon = <AppIcon session={p.session} plugin={installedRow} />;
    const overview = {
      entryPoints: formatEntryPoints(installedRow.entrypoints),
      homeWarning: missingHomeWarning(home, installedRow.fileTypes),
      fileTypes: installedRow.fileTypes.map((ft) => ({
        icon: (
          <FileTypeIcon session={p.session} plugin={installedRow} type={ft} />
        ),
        extension: ft.extension,
        kind: ft.kind,
        name: ft.name,
        isDefault: ft.isDefault,
      })),
      tools: formatTools(installedRow.tools),
      skills: installedRow.skills.map((skill) => ({
        name: skill,
        description: "",
      })),
      domains: [...new Set(Object.values(installedRow.csp).flat())],
      connection:
        installedRow.source === "remote" && installedRow.connection
          ? remoteConnection(installedRow.connection)
          : undefined,
    };

    if (isBuiltIn("installed", installedRow)) {
      const builtInPlugin: BuiltInPluginDetails = {
        icon,
        name: installedRow.name,
        displayName: installedRow.displayName,
        description: installedRow.description,
        version: installedRow.version,
        pinned: pins.pins.includes(installedRow.id),
        source: { kind: "included" },
        hasHome: true,
        status: installedRow.status === "error" ? "error" : "enabled",
        overview,
      };
      designedPlugin = builtInPlugin;
    } else {
      const banner: PluginDetailsBanner | undefined =
        installedRow.status === "error"
          ? { kind: "stopped" }
          : prepareError
            ? { kind: "update-failed", reason: prepareError.message }
            : availableRelease
              ? { kind: "update", version: availableRelease.version }
              : undefined;
      const detailsSource: AddedPluginDetails["source"] =
        installedRow.source === "project"
          ? {
              kind: "project",
              projectName: installedRow.projectName ?? "Project",
              folderPath: installedRow.projectPath ?? installedRow.name,
            }
          : installedRow.source === "remote"
            ? { kind: "remote", url: installedRow.remoteUrl ?? "" }
            : { kind: "package", fileName: `${installedRow.name}.zip` };
      const addedPlugin: AddedPluginDetails = {
        icon,
        name: installedRow.name,
        displayName: installedRow.displayName,
        description: installedRow.description,
        version: installedRow.version,
        pinned: pins.pins.includes(installedRow.id),
        source: detailsSource,
        addedBy: installedRow.addedByName ?? "Workspace member",
        addedAt: installedRow.addedAt
          ? releaseDate.format(new Date(installedRow.addedAt))
          : "",
        hasHome: home === "present",
        status: installedRow.status,
        overview,
        releases: remoteHistory
          ? { kind: "remote", items: remoteHistory.items }
          : {
              kind: "local",
              items: installedRow.releases.map((release) => ({
                id: release.id,
                version: release.version,
                source:
                  release.source === "package"
                    ? { kind: "package", hash: release.packageHash }
                    : { kind: "commit", sha: release.commitSha },
                createdBy:
                  release.createdByName ??
                  installedRow.addedByName ??
                  "Workspace member",
                createdAt: releaseDate.format(new Date(release.createdAt)),
                active: release.id === installedRow.activeReleaseId,
              })),
            },
        settings: {
          runOn: installedRow.runOn ?? undefined,
          secretKeys:
            installedRow.runOn === "server" ? installedRow.envKeys : [],
          memberSecretKeys:
            installedRow.runOn === "device" ? installedRow.envKeys : [],
        },
        banner,
      };
      designedPlugin = addedPlugin;
    }

    content = { state: "ready", plugin: designedPlugin };
    header = (
      <FrameHeader>
        <PluginDetailsTabHeader
          layout={layout.header}
          plugin={{
            icon,
            name: installedRow.name,
            displayName: installedRow.displayName,
          }}
          source={designedPlugin.source.kind}
          hasServer={
            installedRow.runOn !== null && installedRow.source !== "remote"
          }
          canManage={installedRow.canManage}
          status={installedRow.status}
          actionPending={action.isPending}
          onCheckForUpdates={
            installedRow.source === "project"
              ? () => managePlugin("check")
              : installedRow.source === "package"
                ? () => {
                    setSection("releases");
                    uploadInputRef.current?.click();
                  }
                : undefined
          }
          onRestart={() => managePlugin("restart")}
          onEnabledChange={(enabled) => managePlugin({ enabled })}
          onRemove={() => setConfirmRemove(true)}
        />
      </FrameHeader>
    );
  }

  const inlineError =
    action.error?.message ||
    setDefaultExtension.error?.message ||
    disconnectRemote.error?.message ||
    remoteLogin.error ||
    pins.error?.message;

  return (
    <div className="flex size-full min-h-0 flex-col">
      <input
        ref={uploadInputRef}
        type="file"
        hidden
        aria-label="Update package ZIP"
        accept=".zip,application/zip"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!file) return;
          const zip = selectPackage(file);
          setUploadSelection(zip);
          packageUpload.mutate(zip);
        }}
      />
      <PluginDetailsScreen
        layout={layout.body}
        header={header}
        content={content}
        section={section}
        displaySettings={
          installedRow?.displayOptions?.length ? (
            <DeviceDisplaySettings
              key={JSON.stringify([...catalogKey(p.session), id])}
              workspaceId={p.session.workspace.id}
              memberId={p.session.member.id}
              pluginId={id}
              options={installedRow.displayOptions}
            />
          ) : undefined
        }
        onSectionChange={(next) => {
          setSection(next);
        }}
        canManage={installedRow?.canManage ?? false}
        canSetDefault={p.session.member.role !== "member"}
        onOpen={() => {
          if (!installedRow) return;
          p.navigate(
            pluginLocation(
              { source: "installed", pluginId: id, entrypoint: "global" },
              installedRow.displayName,
            ),
          );
        }}
        onPinnedChange={(pinned) => {
          if (installedRow) pins.set(installedRow.id, pinned);
        }}
        onOpenSource={() => {
          if (!installedRow?.projectId) return;
          p.navigate(
            {
              kind: "project-files",
              id: JSON.stringify({
                projectId: installedRow.projectId,
                folder: installedRow.projectPath ?? "",
              }),
              title: installedRow.projectName ?? installedRow.displayName,
            },
            { element: "file" },
          );
        }}
        onRestart={() => managePlugin("restart")}
        onUpdate={() => managePlugin("activate")}
        onSetDefault={(extension, kind) =>
          setDefaultExtension.mutate({ extension, kind })
        }
        onConnect={() => void connectRemote()}
        onDisconnect={() => {
          if (!disconnectRemote.isPending) disconnectRemote.mutate();
        }}
        onRestore={(releaseId) => managePlugin({ restore: releaseId })}
        onUploadNewVersion={() => uploadInputRef.current?.click()}
        serverUnavailableReason={serverUnavailableReason}
        onRunOnChange={(next) => {
          if (!installedRow || next === installedRow.runOn) return;
          if (next === "server" && serverPluginsUnavailable) return;
          changeRunOn.reset();
          setRunOnSecrets({});
          setPendingRunOn(next);
        }}
        onChangeSecret={(key, scope) => {
          saveSecret.reset();
          setSecretValue("");
          setEditingSecret({ key, scope });
        }}
        onEnabledChange={(enabled) => managePlugin({ enabled })}
        enabledPending={
          action.isPending &&
          typeof action.variables === "object" &&
          "enabled" in action.variables
        }
        onRemove={() => setConfirmRemove(true)}
        packageNotice={
          section === "releases" &&
          uploadSelection &&
          (packageUpload.error || packageUpload.isPending) ? (
            <div className="flex flex-col gap-2">
              {packageUpload.error && (
                <Alert variant="destructive">
                  <AlertTitle>
                    Couldn't check {uploadSelection.file.name}
                  </AlertTitle>
                  <AlertDescription>
                    {packageUpload.error.message}
                  </AlertDescription>
                </Alert>
              )}
              {packageUpload.isPending && !retryingUpload ? (
                <div role="status" className="flex items-center gap-2 text-sm">
                  <Spinner aria-hidden /> Checking package…
                </div>
              ) : (
                <Button
                  className="self-start"
                  variant="outline"
                  aria-disabled={packageUpload.isPending}
                  aria-busy={packageUpload.isPending}
                  onClick={() => {
                    if (packageUpload.isPending) return;
                    retrying(true);
                    packageUpload.mutate(uploadSelection, {
                      onSettled: () => retrying(false),
                    });
                  }}
                >
                  {packageUpload.isPending ? (
                    <Spinner aria-hidden />
                  ) : (
                    <RotateCwIcon data-icon="inline-start" />
                  )}
                  Try again
                </Button>
              )}
            </div>
          ) : null
        }
        devicePermission={
          installedRow &&
          installedRow.runOn === "device" &&
          installedRow.status !== "disabled" &&
          hasLocalRuntime() && (
            <DeviceDetailsPermission
              key={JSON.stringify([
                ...catalogKey(p.session),
                id,
                installedRow.activeReleaseId,
              ])}
              item={installedRow}
              memberId={p.session.member.id}
              workspaceId={p.session.workspace.id}
              refresh={() => void data.refetch()}
            />
          )
        }
        sectionNotice={
          inlineError ? (
            <Alert variant="destructive">
              <AlertDescription>{inlineError}</AlertDescription>
            </Alert>
          ) : null
        }
      />
      {installedRow && pendingRunOn && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !changeRunOn.isPending) {
              setPendingRunOn(undefined);
              changeRunOn.reset();
            }
          }}
        >
          <ChangeRunOnDialogContent
            plugin={{
              name: installedRow.name,
              displayName: installedRow.displayName,
            }}
            runOn={pendingRunOn}
            secretKeys={pendingRunOn === "server" ? installedRow.envKeys : []}
            secrets={runOnSecrets}
            onSecretsChange={(next) => {
              changeRunOn.reset();
              setRunOnSecrets(next);
            }}
            starting={changeRunOn.isPending}
            startError={changeRunOn.error?.message}
            onConfirm={() => changeRunOn.mutate(pendingRunOn)}
          />
        </AlertDialog>
      )}
      {installedRow && editingSecret && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !saveSecret.isPending) {
              setEditingSecret(undefined);
              saveSecret.reset();
            }
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Change {editingSecret.key}</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <Field>
                <FieldLabel htmlFor={secretInputId} className="font-mono">
                  {editingSecret.key}
                </FieldLabel>
                <Input
                  id={secretInputId}
                  type="password"
                  autoComplete="off"
                  value={secretValue}
                  disabled={saveSecret.isPending}
                  onChange={(event) => setSecretValue(event.target.value)}
                />
              </Field>
              {saveSecret.error && (
                <p role="alert" className="text-sm text-destructive">
                  {saveSecret.error.message}
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={saveSecret.isPending}
                onClick={() => setEditingSecret(undefined)}
              >
                Cancel
              </Button>
              <Button
                disabled={!secretValue || saveSecret.isPending}
                aria-busy={saveSecret.isPending}
                onClick={() =>
                  saveSecret.mutate({
                    key: editingSecret.key,
                    scope: editingSecret.scope,
                    value: secretValue,
                  })
                }
              >
                {saveSecret.isPending && <Spinner aria-hidden />}
                {saveSecret.isPending ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {installedRow && confirmRemove && (
        <RemoveInstalledPlugin
          key={installedRow.id}
          plugin={installedRow}
          connection={p}
          close={() => setConfirmRemove(false)}
        />
      )}
    </div>
  );
}
