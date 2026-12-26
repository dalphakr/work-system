import { useQueryClient } from "@tanstack/react-query";
import { accountCommands as account } from "@work-system/protocol/account";
import { settingsCommands } from "@work-system/protocol/account-settings";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  GlobeIcon,
  InfoIcon,
  LogOutIcon,
  MoonIcon,
  Settings2Icon,
  SunIcon,
  UserRoundIcon,
} from "lucide-react";
import { useState } from "react";
import { parseWorkspaceLink, type WorkspaceLink } from "./address";
import {
  type CommandOutput,
  RequestError,
  type Session,
  Workspace,
} from "./api";
import { native, type Platform } from "./native";
import { Avatar, Confirm, Group, Header, Page, Problem, Row } from "./ui";
import { useApp, useTask } from "./workspace";

export type OpenWorkspace = {
  api: Workspace;
  session: Session;
  link?: WorkspaceLink;
};
type Info = CommandOutput<typeof account.getInfo>;
type Credentials = {
  api: Workspace;
  info: Info;
  account?: WorkspaceLink["account"];
  email?: string;
  destination?: WorkspaceLink["destination"];
};

export async function restore(
  api: Workspace,
): Promise<OpenWorkspace | Credentials> {
  try {
    return { api, session: await api.call(account.getSession, {}) };
  } catch (error) {
    if (!(error instanceof RequestError && error.status === 401)) throw error;
    return { api, info: await api.call(account.getInfo, {}) };
  }
}

export function Connect({
  platform,
  saved,
  open,
  problem,
  origin,
}: {
  platform: Platform;
  saved?: Credentials;
  open: (value: OpenWorkspace) => void;
  problem?: unknown;
  origin?: string;
}) {
  const task = useTask();
  const [pending, setPending] = useState(saved);
  const [address, setAddress] = useState(saved?.api.origin ?? origin ?? "");
  const [local, setLocal] = useState(false);
  const [email, setEmail] = useState(saved?.email ?? "");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [recover, setRecover] = useState(false);
  const [message, setMessage] = useState("");
  const [edited, setEdited] = useState(false);
  const invite = pending?.account?.action === "invite";
  const reset = pending?.account?.action === "reset";
  const mode = invite
    ? "Accept invitation"
    : reset
      ? "Set a new password"
      : recover
        ? "Reset password"
        : "Sign in";
  async function connect() {
    const link = parseWorkspaceLink(address);
    if (link.insecure && !local)
      throw new Error("Confirm that you trust this local network.");
    const api = new Workspace(link.origin, platform);
    await native("bind", { origin: link.origin, localConfirmed: local });
    const info = await api.call(account.getInfo, {});
    if (info.setupRequired || info.workspaceModelRequired)
      throw new Error(
        "Finish workspace setup on the server before signing in.",
      );
    let user = "";
    if (link.account?.action === "invite")
      user = (await api.call(account.getInvite, { token: link.account.token }))
        .email;
    if (link.account?.action === "reset")
      user = (
        await api.call(settingsCommands.getReset, { token: link.account.token })
      ).email;
    setEmail(user);
    setAddress(link.origin);
    setPassword("");
    setName("");
    setPending({
      api,
      info,
      account: link.account,
      destination: link.destination,
    });
  }
  async function submit() {
    if (!pending) return connect();
    const { api, account: link } = pending;
    setMessage("");
    if (recover) {
      await api.call(settingsCommands.requestReset, { email });
      setRecover(false);
      setMessage(
        "Check your inbox. Paste the reset link in the workspace address field.",
      );
      return;
    }
    if (link?.action === "reset") {
      await api.call(settingsCommands.reset, {
        token: link.token,
        newPassword: password,
      });
      setPassword("");
      setPending({ ...pending, account: undefined });
      setMessage("Password updated. Sign in to continue.");
      return;
    }
    if (link?.action === "invite")
      await api.call(account.acceptInvite, {
        token: link.token,
        name: name.trim(),
        password,
        ...api.device,
      });
    else
      await api.call(account.signIn, {
        email: email.trim(),
        password,
        ...api.device,
      });
    setPassword("");
    open({
      api,
      session: await api.call(account.getSession, {}),
      link: {
        origin: api.origin,
        insecure: false,
        destination: pending.destination,
      },
    });
  }
  return (
    <main className="m-auth">
      <div className="m-auth-inner">
        <div className="m-wordmark">
          <img alt="" src="./icon.png" width="36" height="36" />
          Work System
        </div>
        <form
          className="m-form"
          onSubmit={(e) => {
            e.preventDefault();
            task.run(submit);
          }}
        >
          <h1>{pending ? mode : "Connect to a workspace"}</h1>
          {pending ? (
            <button
              className="m-address"
              type="button"
              disabled={task.pending}
              onClick={() => {
                setEdited(true);
                setRecover(false);
                setMessage("");
                setPending(undefined);
                setPassword("");
                task.reset();
              }}
            >
              <GlobeIcon aria-hidden size={18} />
              <span>
                {pending.info.workspace?.name || "Workspace"}
                <small>{pending.api.origin}</small>
              </span>
              <ChevronDownIcon size={16} />
            </button>
          ) : null}
          {!pending ? (
            <>
              <label>
                Workspace address
                <input
                  placeholder="team.example.com"
                  autoComplete="url"
                  spellCheck={false}
                  autoCapitalize="none"
                  inputMode="url"
                  value={address}
                  required
                  onChange={(e) => {
                    setAddress(e.target.value);
                    setLocal(false);
                    setEdited(true);
                    task.reset();
                  }}
                />
                <small>
                  Use your workspace URL, invitation or password reset link.
                </small>
              </label>
              {/^http:\/\//i.test(address.trim()) && (
                <label className="m-check">
                  <input
                    type="checkbox"
                    checked={local}
                    onChange={(e) => setLocal(e.target.checked)}
                  />
                  I trust this network. HTTP sends data without encryption.
                </label>
              )}
            </>
          ) : (
            <>
              <label>
                Email
                <input
                  type="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="username"
                  readOnly={invite || reset}
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              {invite && (
                <label>
                  Name
                  <input
                    required
                    autoComplete="name"
                    value={name}
                    maxLength={100}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              )}
              {!recover && (
                <label>
                  {reset ? "New password" : "Password"}
                  <input
                    required
                    minLength={invite || reset ? 8 : 1}
                    maxLength={128}
                    type="password"
                    autoComplete={
                      reset || invite ? "new-password" : "current-password"
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
              )}
            </>
          )}
          {message && <p role="status">{message}</p>}
          <Problem error={task.error ?? (!edited && problem)} />
          <button className="m-primary" disabled={task.pending} type="submit">
            {task.pending ? "Please wait…" : pending ? mode : "Continue"}
            {!pending && <ArrowRightIcon size={17} />}
          </button>
          {pending && !invite && !reset && pending.info.emailEnabled && (
            <button
              type="button"
              disabled={task.pending}
              className="m-ghost"
              onClick={() => {
                task.reset();
                setRecover(!recover);
                setMessage("");
                setPassword("");
              }}
            >
              {recover ? "Back to sign in" : "Forgot password?"}
            </button>
          )}
        </form>
      </div>
    </main>
  );
}

export function WorkspaceMenu() {
  const { me, api, go, show } = useApp();
  return (
    <>
      <Group>
        <div className="m-account">
          <Avatar size={40} name={me.member.name} url={me.member.avatar} />
          <div>
            <strong>{me.member.name}</strong>
            <small>{me.member.email}</small>
          </div>
        </div>
      </Group>
      <Group>
        <Row
          label={me.workspace.name}
          detail={api.origin}
          icon={GlobeIcon}
          trail={<CheckIcon size={16} />}
        />
        <Row
          label="Settings"
          icon={Settings2Icon}
          arrow
          onClick={() => go({ kind: "settings" })}
        />
      </Group>
      <Group>
        <Row
          icon={LogOutIcon}
          label="Sign out"
          danger
          onClick={() => show("Sign out?", <SignOut />, { nested: true })}
        />
      </Group>
    </>
  );
}

export function SignOut() {
  const { signOut, me } = useApp();
  const task = useTask();
  return (
    <Confirm
      description={
        "Sign out of " +
        me.workspace.name +
        " on this device? You can connect to another workspace after signing out."
      }
      action="Sign out"
      danger
      onAccept={() => task.run(signOut)}
      pending={task.pending}
      error={task.error}
    />
  );
}

export function Settings() {
  const { appearance, setAppearance, api, me, show, go } = useApp();
  const cache = useQueryClient();
  const task = useTask();
  const [name, setName] = useState(me.member.name);
  async function save(photo?: string | null) {
    await api.call(
      settingsCommands.profile,
      photo === undefined ? { name: name.trim() } : { photo },
    );
    await cache.invalidateQueries();
  }
  return (
    <Page header={<Header title="Settings" />}>
      <div className="m-form">
        <h2>Profile</h2>
        <div className="m-photo">
          <Avatar size={56} name={me.member.name} url={me.member.avatar} />
          <label className="m-outline">
            Upload photo
            <input
              type="file"
              aria-label="Upload photo"
              className="sr-only"
              disabled={task.pending}
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                task.run(async () => {
                  if (
                    file.size > 5 * 1024 * 1024 ||
                    !/^image\/(png|jpeg|webp)$/.test(file.type)
                  )
                    throw new Error(
                      "Choose a PNG, JPEG or WebP image up to 5 MB.",
                    );
                  const data = await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result));
                    reader.onerror = () =>
                      reject(new Error("Couldn't read this photo."));
                    reader.readAsDataURL(file);
                  });
                  await save(data);
                });
              }}
            />
          </label>
          {me.member.avatar && (
            <button
              type="button"
              className="m-ghost"
              onClick={() => task.run(() => save(null))}
              disabled={task.pending}
            >
              Remove
            </button>
          )}
        </div>
        <label>
          Name
          <div className="m-inline">
            <input
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              className="m-outline"
              type="button"
              disabled={
                !name.trim() || name.trim() === me.member.name || task.pending
              }
              onClick={() => task.run(() => save())}
            >
              Save
            </button>
          </div>
        </label>
        <small>{me.member.email}</small>
        <Problem error={task.error} />
      </div>
      <Group title="Appearance">
        {(["system", "light", "dark"] as const).map((v) => (
          <Row
            key={v}
            icon={
              v === "dark" ? MoonIcon : v === "light" ? SunIcon : UserRoundIcon
            }
            selected={appearance === v}
            label={
              v === "system"
                ? "Use device settings"
                : v === "light"
                  ? "Light"
                  : "Dark"
            }
            onClick={() => setAppearance(v)}
          />
        ))}
      </Group>
      <Group title="Workspace">
        <Row label={me.workspace.name} icon={GlobeIcon} detail={api.origin} />
        <Row
          label="About Work System"
          icon={InfoIcon}
          arrow
          onClick={() => go({ kind: "about" })}
        />
        <Row
          label="Sign out"
          icon={LogOutIcon}
          danger
          onClick={() => show("Sign out?", <SignOut />)}
        />
      </Group>
    </Page>
  );
}
