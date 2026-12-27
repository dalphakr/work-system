import { useQueryClient } from "@tanstack/react-query";
import { accountCommands as account } from "@work-system/protocol/account";
import { settingsCommands } from "@work-system/protocol/account-settings";
import {
  CameraIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  ImageIcon,
  InfoIcon,
  LoaderCircleIcon,
  LogOutIcon,
  MoonIcon,
  RotateCwIcon,
  SettingsIcon,
  SmartphoneIcon,
  SunIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { parseWorkspaceLink, type WorkspaceLink } from "./address";
import {
  type CommandOutput,
  messageOf,
  RequestError,
  type Session,
  Workspace,
} from "./api";
import { watchAuthFields } from "./auth-fields";
import { addressParts, fitAddress } from "./auth-layout";
import { MenuRow } from "./foundation-list";
import { activateHomeCounts, clearHomeCounts } from "./home-counts";
import { useAppleContext } from "./ios";
import {
  appleUI,
  isForeground,
  native,
  observe,
  type Platform,
  pickFiles,
  randomId,
} from "./native";
import { Avatar, Confirm, Header, Page } from "./ui";
import { useApp, useTask } from "./workspace";
import "./auth-fields.css";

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

async function signedInSession(api: Workspace) {
  const session = await api.call(account.getSession, {});
  await activateHomeCounts(api, session, () =>
    native<string>(
      "homeRowsKey",
      {
        origin: api.origin,
        workspace: session.workspace.id,
        member: session.member.id,
      },
      api.lifetime.signal,
    ),
  );
  return session;
}

export async function restore(
  api: Workspace,
): Promise<OpenWorkspace | Credentials> {
  try {
    return { api, session: await signedInSession(api) };
  } catch (error) {
    if (!(error instanceof RequestError && error.status === 401)) throw error;
    clearHomeCounts();
    return { api, info: await api.call(account.getInfo, {}) };
  }
}

const WorkspaceHost = memo(function WorkspaceHost({
  origin,
}: {
  origin: string;
}) {
  const parts = useMemo(() => addressParts(origin), [origin]);
  const full = parts.join("");
  const box = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<string | null>(null);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    const measure = () => {
      if (!node.isConnected) return;
      const style = getComputedStyle(node);
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      setShown(
        fitAddress(
          parts,
          node.getBoundingClientRect().width,
          (text) => context.measureText(text).width,
        ),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    void document.fonts.ready.then(measure);
    return () => observer.disconnect();
  }, [parts]);

  return (
    <span
      className="auth-host"
      ref={box}
      data-wrap={shown === null || undefined}
      dir="ltr"
    >
      <span className="sr-only">{full}</span>
      <span aria-hidden="true" title={full}>
        {shown ??
          parts.map((part, index) => (
            <Fragment key={parts.slice(index).join("")}>
              {index > 0 && <wbr />}
              <span className="auth-label">{part}</span>
            </Fragment>
          ))}
      </span>
    </span>
  );
});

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
  // Also clear the last shape if the device no longer has a workspace.
  useLayoutEffect(() => {
    if (!saved) clearHomeCounts();
  }, [saved]);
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
      await api.call(settingsCommands.requestReset, { email: email.trim() });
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
      session: await signedInSession(api),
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
      : !email.trim() ||
        (!recover && !password) ||
        (invite && !name.trim()) ||
        (reset && password.length < 8));
  const error = task.error ?? (!edited && !saved ? problem : null);
  const setup = error instanceof SetupError;
  const signingIn = !!pending && !recover && !invite && !reset;
  const badCredentials =
    signingIn &&
    error instanceof RequestError &&
    error.code === "invalid_credentials";
  const help = short
    ? "Use at least 8 characters."
    : badCredentials
      ? "Couldn’t sign in. Check your email and password."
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
          ? `Join ${workspace}`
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
  const formKey = mode + (pending ? "-account" : "-address");
  return (
    <main className="auth-viewport">
      <div
        ref={watchAuthFields}
        className="auth-scroll"
        data-sign-in={signingIn || undefined}
        key={formKey}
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
                    <GlobeIcon size={16} strokeWidth={1.75} aria-hidden />
                    <WorkspaceHost origin={pending.api.origin} />
                    <button
                      type="button"
                      className="f-link"
                      aria-label="Change workspace address"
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
                      aria-describedby={
                        error && !setup ? "auth-error" : undefined
                      }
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
                  <>
                    <p className="auth-note warn" id="http-risk">
                      <TriangleAlertIcon size={16} aria-hidden />
                      <span>
                        <b>This address uses HTTP.</b> Passwords and messages
                        travel without encryption, so others on this network
                        could read them.
                      </span>
                    </p>
                    <label className="auth-check">
                      <input
                        type="checkbox"
                        aria-describedby="http-risk"
                        checked={local}
                        disabled={waiting}
                        required
                        onChange={(e) => setLocal(e.target.checked)}
                      />
                      <i aria-hidden>
                        <CheckIcon size={16} strokeWidth={3} />
                      </i>
                      I trust this network
                    </label>
                  </>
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
                          type="text"
                          id="email"
                          aria-invalid={!!error}
                          aria-describedby={error ? "auth-error" : undefined}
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
                  <div className="f-field auth-password">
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
                        aria-describedby={
                          help
                            ? "auth-error"
                            : reset || invite
                              ? "password-help"
                              : undefined
                        }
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
                          <EyeOffIcon
                            size={20}
                            strokeWidth={1.75}
                            aria-hidden
                          />
                        ) : (
                          <EyeIcon size={20} strokeWidth={1.75} aria-hidden />
                        )}
                      </button>
                    </div>
                    {feedback ||
                      ((invite || reset) && (
                        <p id="password-help" className="f-help">
                          Use at least 8 characters.
                        </p>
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
              {waiting ? (signingIn ? "Signing in…" : "Please wait…") : action}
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
export function useSignOut() {
  const { me, api, entryId, show, signOut, toast } = useApp();
  const workspace = me.workspace.name;
  const cancel = useRef<(() => void) | null>(null);

  // Retire the prompt with its originating screen, including a tab switch
  // that reuses RootHeader. Live updates to unread counts keep it open.
  useLayoutEffect(() => {
    if (!appleUI) return;
    const retire = () => cancel.current?.();
    const signal = api.lifetime.signal;
    signal.addEventListener("abort", retire);
    return () => {
      signal.removeEventListener("abort", retire);
      retire();
    };
  }, [api, entryId, workspace]);

  return () => {
    if (api.lifetime.signal.aborted || cancel.current) return;
    if (!appleUI) {
      show(`Sign out of ${workspace}?`, <SignOut />, { dialog: true });
      return;
    }

    // Acknowledge presentation separately from the decision. Waiting for
    // the user must never be subject to the bridge's network timeout.
    const token = randomId();
    const release = () => {
      stop();
      cancel.current = null;
    };
    const stop = observe((event) => {
      if (event.event !== "control" || event.token !== token) return;
      release();
      if (
        event.key === "signOut" &&
        isForeground() &&
        !api.lifetime.signal.aborted
      )
        void signOut().catch((error) => toast(messageOf(error)));
    });
    const dismiss = () => {
      release();
      void native("dismissSignOut", { token }).catch(() => {});
    };
    cancel.current = dismiss;
    void native("confirmSignOut", { token, workspace }).catch((error) => {
      if (cancel.current !== dismiss) return;
      dismiss();
      toast(messageOf(error));
    });
  };
}

export function WorkspaceMenu() {
  const { me, api, go } = useApp();
  const signOut = useSignOut();
  return (
    <>
      <div className="ws-head">
        <span
          aria-hidden
          className="f-mark"
          style={{ width: 40, height: 40, fontSize: 20 }}
        >
          {Array.from(me.workspace.name)[0]?.toUpperCase()}
        </span>
        <div>
          <b>{me.workspace.name}</b>
          <small>{api.origin.replace(/^https:\/\//, "")}</small>
        </div>
      </div>
      <button
        type="button"
        className="f-menu-row"
        onClick={() => go({ kind: "profile" })}
      >
        <Avatar name={me.member.name} url={me.member.avatar} />
        <span>
          {me.member.name}
          <small>{me.member.email}</small>
        </span>
        <ChevronRightIcon aria-hidden size={16} />
      </button>
      <div className="f-menu-sep" />
      <MenuRow
        icon={SettingsIcon}
        label="Settings"
        action={() => go({ kind: "settings" })}
      />
      <MenuRow
        icon={InfoIcon}
        label="About Work System"
        action={() => go({ kind: "about" })}
      />
      <div className="f-menu-sep" />
      <MenuRow icon={LogOutIcon} label="Sign out" danger action={signOut} />
    </>
  );
}
function SignOut() {
  const { signOut } = useApp(),
    task = useTask();
  return (
    <div className="auth-sign-out">
      <Confirm
        description="You’ll need the workspace address and your password to sign in on this phone again."
        action="Sign out"
        danger
        onAccept={() => task.run(signOut)}
        pending={task.pending}
        error={task.error}
      />
    </div>
  );
}

const modes = [
  ["system", "Use device setting", SmartphoneIcon],
  ["light", "Light", SunIcon],
  ["dark", "Dark", MoonIcon],
] as const;
export function Settings() {
  const { me, api, go, appearance, setAppearance } = useApp();
  const signOut = useSignOut();
  return (
    <Page header={<Header title="Settings" />}>
      <button
        type="button"
        className="profile-card"
        aria-label={`Edit profile, ${me.member.name}`}
        onClick={() => go({ kind: "profile" })}
      >
        <Avatar name={me.member.name} size={72} url={me.member.avatar} />
        <div>
          <b>{me.member.name}</b>
          <small>{me.member.email}</small>
        </div>
        <ChevronRightIcon size={18} aria-hidden />
      </button>
      <div className="f-sep" />
      <section aria-label="Appearance">
        <div className="f-section">
          <h2>Appearance</h2>
        </div>
        {modes.map(([value, label, Icon]) => (
          <button
            type="button"
            key={value}
            aria-pressed={value === appearance}
            className="f-row ink"
            onClick={() => setAppearance(value)}
          >
            <span className="slot">
              <Icon size={20} strokeWidth={1.75} aria-hidden />
            </span>
            <span className="label">{label}</span>
            {value === appearance && (
              <span className="trail">
                <CheckIcon size={20} strokeWidth={2.2} aria-hidden />
              </span>
            )}
          </button>
        ))}
      </section>
      <div className="f-sep" />
      <section aria-label="Notifications">
        <div className="f-section">
          <h2>Notifications</h2>
        </div>
        <p className="f-note flush">
          Activity, DMs and badges update while Work System is open and catch up
          when you come back. Choose what each channel notifies you about from
          its menu.
        </p>
      </section>
      <div className="f-sep" />
      <section aria-label="Workspace">
        <div className="f-section">
          <h2>Workspace</h2>
        </div>
        <div className="f-row2">
          <span className="slot">
            <GlobeIcon size={20} strokeWidth={1.75} aria-hidden />
          </span>
          <span className="text">
            <span className="l1">
              <b>{me.workspace.name}</b>
            </span>
            <span className="l2">
              <span>{api.origin.replace(/^https:\/\//, "")}</span>
            </span>
          </span>
        </div>
        <button
          type="button"
          className="f-row ink"
          onClick={() => go({ kind: "about" })}
        >
          <span className="slot">
            <InfoIcon size={20} strokeWidth={1.75} aria-hidden />
          </span>
          <span className="label">About Work System</span>
          <span className="chev">
            <ChevronRightIcon size={16} aria-hidden />
          </span>
        </button>
        <button type="button" className="f-row danger" onClick={signOut}>
          <span className="slot">
            <LogOutIcon size={20} strokeWidth={1.75} aria-hidden />
          </span>
          <span className="label">Sign out</span>
        </button>
      </section>
    </Page>
  );
}
async function readPhoto(file: File) {
  if (
    file.size > 5 * 1024 * 1024 ||
    !/^image\/(png|jpeg|webp)$/.test(file.type)
  )
    throw new Error(
      "Couldn’t use this photo. Choose a PNG, JPEG or WebP image up to 5 MB.",
    );
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Couldn’t read this photo."));
    reader.readAsDataURL(file);
  });
}
export function Profile() {
  const ui = useApp(),
    task = useTask(),
    cache = useQueryClient();
  const { member } = ui.me;
  const [name, setName] = useState<string>();
  const value = name ?? member.name;
  const invalid = !value.trim(),
    disabled = task.pending || invalid || value.trim() === member.name;
  const input = useRef<HTMLInputElement>(null);
  async function save(photo?: string | null) {
    if (photo === undefined && disabled) return;
    const saved = await ui.api.call(
      settingsCommands.profile,
      photo === undefined ? { name: value.trim() } : { photo },
    );
    cache.setQueryData<Session>(["identity"], (prior) =>
      prior?.member.id === saved.id ? { ...prior, member: saved } : prior,
    );
    void cache.invalidateQueries({
      predicate: (q) =>
        ["identity", "members", "avatar", "chat", "search", "notes"].includes(
          String(q.queryKey[0]),
        ),
    });
    if (photo === undefined) {
      ui.popRoute();
      ui.toast("Profile saved");
    } else ui.toast(photo ? "Photo updated" : "Photo removed");
  }
  const pick = (source: "photos" | "camera") => {
    if (input.current) pickFiles(input.current, source);
    ui.close();
  };
  const remove = () => {
    ui.close();
    task.run(() => save(null));
  };
  const menu = useAppleContext("Profile photo", [
    [
      {
        title: "Choose from library",
        image: "photo",
        run: () => pick("photos"),
      },
      { title: "Take photo", image: "camera", run: () => pick("camera") },
    ],
    member.avatar
      ? [
          {
            title: "Remove photo",
            image: "trash",
            destructive: true,
            run: remove,
          },
        ]
      : [],
  ]);
  const submit = () => task.run(() => save());
  return (
    <Page
      header={
        <Header
          title="Profile"
          action={
            <button
              type="button"
              disabled={disabled}
              data-busy={task.pending || undefined}
              className="ab-text"
              onClick={submit}
            >
              Save
            </button>
          }
        />
      }
    >
      <form
        className="form-page"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="photo-edit">
          <Avatar size={72} name={member.name} url={member.avatar} />
          <input
            hidden
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Upload photo"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) task.run(async () => save(await readPhoto(file)));
            }}
          />
          <button
            className="f-btn outlined sm"
            type="button"
            disabled={task.pending}
            data-apple-trigger={menu.token}
            onClick={(e) => {
              if (appleUI) {
                menu.present(e.currentTarget);
                return;
              }
              ui.show(
                "Profile photo",
                <>
                  <MenuRow
                    label="Choose from library"
                    icon={ImageIcon}
                    action={() => pick("photos")}
                  />
                  <MenuRow
                    label="Take photo"
                    icon={CameraIcon}
                    action={() => pick("camera")}
                  />
                  {member.avatar && (
                    <>
                      <div className="f-menu-sep" />
                      <MenuRow
                        label="Remove photo"
                        icon={Trash2Icon}
                        danger
                        action={remove}
                      />
                    </>
                  )}
                </>,
              );
            }}
          >
            {member.avatar ? "Change photo" : "Add photo"}
          </button>
        </div>
        {task.error && (
          <p className="auth-note bad" role="alert">
            <CircleAlertIcon aria-hidden size={16} />
            {messageOf(task.error)}
          </p>
        )}
        <div className="f-field">
          <label htmlFor="profile-name">Name</label>
          <div
            className="f-input m-focus-field"
            data-invalid={invalid || undefined}
          >
            <input
              id="profile-name"
              value={value}
              maxLength={100}
              readOnly={task.pending}
              aria-invalid={invalid}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {invalid ? (
            <p className="f-error" role="alert">
              <CircleAlertIcon size={16} aria-hidden />
              Enter your name.
            </p>
          ) : (
            <p className="f-help">
              People see this name next to your messages.
            </p>
          )}
        </div>
        <div className="f-field">
          <span className="lbl">Email</span>
          <p className="f-value">{member.email}</p>
          <p className="f-help">Used to sign in. It can’t be changed here.</p>
        </div>
      </form>
    </Page>
  );
}
