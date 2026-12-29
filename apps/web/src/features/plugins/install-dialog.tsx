import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  pluginCommands as c,
  type DirectoryPlugin,
} from "@work-system/protocol/plugins";
import { projectCommands } from "@work-system/protocol/projects";
import {
  AddPluginDialog,
  type AddPluginReview,
  initialAddPluginValues,
  type PluginRunOn,
} from "@work-system/ui/patterns/plugin/plugin-dialogs";
import type { PluginDirectoryProps } from "@work-system/ui/patterns/plugin/plugin-directory";
import { useEffect, useRef, useState } from "react";
import { CommandError } from "../../api";
import type { SidebarProps } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import {
  catalogKey,
  useInstalledCatalog,
  useServerPluginsCapability,
} from "./catalog-data";
import type { PluginItem } from "./gateway";
import { declaredHome } from "./home-status";
import {
  type InspectedPlugin as InspectedPackage,
  inspectPackage,
  type PackageUpload,
  selectPackage,
} from "./package-install";
import {
  canAddRemote,
  inspectRemote,
  remoteConnection,
} from "./remote-install";
import { useRemoteLogin } from "./remote-login";

type InspectedPlugin =
  | InspectedPackage
  | Awaited<ReturnType<typeof inspectRemote>>;
function reviewOf(
  { metadata }: InspectedPlugin,
  directoryEntry?: DirectoryPlugin,
): AddPluginReview {
  const names = {
    global: "Home",
    thread: "Thread",
    file: "File",
    preview: "Preview",
  };
  const entryPoints = metadata.entrypoints.map(({ type, extensions }) =>
    extensions.length && !directoryEntry
      ? names[type] +
        " (" +
        extensions.map((extension) => `.${extension}`).join(", ") +
        ")"
      : names[type],
  );
  // A package menu declares routes into Global before its stdio tools start.
  if (
    metadata.source !== "remote" &&
    metadata.runOn !== null &&
    metadata.menu.length &&
    !entryPoints.includes(names.global)
  )
    entryPoints.unshift(names.global);
  const connection =
    metadata.source === "remote" && metadata.requiresOAuth
      ? remoteConnection(metadata.connection)
      : undefined;
  return {
    plugin: {
      name: metadata.name,
      displayName: metadata.displayName,
      icon: directoryEntry?.icon ? (
        <img
          alt=""
          className="size-full object-contain"
          src={directoryEntry.icon}
        />
      ) : undefined,
    },
    version: metadata.version,
    entryPoints,
    fileTypes: metadata.fileTypes,
    editable: directoryEntry?.editable,
    conditional: directoryEntry?.conditional,
    domains: [...new Set(Object.values(metadata.csp).flat())],
    skillCount: metadata.skillCount,
    noHomeExtension:
      declaredHome(metadata) === "absent"
        ? metadata.fileTypes[0]?.extension
        : undefined,
    kind:
      metadata.source === "remote"
        ? "remote"
        : metadata.runOn === null
          ? "screens"
          : "package",
    connection,
    secretKeys: metadata.envKeys,
  };
}

type InstallProps = SidebarProps & {
  close: () => void;
  onAdded: (plugin: PluginItem) => void;
  onViewPlugin?: (plugin: PluginItem) => void;
};
export function InstallPlugin(p: InstallProps) {
  return isIPad() ? null : <DesktopInstallPlugin {...p} />;
}
function DesktopInstallPlugin(p: InstallProps) {
  const client = useQueryClient();
  const key = catalogKey(p.session);
  const [values, setValues] = useState(initialAddPluginValues);
  const browsing = values.source === "browse";
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [directoryChanged, setDirectoryChanged] = useState(false);
  const listing = useQuery({
    queryKey: [...key, "directory"],
    queryFn: ({ signal }) => p.command(c.browse, {}, signal),
    enabled: browsing,
    staleTime: 60000,
    retry: false,
  });
  // A missing or denied command removes the source. A failed download can be retried.
  const canBrowse = !(
    listing.error instanceof CommandError &&
    (listing.error.code === "unknown_command" ||
      listing.error.status === 403 ||
      listing.error.status === 404)
  );
  const installed = useInstalledCatalog(p.session, browsing && canBrowse);
  const [selection, setSelection] = useState<PackageUpload>();
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [chosenLocation, setRunOn] = useState<PluginRunOn>();
  const serverCapability = useServerPluginsCapability(p.session);
  const serverPluginsUnavailable = serverCapability.data?.available === false;
  const serverUnavailableReason = serverPluginsUnavailable
    ? (serverCapability.data?.reason ?? "")
    : undefined;
  const input = useRef<HTMLInputElement>(null);
  const inspecting = useRef<AbortController>(null);
  useEffect(() => () => inspecting.current?.abort(), []);
  const projects = useQuery({
    queryKey: ["plugin-projects", p.session.workspace.id, p.session.member.id],
    enabled: values.source === "project",
    queryFn: ({ signal }) => p.command(projectCommands.browse, {}, signal),
  });
  const { projectId, folderPath } = values;
  const paths = useQuery({
    queryKey: [...key, "candidates", projectId],
    enabled: values.source === "project" && !!projectId,
    queryFn: ({ signal }) =>
      p.command(c.listCandidates, { projectId: projectId ?? "" }, signal),
  });
  const inspect = useMutation({
    networkMode: "always",
    mutationFn: async ({
      signal,
      entry,
    }: {
      signal: AbortSignal;
      entry?: DirectoryPlugin;
    }): Promise<InspectedPlugin> => {
      signal.throwIfAborted();
      if (entry) {
        const source = {
          source: "directory",
          name: entry.name,
          packageHash: entry.sha256,
        } as const;
        const metadata = await p.command(c.inspect, source, signal);
        signal.throwIfAborted();
        if (
          metadata.source !== "package" ||
          metadata.name !== entry.name ||
          metadata.packageHash !== entry.sha256 ||
          metadata.version !== entry.version ||
          metadata.runOn !== null
        )
          throw Error("The package does not match the plugin you selected.");
        return { source, metadata };
      }
      if (values.source === "package") {
        if (!selection) throw new Error("Choose a .zip file.");
        return inspectPackage(p, selection, signal);
      }
      if (values.source === "remote")
        return inspectRemote(
          p.command,
          values.serverUrl,
          values.remoteName,
          signal,
        );
      if (
        values.source !== "project" ||
        !projectId ||
        folderPath === null ||
        !paths.data?.paths.includes(folderPath)
      )
        throw new Error("Choose a project folder.");
      const metadata = await p.command(
        c.inspect,
        { projectId, path: folderPath },
        signal,
      );
      signal.throwIfAborted();
      if (
        metadata.source !== "project" ||
        metadata.projectId !== projectId ||
        metadata.path !== folderPath
      )
        throw new Error("The server did not verify this project folder.");
      return {
        metadata,
        source: {
          projectId,
          path: metadata.path,
          commitSha: metadata.commitSha,
        },
      };
    },
    onError: (error, { signal, entry }) => {
      if (signal.aborted) return;
      if (
        entry &&
        error instanceof CommandError &&
        error.code === "revision_changed"
      ) {
        reloadDirectory();
        return;
      }
      if (
        values.source === "remote" &&
        error instanceof CommandError &&
        error.code === "name_taken"
      )
        setValues((current) => ({
          ...current,
          remoteName: current.remoteName ?? "",
        }));
    },
  });
  const remote =
    inspect.data?.metadata.source === "remote" ? inspect.data : undefined;
  const remoteReview = useQuery({
    queryKey: [
      ...key,
      "draft-connection",
      values.serverUrl,
      values.remoteName ?? "",
    ],
    enabled: !!remote && !!remote.metadata.requiresOAuth,
    initialData: remote,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: "always",
    queryFn: ({ signal }) =>
      inspectRemote(p.command, values.serverUrl, values.remoteName, signal),
  });
  const inspected =
    remote && remoteReview.data ? remoteReview.data : inspect.data;
  const defaultRunOn = serverPluginsUnavailable
    ? "device"
    : (inspected?.metadata.runOn ?? "device");
  const runOn: PluginRunOn =
    serverPluginsUnavailable && chosenLocation === "server"
      ? "device"
      : (chosenLocation ?? defaultRunOn);
  const login = useRemoteLogin(
    p.command,
    remote?.metadata.requiresOAuth
      ? { url: values.serverUrl.trim() }
      : undefined,
    inspected?.metadata.connection?.connected === true,
    async () => {
      const result = await remoteReview.refetch({ throwOnError: true });
      return result.data?.metadata.connection?.connected === true;
    },
  );
  const add = useMutation({
    networkMode: "always",
    mutationFn: async (inspected: InspectedPlugin) => {
      if (
        "source" in inspected.source &&
        inspected.source.source === "remote"
      ) {
        if (!canAddRemote(inspected.metadata))
          throw new Error(
            "Connect your account before adding this MCP server.",
          );
        return p.command(c.add, inspected.source);
      }
      return p.command(c.add, {
        ...inspected.source,
        ...(inspected.metadata.runOn !== null ? { runOn } : {}),
        env:
          inspected.metadata.runOn !== null && runOn === "server"
            ? secrets
            : {},
      });
    },
    onError: (error, inspected) => {
      if (
        "source" in inspected.source &&
        inspected.source.source === "directory" &&
        error instanceof CommandError &&
        error.code === "revision_changed"
      ) {
        reloadDirectory();
        return;
      }
      if (
        error instanceof CommandError &&
        error.code === "plugin_unavailable"
      ) {
        void client.invalidateQueries({ queryKey: key });
      }
      if (
        "source" in inspected.source &&
        inspected.source.source === "remote" &&
        error instanceof CommandError &&
        error.code === "name_taken"
      ) {
        const name = inspected.source.name;
        inspect.reset();
        setValues((current) => ({ ...current, remoteName: name }));
      }
    },
    onSuccess: (added) => {
      void client.invalidateQueries({ queryKey: key });
      p.close();
      p.onAdded(added);
    },
  });
  function reloadDirectory() {
    // Discard the old approval target even when the refresh fails or the entry disappears.
    inspect.reset();
    add.reset();
    setDirectoryChanged(true);
    void listing.refetch();
  }
  function resetReview() {
    inspecting.current?.abort();
    client.removeQueries({
      queryKey: [
        ...key,
        "draft-connection",
        values.serverUrl,
        values.remoteName ?? "",
      ],
    });
    inspect.reset();
    add.reset();
    setSecrets({});
    setRunOn(undefined);
  }
  function choose(file: File) {
    if (values.source !== "package" || inspect.isPending || inspected) return;
    resetReview();
    setSelection(selectPackage(file));
    setValues({
      ...values,
      source: "package",
      packageFile: { name: file.name, size: file.size },
    });
  }
  function close() {
    if (!add.isPending) {
      inspecting.current?.abort();
      // Resizing or dismissing a rail preview can unmount the original trigger.
      // Let the dialog restore focus first, then precede the sidebar toggle fallback.
      const sidebar = input.current?.closest(".ws-side");
      if (sidebar) {
        requestAnimationFrame(() => {
          if (document.activeElement !== document.body) return;
          const launcher = sidebar.querySelector<HTMLButtonElement>(
            "button[data-add-plugin]:enabled",
          );
          const target = launcher?.getClientRects().length
            ? launcher
            : sidebar.querySelector<HTMLButtonElement>(
                'button[data-app-id="custom-apps"]:enabled',
              );
          target?.focus({ preventScroll: true });
        });
      }
      p.close();
    }
  }
  const denied = browsing && !canBrowse;
  useEffect(() => {
    if (!denied || add.isPending) return;
    inspecting.current?.abort();
    inspect.reset();
    add.reset();
    setValues((current) => ({ ...current, source: "project" }));
  }, [denied, add.isPending, inspect.reset, add.reset]);

  function check(entry?: DirectoryPlugin) {
    if (inspect.isPending || !!entry !== browsing || denied) return;
    inspecting.current?.abort();
    const controller = new AbortController();
    inspecting.current = controller;
    inspect.mutate({ signal: controller.signal, entry });
  }

  const rows = installed.data ?? [];
  const directoryError =
    listing.error?.message ??
    installed.error?.message ??
    (listing.isPaused || installed.isPaused
      ? "Couldn't load the plugin directory. Check your connection and try again."
      : undefined);
  const entries =
    directoryError || (directoryChanged && listing.fetchStatus !== "idle")
      ? undefined
      : listing.data?.plugins;
  const directory: PluginDirectoryProps | undefined = canBrowse
    ? {
        items: entries ?? [],
        installed: rows,
        pending: inspect.isPending ? inspect.variables.entry?.name : undefined,
        problem:
          inspect.isError && inspect.variables.entry
            ? {
                name: inspect.variables.entry.name,
                message: inspect.error.message,
              }
            : undefined,
        directoryChanged,
        loading: !entries || installed.isPending,
        error: directoryError,
        search,
        category,
        onCategory: setCategory,
        onSearch: setSearch,
        onView: (name) => {
          const plugin = rows.find((row) => row.name === name);
          if (plugin && browsing && !inspect.isPending)
            p.onViewPlugin?.(plugin);
        },
        onRetry: () => {
          inspect.reset();
          void listing.refetch();
          void installed.refetch();
        },
        onSelect: (name) => {
          const entry = entries?.find((row) => row.name === name);
          if (
            !entry ||
            !installed.isSuccess ||
            rows.some((row) => row.name === name)
          )
            return;
          setDirectoryChanged(false);
          check(entry);
        },
      }
    : undefined;
  const sourceError =
    inspect.error ??
    add.error ??
    (values.source === "project" ? (projects.error ?? paths.error) : null);
  return (
    <>
      <input
        ref={input}
        hidden
        type="file"
        accept=".zip,application/zip"
        aria-label="Package ZIP"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) choose(file);
        }}
      />
      <AddPluginDialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
        workspaceName={p.session.workspace.name}
        directory={directory}
        content={
          inspected && (!denied || add.isPending)
            ? {
                step: "review",
                review: reviewOf(inspected, inspect.variables?.entry),
                runOn,
                secrets,
                starting: add.isPending,
                startError:
                  (add.error?.message ?? login.error) ||
                  remoteReview.error?.message,
              }
            : {
                step: "source",
                values,
                projects: projects.data?.projects ?? [],
                folders:
                  projects.isError || paths.isError
                    ? null
                    : (paths.data?.paths ?? null),
                checking: inspect.isPending,
                problems: !browsing && sourceError ? [sourceError.message] : [],
              }
        }
        onValuesChange={(next) => {
          resetReview();
          setValues(
            next.serverUrl !== values.serverUrl
              ? { ...next, remoteName: undefined }
              : next,
          );
        }}
        onChooseFile={() => input.current?.click()}
        onDropFile={choose}
        onCancel={close}
        onContinue={() => check()}
        onConnect={() => void login.connect()}
        onBack={resetReview}
        onSecretsChange={(next) => {
          add.reset();
          setSecrets(next);
        }}
        serverUnavailableReason={serverUnavailableReason}
        onRunOnChange={(next) => {
          add.reset();
          if (next === "server" && serverPluginsUnavailable) {
            setRunOn("device");
            return;
          }
          setRunOn(next);
          setSecrets({});
        }}
        onAdd={() => {
          if (inspected && !denied && !add.isPending) add.mutate(inspected);
        }}
      />
    </>
  );
}
