import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { settingsCommands as settings } from "@work-system/protocol/account-settings";
import { conversationCommands } from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  createToastManager,
  Toaster,
  useToastManager,
} from "@work-system/ui/components/ui/toast";
import {
  type BannerPermission,
  type BannerSetting,
  NotificationSettings,
} from "@work-system/ui/screens/notifications/notification-settings";
import {
  ChangeEmailDialogContent,
  type ChangeEmailValues,
  ChangePasswordDialogContent,
  type ChangePasswordValues,
  ProfileSettings,
  SessionsSettings,
  SignInSettings,
} from "@work-system/ui/screens/settings/account-settings";
import type { SettingsSection } from "@work-system/ui/screens/settings/settings-dialog";
import { WorkspaceGeneralSettings } from "@work-system/ui/screens/settings/workspace-settings";
import { type ReactNode, useEffect, useState } from "react";
import { notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { canManageIntegratedServer } from "../../registered-workspaces";
import { key as conversationKey } from "../conversations/data";
import { projectKey } from "../projects/data";
import { GitHubSettings } from "../projects/github";
import { searchScope } from "../search/queries";
import { WorkspaceArchivedDatabases } from "../structured-data/archived-databases";
import { WorkspaceAbout } from "./about";
import { messageError } from "./access-form";
import {
  accountKey,
  commands,
  type Identity,
  isErrorCode,
  type Member,
} from "./api";
import { ReadFailure, retryingRead } from "./fields";
import { GitHubAccount } from "./github";
import { useAccountEvents } from "./live";
import { ServerSettings } from "./server-settings";

type Peer = Pick<ScreenProps, "session" | "command" | "navigate">;
export type AccountSection = Extract<
  SettingsSection,
  | "about"
  | "profile"
  | "sign-in"
  | "sessions"
  | "github"
  | "notifications"
  | "workspace-general"
  | "workspace-server"
  | "workspace-github"
  | "archived-databases"
>;
export function isAccountSection(s: unknown): s is AccountSection {
  return (
    s === "about" ||
    s === "profile" ||
    s === "sign-in" ||
    s === "sessions" ||
    s === "github" ||
    s === "notifications" ||
    s === "workspace-general" ||
    s === "workspace-server" ||
    s === "workspace-github" ||
    s === "archived-databases"
  );
}
function useSaveFeedback() {
  const notices = useToastManager();
  return {
    saved: () => notices.add({ title: "Saved", type: "success" }),
    failed: (error: Error, retry?: () => void) => {
      notifyFailure(
        notices,
        "Couldn't save this setting.",
        error,
        retry,
        error.message,
      );
    },
  };
}
function readPhoto(file: File) {
  if (
    !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
    file.size > 5 * 1024 * 1024
  )
    throw new Error("Choose a PNG, JPEG or WebP photo up to 5 MB.");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("Could not read this photo."));
    reader.onerror = () => reject(new Error("Could not read this photo."));
    reader.readAsDataURL(file);
  });
}
function Names({
  workspace,
  identity,
  command,
  refresh,
}: {
  workspace: boolean;
  identity: Identity;
  command: Peer["command"];
  refresh: () => Promise<void>;
}) {
  const client = useQueryClient();
  const feedback = useSaveFeedback();
  const name = workspace ? identity.workspace.name : identity.member.name;
  const [draft, setDraft] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: async () => {
      if (workspace)
        await command(settings.rename, { name: (draft ?? name).trim() });
      else await command(settings.profile, { name: (draft ?? name).trim() });
    },
    onSuccess: async () => {
      await refresh();
      setDraft(null);
      feedback.saved();
    },
    onError: (error) => {
      setDraft(null);
      feedback.failed(error);
    },
  });
  const photo = useMutation({
    mutationFn: async (file: File | null) =>
      command(settings.profile, { photo: file ? await readPhoto(file) : null }),
    gcTime: 0,
    onSuccess: () => {
      // These views cache their own copies of the member image. Refresh them
      // even if the socket misses the member.updated event during reconnect.
      const access = { session: identity, command };
      const conversations = conversationKey(access);
      const search = searchScope(access);
      const databases = ["rdb", identity.workspace.id, identity.member.id];
      for (const queryKey of [
        [...conversations, "members"],
        [...conversations, "channel-members"],
        [...conversations, "channel"],
        [...conversations, "dm"],
        [...conversations, "notices"],
        [...projectKey(access), commands.listMembers.name],
        [...search, "filter-members"],
        [...search, "filter-direct"],
        [...databases, "members"],
        [...databases, "member-candidates"],
      ])
        void client.invalidateQueries({ queryKey });
      return refresh();
    },
    onError: (error, file) => {
      feedback.failed(error, () => {
        photo.mutate(file);
      });
    },
  });
  const save = () => {
    if (!update.isPending) update.mutate();
  };
  const edit = (value: string) => {
    update.reset();
    setDraft(value);
  };
  if (workspace)
    return (
      <WorkspaceGeneralSettings
        workspaceName={name}
        draftName={draft ?? name}
        onDraftNameChange={edit}
        onSave={save}
        saving={update.isPending}
        error={update.error?.message}
      />
    );
  return (
    <ProfileSettings
      name={name}
      avatarUrl={identity.member.avatar ?? undefined}
      draftName={draft ?? name}
      onDraftNameChange={edit}
      onSaveName={save}
      savingName={update.isPending}
      nameError={update.error?.message}
      onUploadPhoto={(file) => photo.mutate(file)}
      onRemovePhoto={() => photo.mutate(null)}
      photoPending={photo.isPending}
      photoError={photo.error?.message}
    />
  );
}
function SignInSection({
  member,
  command,
  refresh,
}: {
  member: Member;
  command: Peer["command"];
  refresh: () => Promise<void>;
}) {
  const feedback = useSaveFeedback();
  const [view, setView] = useState<"email" | "password" | null>(null);
  const [email, setEmail] = useState<ChangeEmailValues>({
      email: "",
      currentPassword: "",
    }),
    [password, setPassword] = useState<ChangePasswordValues>({
      currentPassword: "",
      newPassword: "",
    });
  const close = () => {
    setView(null);
    setEmail({ email: "", currentPassword: "" });
    setPassword({ currentPassword: "", newPassword: "" });
  };
  const save = useMutation({
    mutationFn: async () => {
      if (view === "email")
        await command(settings.email, { ...email, email: email.email.trim() });
      if (view === "password") await command(settings.password, password);
    },
    onSuccess: async () => {
      await refresh();
      close();
      feedback.saved();
    },
    onError: feedback.failed,
  });
  const open = (next: "email" | "password") => {
    save.reset();
    setView(next);
  };
  const invalid = isErrorCode(save.error, "invalid_credentials");
  const pending = save.isPending;
  const error = invalid ? "invalid_credentials" : messageError(save.error);
  return (
    <>
      <SignInSettings
        email={member.email}
        onChangeEmail={() => open("email")}
        onChangePassword={() => open("password")}
      />
      {view && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v && !pending) close();
          }}
        >
          {view === "email" ? (
            <ChangeEmailDialogContent
              values={email}
              onValuesChange={setEmail}
              onSubmit={() => {
                if (!pending) save.mutate();
              }}
              pending={pending}
              onCancel={close}
              error={
                isErrorCode(save.error, "email_taken") ? "email_taken" : error
              }
            />
          ) : (
            <ChangePasswordDialogContent
              values={password}
              onValuesChange={setPassword}
              onSubmit={() => {
                if (!pending) save.mutate();
              }}
              pending={pending}
              onCancel={close}
              error={error}
            />
          )}
        </Dialog>
      )}
    </>
  );
}
function Devices({ session, command }: Peer) {
  const feedback = useSaveFeedback();
  const client = useQueryClient(),
    key = [...accountKey(session), "sessions"];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => command(settings.sessions, {}, signal),
  });
  const mutationKey = [...key, "end"];
  const pending = useMutationState({
    filters: { mutationKey, exact: true, status: "pending" },
    select: ({ state }) => state.variables,
  }).filter((id) => typeof id === "string");
  const end = useMutation({
    mutationKey,
    mutationFn: (id: string) =>
      command(
        settings.endSession,
        id === "others" ? { others: true } : { sessionId: id },
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
    onError: (error, id) => feedback.failed(error, () => endSession(id)),
  });
  function endSession(id: string) {
    if (!client.isMutating({ mutationKey, exact: true })) end.mutate(id);
  }
  return (
    <SessionsSettings
      content={
        query.error || retryingRead(query)
          ? {
              state: "error",
              retrying: query.isFetching,
              onRetry: () => void query.refetch(),
            }
          : query.data
            ? { state: "ready", sessions: query.data.sessions }
            : { state: "loading" }
      }
      onSignOut={endSession}
      onSignOutOthers={() => endSession("others")}
      pending={pending}
    />
  );
}
function Notifications({ session, command }: Peer) {
  const feedback = useSaveFeedback();
  const client = useQueryClient(),
    key = [...accountKey(session), "conversation-prefs"];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      command(conversationCommands.preferences, {}, signal),
  });
  const [permission, setPermission] = useState<BannerPermission>();
  const [permissionError, setPermissionError] = useState("");
  const [undecided, setUndecided] = useState(false);
  const native = window.workSystemNotifications;
  useEffect(() => {
    let disposed = false,
      revision = 0;
    async function read() {
      const current = ++revision;
      try {
        let next: BannerPermission | undefined;
        let nativeUndecided = false;
        if (
          !native ||
          !("permissionStatus" in native) ||
          typeof native.permissionStatus !== "function"
        )
          throw new Error(
            "Check notification permission in System Settings › Notifications.",
          );
        const result: unknown = await native.permissionStatus();
        if (result === "not-determined") {
          nativeUndecided = true;
        } else if (result === "granted" || result === "denied")
          next = result === "granted" ? "granted" : "desktop-denied";
        else throw new Error("Could not read device permission.");
        if (!disposed && current === revision) {
          setPermission(next);
          setUndecided(nativeUndecided);
          setPermissionError("");
        }
      } catch (error) {
        if (!disposed && current === revision) {
          setPermission(undefined);
          setPermissionError(
            error instanceof Error
              ? error.message
              : "Could not read device permission.",
          );
        }
      }
    }
    void read();
    window.addEventListener("focus", read);
    return () => {
      disposed = true;
      window.removeEventListener("focus", read);
    };
  }, [native]);
  const bannerMutationKey = [...key, "set-banner"];
  const change = useMutation({
    mutationKey: bannerMutationKey,
    mutationFn: (banner: BannerSetting) =>
      command(conversationCommands.setBanner, { banner }),
    onMutate: async (banner) => {
      await client.cancelQueries({ queryKey: key });
      const previous = client.getQueryData<NonNullable<typeof query.data>>(key);
      if (previous) client.setQueryData(key, { ...previous, banner });
      return previous?.banner;
    },
    onError: (error, attempted, previous) => {
      if (previous !== undefined)
        client.setQueryData<NonNullable<typeof query.data>>(key, (current) =>
          current?.banner === attempted
            ? { ...current, banner: previous }
            : current,
        );
      feedback.failed(error, () => {
        change.mutate(attempted);
      });
    },
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  async function openSystemSettings() {
    try {
      if (
        !native ||
        !("openSettings" in native) ||
        typeof native.openSettings !== "function"
      )
        throw new Error("Open Work System in macOS Notification settings.");
      await native.openSettings();
    } catch (error) {
      setPermissionError(
        error instanceof Error
          ? error.message
          : "Could not open System Settings.",
      );
    }
  }
  return (
    <>
      {query.error || retryingRead(query) ? (
        <ReadFailure query={query} />
      ) : (
        query.isPending && <p role="status">Loading notifications…</p>
      )}
      {query.data && (
        <NotificationSettings
          value={query.data.banner}
          saveState={
            change.isPending
              ? { state: "saving" }
              : change.isError
                ? { state: "error", attemptedValue: change.variables }
                : undefined
          }
          permission={permission}
          onValueChange={(next) => {
            if (
              client.isMutating({ mutationKey: bannerMutationKey, exact: true })
            )
              return;
            if (
              next !== query.data.banner ||
              (change.isError && next === change.variables)
            )
              change.mutate(next);
          }}
          onOpenSystemSettings={() => void openSystemSettings()}
        />
      )}
      {undecided &&
        native &&
        "requestPermission" in native &&
        typeof native.requestPermission === "function" && (
          <Button
            className="justify-self-start"
            variant="outline"
            onClick={async () => {
              try {
                if (
                  !("requestPermission" in native) ||
                  typeof native.requestPermission !== "function"
                )
                  return;
                const result = await native.requestPermission();
                if (result === "granted" || result === "denied") {
                  setUndecided(false);
                  setPermission(
                    result === "granted" ? "granted" : "desktop-denied",
                  );
                }
              } catch (error) {
                setPermissionError(
                  error instanceof Error
                    ? error.message
                    : "Could not request device permission.",
                );
              }
            }}
          >
            Allow notifications
          </Button>
        )}
      {permissionError && (
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          {permissionError}
        </p>
      )}
    </>
  );
}
export function AccountSettingsSection(
  props: Peer & { section: AccountSection },
) {
  if (props.section === "about") return <WorkspaceAbout />;
  if (props.section === "archived-databases")
    return <WorkspaceArchivedDatabases {...props} />;
  return <MemberSettingsSection {...props} section={props.section} />;
}

function MemberSettingsSection({
  section,
  ...props
}: Peer & {
  section: Exclude<AccountSection, "about" | "archived-databases">;
}) {
  const { session, command } = props;
  const [manager] = useState(() => createToastManager());
  const client = useQueryClient(),
    key = accountKey(session);
  useAccountEvents(props);
  const me = useQuery({
    queryKey: [...key, "me"],
    queryFn: ({ signal }) => command(commands.getSession, {}, signal),
  });
  const refresh = () => client.invalidateQueries({ queryKey: key });
  if (me.error || retryingRead(me)) return <ReadFailure query={me} />;
  if (!me.data)
    return (
      <div role="status" aria-label="Loading settings" className="grid gap-2">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  const identity = me.data,
    screen = {
      ...props,
      session: identity,
      setTitle: () => {},
      location: {
        kind: section === "workspace-github" ? "github-workspace" : "github",
      },
    };
  let body: ReactNode;
  switch (section) {
    case "profile":
      body = (
        <Names
          key="profile"
          workspace={false}
          identity={identity}
          command={command}
          refresh={refresh}
        />
      );
      break;
    case "workspace-general":
      body =
        identity.member.role !== "member" ? (
          <Names
            key="workspace"
            workspace
            identity={identity}
            command={command}
            refresh={refresh}
          />
        ) : (
          <p>This page doesn't exist or you don't have access.</p>
        );
      break;
    case "sign-in":
      body = (
        <SignInSection
          command={command}
          member={identity.member}
          refresh={refresh}
        />
      );
      break;
    case "sessions":
      body = <Devices {...props} />;
      break;
    case "notifications":
      body = <Notifications {...props} />;
      break;
    case "workspace-server":
      body = canManageIntegratedServer(identity) ? (
        <ServerSettings
          key={JSON.stringify(key)}
          session={identity}
          command={command}
        />
      ) : (
        <p>This page doesn't exist or you don't have access.</p>
      );
      break;
    case "workspace-github":
      body = <GitHubSettings {...screen} />;
      break;
    case "github":
      body = <GitHubAccount {...screen} />;
      break;
  }
  return <Toaster toastManager={manager}>{body}</Toaster>;
}
