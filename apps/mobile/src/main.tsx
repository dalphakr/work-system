import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import {
  CheckCheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  LoaderCircleIcon,
  ScrollTextIcon,
  SearchIcon,
  SquarePenIcon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Connect,
  Opening,
  type OpenWorkspace,
  Profile,
  Recordings,
  restore,
  Settings,
  useSignOut,
  WorkspaceMenu,
} from "./account";
import { Workspace } from "./api";
import { BrowseProjects } from "./browse-projects";
import {
  BrowseChannels,
  ChannelForm,
  ChannelPage,
  Directs,
  Home,
  NewDM,
} from "./channels";
import { DataScreen } from "./data/data";
import { clearDrafts, prepareDrafts } from "./drafts";
import { FileScreen } from "./files/files";
import { DirectVisit, DiscussionScreen } from "./foundation-discussion";
import { SystemTabs, TabBar } from "./foundation-tabs";
import {
  Activity,
  DirectoryPicker,
  Feed,
  Issues,
  Search,
  useMarkAll,
} from "./inbox";
import { useAppleBar } from "./ios";
import { useLive } from "./live";
import { MessageDeletions } from "./message-delete";
import {
  appleUI,
  appVersion,
  native,
  observe,
  type Platform,
  restoreDevice,
} from "./native";
import {
  active,
  pop,
  push,
  type Route,
  rootNavigation,
  type Tab,
  withoutProjectDirectory,
} from "./navigation";
import { canBrowseProjects } from "./project-directory";
import { usePhonePush } from "./push";
import { usePushActivation } from "./push-open";
import { ThreadContext } from "./thread-context";
import { ChannelScreen, ThreadDetail } from "./timeline";
import { CaptureReturn, TranscriptionSession } from "./transcription-session";
import {
  avatarInitials,
  Header,
  IconButton,
  Page,
  Sheet,
  type SheetContent,
  useAvatarData,
} from "./ui";
import {
  useApp,
  useCopy,
  useRead,
  useSummary,
  WorkspaceContext,
  type WorkspaceUI,
} from "./workspace";
import "./mobile.css";

function RootHeader() {
  const { me, show, go, tab } = useApp();
  const signOut = useSignOut();
  const profileImage = useAvatarData(appleUI ? me.member.avatar : undefined);
  const summary = useSummary().data;
  const newMessage = () => go({ kind: "newDM" });
  const markRead = useMarkAll();
  const canRead = !!(
    summary?.notifications ||
    summary?.home ||
    summary?.threads ||
    summary?.dm ||
    summary?.unreadChannelIds.length
  );
  const search = () => go({ kind: "search" });
  const contextual =
    tab === "dm"
      ? { title: "New message", image: "square.and.pencil", run: newMessage }
      : tab === "notes"
        ? {
            title: "Mark all as read",
            image: "mark-all-read",
            run: markRead,
            disabled: !canRead,
          }
        : null;

  useAppleBar({
    root: true,
    title: me.workspace.name,
    menu: [
      [
        {
          title: "Profile",
          subtitle: me.member.name,
          avatar: {
            initials: avatarInitials(me.member.name),
            photo: profileImage,
          },
          run: () => go({ kind: "profile" }),
        },
      ],
      [
        {
          title: "Settings",
          image: "gearshape",
          run: () => go({ kind: "settings" }),
        },
        {
          title: "About Work System",
          image: "info.circle",
          run: () => go({ kind: "about" }),
        },
      ],
      [
        {
          title: "Sign out",
          image: "rectangle.portrait.and.arrow.right",
          destructive: true,
          run: signOut,
        },
      ],
    ],
    actions: [
      ...(contextual ? [contextual] : []),
      { title: "Search", image: "magnifyingglass", run: search },
    ],
  });
  if (appleUI) return null;
  return (
    <header className="f-appbar">
      <button
        className="ab-ws"
        type="button"
        onClick={() => show(me.workspace.name, <WorkspaceMenu />)}
      >
        <span
          className="f-mark"
          aria-hidden
          style={{ width: 28, height: 28, fontSize: 14 }}
        >
          {Array.from(me.workspace.name)[0]?.toUpperCase()}
        </span>
        <span>{me.workspace.name}</span>
        <ChevronDownIcon size={16} aria-hidden />
      </button>
      <span className="ab-spacer" />
      {tab === "dm" && (
        <IconButton
          icon={SquarePenIcon}
          className="ab-btn"
          label="New message"
          onClick={newMessage}
        />
      )}
      {tab === "notes" && (
        <IconButton
          icon={CheckCheckIcon}
          className="ab-btn"
          label="Mark all as read"
          disabled={!canRead}
          onClick={markRead}
        />
      )}
      <IconButton
        className="ab-btn"
        label="Search"
        icon={SearchIcon}
        onClick={search}
      />
    </header>
  );
}

function Screen({ route }: { route: Route }) {
  switch (route.kind) {
    case "home":
      return <Home />;
    case "newChannel":
      return <ChannelForm projectId={route.projectId} />;
    case "channelDetails":
    case "members":
    case "editChannel":
    case "addPeople":
      return <ChannelPage id={route.id} view={route.kind} />;
    case "channels":
      return <BrowseChannels projectId={route.projectId} />;
    case "projectDirectory":
      return <BrowseProjects />;
    case "dm":
      return <Directs />;
    case "newDM":
      return <NewDM />;
    case "notes":
      return <Activity />;
    case "pick":
      return <DirectoryPicker route={route} />;
    case "search":
      return <Search route={route} />;
    case "issues":
      return <Issues projectId={route.projectId} />;
    case "feed":
      return <Feed feed={route.feed} />;
    case "discussion":
      return <DiscussionScreen route={route} />;
    case "channel":
      return (
        <>
          <DirectVisit route={route} />
          <ChannelScreen route={route} />
        </>
      );
    case "context":
      return <ThreadContext id={route.id} />;
    case "thread":
      return (
        <>
          <DirectVisit route={route} />
          <ThreadDetail route={route} />
        </>
      );
    case "data":
    case "database":
    case "table":
    case "entity":
    case "metric":
      return <DataScreen route={route} />;
    case "files":
    case "folder":
    case "file":
    case "attachment":
      return <FileScreen route={route} />;
    case "profile":
      return <Profile />;
    case "notices":
      return <Notices />;
    case "settings":
      return <Settings />;
    case "recordings":
      return <Recordings />;
    case "about":
      return <About />;
  }
}

function About() {
  const { go } = useApp(),
    copy = useCopy();
  const server = useRead(accountCommands.getInfo, {}, true, "identity");
  const version = [
    appVersion && `Version ${appVersion}`,
    server.data && `Server ${server.data.version}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Page header={<Header title="About" />}>
      <div className="about-head">
        <img src="./icon.png" width={64} height={64} alt="" />
        <b>Work System</b>
        <small>{version}</small>
      </div>
      <div className="f-sep" />
      <button
        className="f-row ink"
        type="button"
        onClick={() => go({ kind: "notices" })}
      >
        <span className="slot">
          <ScrollTextIcon aria-hidden strokeWidth={1.75} size={20} />
        </span>
        <span className="label">Third-party notices</span>
        <span className="chev">
          <ChevronRightIcon size={16} aria-hidden />
        </span>
      </button>
      <button
        className="f-row ink"
        type="button"
        onClick={() => copy(`Work System ${version}`)}
      >
        <span className="slot">
          <CopyIcon size={20} strokeWidth={1.75} aria-hidden />
        </span>
        <span className="label">Copy version details</span>
      </button>
    </Page>
  );
}
function Notices() {
  const [notices, setNotices] = useState<string | null>("");
  useEffect(() => {
    void fetch("./notices.txt")
      .then((r) => {
        if (!r.ok) throw Error();
        return r.text();
      })
      .then(setNotices)
      .catch(() => setNotices(null));
  }, []);
  return (
    <Page header={<Header title="Third-party notices" />}>
      {notices === null ? (
        <pre className="notices" data-fill>
          <span>Couldn't load license information.</span>
        </pre>
      ) : (
        <pre className="notices">{notices || "Loading…"}</pre>
      )}
    </Page>
  );
}

function useAppearance() {
  const [appearance, setAppearance] = useState<WorkspaceUI["appearance"]>(
    () => {
      try {
        const saved = localStorage.getItem("appearance");
        if (saved === "light" || saved === "dark") return saved;
      } catch {}
      return "system";
    },
  );
  useLayoutEffect(() => {
    const query = matchMedia("(prefers-color-scheme: dark)");
    function apply() {
      const dark =
        appearance === "system" ? query.matches : appearance === "dark";
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.style.colorScheme = dark ? "dark" : "light";
      try {
        localStorage.setItem("appearance", appearance);
      } catch {}
      void native("appearance", {
        dark,
        system: appearance === "system",
      }).catch(() => {});
    }
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [appearance]);
  return { appearance, setAppearance };
}

function Phone({
  registration,
  leave,
  appearance,
}: {
  registration: OpenWorkspace;
  leave: () => Promise<void>;
  appearance: ReturnType<typeof useAppearance>;
}) {
  const { api, session, link } = registration;
  const identity = useQuery({
    queryKey: ["identity"],
    queryFn: async ({ signal }) => {
      const result = await api.call(accountCommands.getSession, {}, signal);
      if (
        result.member.id !== session.member.id ||
        result.workspace.id !== session.workspace.id
      ) {
        api.expired?.();
        throw new Error("The account changed. Sign in again.");
      }
      return result;
    },
    initialData: session,
  });
  const me = identity.data;
  const connection = useLive(api);
  const [nav, navigate] = useState(() =>
    link?.destination
      ? push(rootNavigation(), link.destination)
      : rootNavigation(),
  );
  const [sheets, setSheets] = useState<SheetContent[]>([]);
  const owner = canBrowseProjects(me.member);
  useLayoutEffect(() => {
    if (!owner) navigate(withoutProjectDirectory);
  }, [owner]);
  const leaving = useRef(false);
  const entry = active(nav);
  // A return to a retained reader is a new visit. Late copy, playback and
  // refresh callbacks must not replace a notice on the destination screen.
  const readerId =
    entry.route.kind === "file" || entry.route.kind === "attachment"
      ? entry.id
      : undefined;
  const visit = useMemo(
    () => (readerId === undefined ? undefined : Symbol(String(readerId))),
    [readerId],
  );
  const currentVisit = useRef(visit);
  const [notice, setNotice] = useState<{
    message: string;
    action?: { label: string; run: () => void };
    variant?: "warning";
    visit?: symbol;
  }>();
  useLayoutEffect(() => {
    currentVisit.current = visit;
    setNotice((prior) =>
      prior?.visit && prior.visit !== visit ? undefined : prior,
    );
  }, [visit]);
  const notify = useCallback<WorkspaceUI["toast"]>(
    (message, action, variant) => {
      if (visit && visit !== currentVisit.current) return;
      if (message) setNotice({ message, action, visit, variant });
      else
        setNotice((prior) =>
          variant && prior?.variant !== variant ? prior : undefined,
        );
    },
    [visit],
  );

  const recent = useRef<string[]>([]);
  const scroll = useRef(new Map<number, number>());
  const screens = useRef(new Map<number, Map<string, unknown>>());
  useLayoutEffect(() => {
    const retained = new Set(
      Object.values(nav.stacks)
        .flat()
        .map((v) => v.id),
    );
    for (const store of [screens.current, scroll.current]) {
      for (const key of store.keys())
        if (key > 0 && !retained.has(key)) store.delete(key);
    }
  }, [nav]);
  const touch = useRef<{ x: number; y: number } | undefined>(undefined);
  const isRoot = !nav.stacks[nav.tab].length;
  // Only Android draws its tabs inside the resizing WebView. UIKit owns
  // the iPhone tab bar and accounts for its safe area independently.
  const [androidKeyboard, setAndroidKeyboard] = useState(false);
  const hasTabs =
    !androidKeyboard &&
    (isRoot ||
      [
        "channels",
        "projectDirectory",
        "feed",
        "issues",
        "folder",
        "database",
      ].includes(entry.route.kind));
  const back = useCallback(() => {
    if (leaving.current) return;
    const consent = document.querySelector<HTMLDialogElement>(
      "dialog.tx-model-consent[open]",
    );
    if (consent) {
      consent.close();
      return;
    }
    if (sheets.length) {
      setSheets((v) =>
        v.at(-1)?.canDismiss?.() === false ? v : v.slice(0, -1),
      );
      return;
    }
    if (!window.dispatchEvent(new Event("reader-back", { cancelable: true })))
      return;
    if (isRoot && nav.tab === "home") {
      if (api.platform === "android") void native("minimize").catch(() => {});
      return;
    }
    navigate(pop);
  }, [sheets.length, isRoot, nav.tab, api.platform]);
  useEffect(
    () =>
      observe((e) => {
        if (e.event === "back") back();
        if (!appleUI && e.event === "insets" && typeof e.keyboard === "number")
          setAndroidKeyboard(e.keyboard > 0);
      }),
    [back],
  );
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.key === "Escape" &&
        !sheets.length &&
        !e.defaultPrevented &&
        !e.isComposing
      )
        back();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [back, sheets.length]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 2800);
    return () => clearTimeout(timer);
  }, [notice]);
  const topSheet = sheets.at(-1);
  // A full-screen surface covers the page itself, including the space behind
  // Android's status icons. Tint system bars only for a visible backdrop.
  const cover =
    !topSheet || topSheet.fullScreen
      ? "none"
      : topSheet.dialog
        ? "dialog"
        : "sheet";
  useLayoutEffect(() => {
    if (api.platform === "android")
      void native("appearance", { cover }).catch(() => {});
  }, [api.platform, cover]);
  useLayoutEffect(() => {
    if (api.platform === "android")
      return () => {
        void native("appearance", { cover: "none" }).catch(() => {});
      };
  }, [api.platform]);

  function choose(tab: Tab) {
    setSheets([]);
    if (nav.tab === tab) {
      if (!isRoot) {
        navigate((v) => ({ ...v, stacks: { ...v.stacks, [tab]: [] } }));
        return;
      }
      document
        .querySelector(".m-page .m-scroll")
        ?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    navigate((v) => ({ ...v, tab }));
  }
  const pushAlerts = usePhonePush(api, me);
  const ui: WorkspaceUI = {
    ...appearance,
    pushAlerts,
    api,
    me,
    connection,
    route: entry.route,
    entryId: entry.id,
    tab: nav.tab,
    scroll: scroll.current,
    recent: recent.current,
    screens: screens.current,
    close: () => {
      if (!leaving.current)
        setSheets((v) => (v.at(-1)?.canDismiss?.() === false ? v : []));
    },
    back,
    popRoute: () => {
      setSheets([]);
      navigate((v) => (active(v).id === entry.id && entry.id > 0 ? pop(v) : v));
    },
    toast: notify,
    async signOut() {
      // UIKit dismisses the alert on selection. A second activation, Back
      // or a backdrop tap cannot undo or repeat a confirmed request.
      if (leaving.current || api.lifetime.signal.aborted) return;
      leaving.current = true;
      try {
        await leave();
      } finally {
        leaving.current = false;
      }
    },
    choose,
    show(title, body, options) {
      setSheets((s) => [
        ...(options?.nested ? s : []),
        {
          title,
          body,
          canDismiss: options?.canDismiss,
          large: options?.large,
          fullScreen: options?.fullScreen,
          grab: options?.grab,
          dialog: options?.dialog,
          subtitle: options?.subtitle,
        },
      ]);
    },
    go(route, replace) {
      setSheets([]);
      navigate((v) => {
        const jump =
          route.kind === "channelDetails" && active(v).route.kind !== "channel";
        return push(
          jump ? push(v, { kind: "channel", id: route.id }) : v,
          route,
          replace,
        );
      });
    },
    root(tab, route) {
      setSheets([]);
      navigate((v) => {
        const base = { ...v, tab, stacks: { ...v.stacks, [tab]: [] } };
        return route ? push(base, route) : base;
      });
    },
  };
  usePushActivation(ui, sheets.length > 0 || leaving.current);
  return (
    <WorkspaceContext.Provider value={ui}>
      <TranscriptionSession>
        {appleUI && <SystemTabs root={hasTabs} overlay={sheets.length > 0} />}
        <main
          className="m-shell"
          data-root={hasTabs || undefined}
          onTouchStart={(e) => {
            const point = e.touches[0];
            touch.current =
              api.platform === "ios" &&
              point &&
              point.clientX <= 22 &&
              !isRoot &&
              !sheets.length
                ? { x: point.clientX, y: point.clientY }
                : undefined;
          }}
          onTouchEnd={(e) => {
            const point = e.changedTouches[0],
              start = touch.current;
            touch.current = undefined;
            if (
              point &&
              start &&
              point.clientX - start.x > 86 &&
              Math.abs(point.clientY - start.y) < 48
            )
              back();
          }}
        >
          {isRoot && <RootHeader />}
          <CaptureReturn />
          {connection === "offline" && (
            <div className="f-net" role="status">
              <LoaderCircleIcon size={16} aria-hidden className="spin" />
              Reconnecting…
            </div>
          )}
          <Boundary
            key={entry.id}
            onReset={isRoot && nav.tab === "home" ? undefined : back}
          >
            <MessageDeletions>
              <Screen route={entry.route} />
            </MessageDeletions>
          </Boundary>
          {hasTabs && !appleUI && <TabBar />}
          {notice && (!notice.visit || notice.visit === visit) && (
            <div
              className={
                notice.variant === "warning"
                  ? "f-toast in project-warning"
                  : "f-toast in"
              }
              role="status"
            >
              {notice.variant === "warning" && (
                <span className="warning-mark" aria-hidden>
                  <TriangleAlertIcon size={16} />
                </span>
              )}
              <span>{notice.message}</span>
              {notice.action && (
                <button
                  type="button"
                  onClick={() => {
                    setNotice(undefined);
                    notice.action?.run();
                  }}
                >
                  {notice.action.label}
                </button>
              )}
            </div>
          )}
        </main>
        {sheets.length > 0 && (
          <Sheet sheets={sheets} close={ui.close} back={back} />
        )}
      </TranscriptionSession>
    </WorkspaceContext.Provider>
  );
}

const makeCache = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 20000,
        gcTime: 180000,
        retry: false,
        refetchOnWindowFocus: false,
        networkMode: "always",
      },
      mutations: { retry: false, networkMode: "always" },
    },
  });

type Stage =
  | { kind: "starting" }
  | { kind: "failed"; error: unknown; platform?: Platform; retry?: () => void }
  | {
      kind: "connect";
      platform: Platform;
      saved?: React.ComponentProps<typeof Connect>["saved"];
      origin?: string;
      problem?: unknown;
    }
  | { kind: "open"; registration: OpenWorkspace; cache: QueryClient };
function App() {
  const appearance = useAppearance();
  const [bootstrap] = useState(makeCache);
  const [stage, setStage] = useState<Stage>({ kind: "starting" });
  const open = useCallback((registration: OpenWorkspace) => {
    const { api } = registration;
    const cache = makeCache();
    api.expired = () => {
      api.dispose();
      cache.clear();
      setStage({
        kind: "connect",
        origin: api.origin,
        platform: api.platform,
        problem: new Error("Your session ended. Sign in again."),
      });
      void native("clear").catch(() => {});
    };
    setStage({ kind: "open", registration, cache });
  }, []);
  const start = useCallback(async () => {
    try {
      setStage({ kind: "starting" });
      const [{ origin, platform }] = await Promise.all([
        restoreDevice(),
        prepareDrafts(),
      ]);
      document.documentElement.dataset.platform = platform;
      if (!origin) {
        setStage({ kind: "connect", platform });
        return;
      }
      const api = new Workspace(origin, platform);
      try {
        const current = await restore(api);
        if ("session" in current) open(current);
        else setStage({ kind: "connect", saved: current, platform });
      } catch (problem) {
        api.dispose();
        setStage({ kind: "failed", error: problem, platform });
      }
    } catch (error) {
      setStage({ kind: "failed", error });
    }
  }, [open]);
  useEffect(() => {
    void start();
  }, [start]);
  if (stage.kind === "starting") return <Opening />;
  if (stage.kind === "failed") {
    const platform = stage.platform;
    return (
      <Opening
        error={stage.error}
        retry={stage.retry ?? start}
        change={
          platform ? () => setStage({ kind: "connect", platform }) : undefined
        }
      />
    );
  }
  if (stage.kind === "connect")
    return (
      <QueryClientProvider client={bootstrap}>
        <Connect {...stage} open={open} />
      </QueryClientProvider>
    );
  async function leave() {
    if (stage.kind !== "open") return;
    const { api } = stage.registration;
    api.expired = undefined;
    try {
      await api.call(accountCommands.signOut, {});
    } catch {
      /* Always remove this device's copy. */
    } finally {
      api.dispose();
      stage.cache.clear();
      await clearDrafts();
      // A device storage failure must not return to the disposed session
      // or retry a server command. Retry only the local removal.
      let removing = false;
      const remove = async () => {
        if (removing) return;
        removing = true;
        try {
          await native("clear");
          setStage({
            kind: "connect",
            platform: api.platform,
            origin: api.origin,
          });
        } catch (error) {
          removing = false;
          setStage({ kind: "failed", error, retry: remove });
        }
      };
      await remove();
    }
  }
  return (
    <QueryClientProvider client={stage.cache}>
      <Phone
        registration={stage.registration}
        leave={leave}
        appearance={appearance}
      />
    </QueryClientProvider>
  );
}

class Boundary extends Component<
  { children: ReactNode; onReset?: () => void },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (this.state.failed)
      return (
        <div className="m-page m-fallback">
          <div className="m-scroll">
            <div className="m-form" data-fill>
              <h2>Couldn't open this view.</h2>
              <button
                type="button"
                className="m-outline"
                onClick={() =>
                  this.props.onReset ? this.props.onReset() : location.reload()
                }
              >
                {this.props.onReset ? "Go back" : "Try again"}
              </button>
            </div>
          </div>
        </div>
      );
    return this.props.children;
  }
}
// During a tap Android WebView moves focus on mousedown, before click.
// Blurring an editor can resize the viewport or scroll its sheet, moving
// the button out from under the pointer. Let the action finish first.
document.addEventListener(
  "mousedown",
  (event) => {
    if (
      appleUI ||
      event.button !== 0 ||
      event.defaultPrevented ||
      !(event.target instanceof Element)
    )
      return;
    if (!event.target.closest("button:not(:disabled),a[href]")) return;
    if (
      document.activeElement?.matches(
        "input:not([type=checkbox]):not([type=radio]),textarea,[contenteditable=true]",
      )
    )
      event.preventDefault();
  },
  true,
);

document.documentElement.dataset.input = "touch";
window.addEventListener(
  "pointerdown",
  () => {
    document.documentElement.dataset.input = "touch";
  },
  true,
);
window.addEventListener(
  "keydown",
  (event) => {
    if (
      !event.isComposing &&
      (event.key === "Tab" ||
        (!document.activeElement?.matches(
          "input,textarea,[contenteditable=true]",
        ) &&
          [
            "ArrowUp",
            "ArrowDown",
            "ArrowLeft",
            "ArrowRight",
            "Home",
            "End",
            "Enter",
            " ",
          ].includes(event.key)))
    )
      document.documentElement.dataset.input = "keyboard";
  },
  true,
);
const root = document.getElementById("root");
if (!root) throw new Error("Missing mobile root.");
createRoot(root).render(
  <Boundary>
    <App />
  </Boundary>,
);
