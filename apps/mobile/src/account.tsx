import { useQueryClient } from "@tanstack/react-query";
import { accountCommands as account } from "@work-system/protocol/account";
import { settingsCommands } from "@work-system/protocol/account-settings";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  InfoIcon,
  LoaderCircleIcon,
  LogOutIcon,
  MoonIcon,
  RotateCwIcon,
  Settings2Icon,
  SunIcon,
  UserRoundIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { parseWorkspaceLink, type WorkspaceLink } from "./address";
import {
  type CommandOutput,
  messageOf,
  RequestError,
  type Session,
  Workspace,
} from "./api";
import { native, observe, type Platform } from "./native";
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
      throw new SetupError(
        `Couldn’t open ${info.workspace?.name ?? "this workspace"} yet. Finish workspace setup on the server, then try again.`,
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
  const workspace = pending?.info.workspace?.name || "your workspace";
  const [reveal, show] = useState(false);
  const [short, setShort] = useState(false);
  const waiting = task.pending;
  const insecure = /^http:\/\//i.test(address.trim());
  const disabled =
    waiting ||
    (!pending
      ? !address.trim() || (insecure && !local)
      : !email.trim() || (!recover && !password) || (invite && !name.trim()));
  const error = task.error ?? (!edited && !saved ? problem : null);
  const setup = error instanceof SetupError;
  const help = short
    ? "Use at least 8 characters."
    : error
      ? messageOf(error)
      : "";
  const title = !pending
    ? "Connect to your workspace"
    : reset
      ? "Set a new password"
      : recover
        ? "Reset your password"
        : (invite ? "Join " : "Sign in to ") + workspace;
  const action = !pending
    ? setup
      ? "Try again"
      : "Continue"
    : reset
      ? "Update password"
      : recover
        ? "Send reset link"
        : invite
          ? "Join " + workspace
          : "Sign in";
  function clear() {
    setPassword("");
    show(false);
    setShort(false);
    setEdited(true);
    setMessage("");
    task.reset();
  }
  function signIn() {
    clear();
    setRecover(false);
    if (pending) setPending({ ...pending, account: undefined });
  }
  function change() {
    clear();
    setPending(undefined);
    setRecover(false);
    setLocal(false);
    setName("");
    setEmail("");
  }
  const feedback = help ? (
    <p className="f-error" role="alert" id="auth-error">
      <CircleAlertIcon size={16} aria-hidden />
      {help}
    </p>
  ) : null;
  const submitForm = () => {
    if (disabled) return;
    if ((invite || reset) && password.length < 8) {
      setShort(true);
      return;
    }
    show(false);
    task.run(submit);
  };
  useEffect(() => {
    const back = () => {
      if (waiting) return;
      if (recover || reset || invite) signIn();
      else if (pending) change();
      else if (platform === "android") void native("minimize").catch(() => {});
    };
    const detach = observe((e) => {
      if (e.event === "back") back();
    });
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented) back();
    };
    window.addEventListener("keydown", onEscape);
    return () => {
      detach();
      window.removeEventListener("keydown", onEscape);
    };
  });
  return (
    <main className="auth-viewport">
      <div
        className="auth-scroll"
        key={mode + (pending ? "-account" : "-address")}
      >
        <div className="auth">
          <div className="auth-brand">
            <img src="./icon.png" alt="" width={32} height={32} />
            Work System
          </div>
          <form
            className="auth-form"
            onSubmit={(e) => {
              e.preventDefault();
              submitForm();
            }}
            noValidate
          >
            <div className="auth-head">
              <h1>{title}</h1>
              {!pending ? (
                <p>Enter the address your team uses for Work System.</p>
              ) : reset ? (
                <p>
                  For {email} at {workspace}.
                </p>
              ) : recover ? (
                <p>We’ll email you a link to set a new one.</p>
              ) : (
                <>
                  <div className="auth-origin">
                    <GlobeIcon size={16} aria-hidden />
                    <span>{pending.api.origin.replace(/^https:\/\//, "")}</span>
                    <button
                      type="button"
                      className="f-link"
                      onClick={change}
                      disabled={waiting}
                    >
                      Change
                    </button>
                  </div>
                  {invite && (
                    <p>Create your account to accept the invitation.</p>
                  )}
                </>
              )}
            </div>
            {setup && (
              <p className="auth-note bad" role="alert">
                <CircleAlertIcon size={16} aria-hidden />
                {help}
              </p>
            )}
            {saved && !edited && (
              <p className="auth-note" role="status">
                <InfoIcon size={16} aria-hidden />
                Your session ended. Sign in again.
              </p>
            )}
            {message && (
              <p role="status" className="auth-note ok">
                <CircleCheckIcon aria-hidden size={16} />
                {message}
              </p>
            )}
            {!pending ? (
              <>
                <div className="f-field">
                  <label htmlFor="workspace-address">Workspace address</label>
                  <div
                    className="f-input m-focus-field"
                    data-invalid={(!!error && !setup) || undefined}
                  >
                    <input
                      id="workspace-address"
                      type="url"
                      placeholder="team.example.com"
                      inputMode="url"
                      autoComplete="url"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      enterKeyHint="go"
                      value={address}
                      readOnly={waiting}
                      aria-invalid={!!error && !setup}
                      required
                      onChange={(e) => {
                        setAddress(e.target.value);
                        setLocal(false);
                        setEdited(true);
                        task.reset();
                      }}
                    />
                  </div>
                  {error && !setup ? (
                    feedback
                  ) : (
                    <p className="f-help">
                      You can also paste an invitation or password reset link.
                    </p>
                  )}
                </div>
                {insecure && (
                  <label className="m-check">
                    <input
                      type="checkbox"
                      checked={local}
                      disabled={waiting}
                      onChange={(e) => setLocal(e.target.checked)}
                    />
                    I trust this network. HTTP sends data without encryption.
                  </label>
                )}
              </>
            ) : (
              <>
                {!reset &&
                  (invite ? (
                    <div className="f-field">
                      <span className="lbl">Email</span>
                      <p className="f-value">{email}</p>
                      <p className="f-help">
                        From your invitation. You sign in with this email.
                      </p>
                    </div>
                  ) : (
                    <div className="f-field">
                      <label htmlFor="email">Email</label>
                      <div
                        className="f-input m-focus-field"
                        data-invalid={!!error || undefined}
                      >
                        <input
                          type="email"
                          id="email"
                          inputMode="email"
                          autoCapitalize="none"
                          autoComplete="username"
                          autoCorrect="off"
                          spellCheck={false}
                          required
                          readOnly={waiting}
                          value={email}
                          onChange={(e) => {
                            setEmail(e.target.value);
                            if (task.error) task.reset();
                          }}
                        />
                      </div>
                      {recover && feedback}
                    </div>
                  ))}
                {invite && (
                  <div className="f-field">
                    <label htmlFor="full-name">Name</label>
                    <div className="f-input m-focus-field">
                      <input
                        id="full-name"
                        required
                        readOnly={waiting}
                        autoComplete="name"
                        value={name}
                        maxLength={100}
                        onChange={(e) => setName(e.target.value)}
                      />
                    </div>
                  </div>
                )}
                {!recover && (
                  <div className="f-field">
                    <div className="lbl">
                      <label htmlFor="password">
                        {reset ? "New password" : "Password"}
                      </label>
                      {!invite && !reset && pending.info.emailEnabled && (
                        <button
                          type="button"
                          className="f-link"
                          disabled={waiting}
                          onClick={() => {
                            clear();
                            setRecover(true);
                          }}
                        >
                          Forgot password?
                        </button>
                      )}
                    </div>
                    <div
                      className="f-input m-focus-field"
                      data-invalid={!!help || undefined}
                    >
                      <input
                        id="password"
                        required
                        aria-invalid={!!help}
                        aria-describedby={help ? "auth-error" : undefined}
                        readOnly={waiting}
                        maxLength={128}
                        type={reveal ? "text" : "password"}
                        autoComplete={
                          reset || invite ? "new-password" : "current-password"
                        }
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          setShort(false);
                          if (task.error) task.reset();
                        }}
                      />
                      <button
                        type="button"
                        className="f-iconbtn affix"
                        aria-label={reveal ? "Hide password" : "Show password"}
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={() => show(!reveal)}
                      >
                        {reveal ? (
                          <EyeOffIcon size={20} aria-hidden />
                        ) : (
                          <EyeIcon size={20} aria-hidden />
                        )}
                      </button>
                    </div>
                    {feedback ||
                      ((invite || reset) && (
                        <p className="f-help">Use at least 8 characters.</p>
                      ))}
                  </div>
                )}
              </>
            )}
            <button
              className="f-btn filled wide"
              type="submit"
              disabled={disabled}
              aria-busy={waiting}
            >
              {waiting ? (
                <LoaderCircleIcon size={18} className="spin" aria-hidden />
              ) : setup ? (
                <RotateCwIcon size={18} aria-hidden />
              ) : null}
              {waiting
                ? pending && !recover && !invite && !reset
                  ? "Signing in…"
                  : "Please wait…"
                : action}
            </button>
            {invite && (
              <p className="auth-foot">
                Already have an account?{" "}
                <button
                  className="f-link"
                  type="button"
                  disabled={waiting}
                  onClick={signIn}
                >
                  Sign in
                </button>
              </p>
            )}
            {recover && (
              <button
                type="button"
                className="f-btn ghost wide"
                disabled={waiting}
                onClick={signIn}
              >
                Back to sign in
              </button>
            )}
          </form>
        </div>
      </div>
    </main>
  );
}

class SetupError extends Error {}
export function Opening({
  error,
  retry,
  change,
}: {
  error?: unknown;
  retry?: () => void;
  change?: () => void;
}) {
  return (
    <main className="auth-viewport">
      <div className="auth-scroll">
        <div className="auth">
          <div className="auth-splash">
            <img width={56} height={56} alt="" src="./icon.png" />
            {error ? (
              <>
                <div className="auth-head">
                  <h1>Couldn’t open Work System</h1>
                  <p>{messageOf(error)}</p>
                </div>
                <div className="auth-row">
                  <button
                    type="button"
                    className="f-btn outlined"
                    onClick={retry}
                  >
                    <RotateCwIcon size={16} aria-hidden />
                    Try again
                  </button>
                  {change && (
                    <button
                      className="f-btn ghost dim"
                      type="button"
                      onClick={change}
                    >
                      Use another workspace
                    </button>
                  )}
                </div>
              </>
            ) : (
              <p role="status">
                <LoaderCircleIcon size={16} className="spin" aria-hidden />
                Opening Work System…
              </p>
            )}
          </div>
        </div>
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
