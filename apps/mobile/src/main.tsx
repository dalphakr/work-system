import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import {
  BellIcon,
  ChevronDownIcon,
  DatabaseIcon,
  FolderClosedIcon,
  HouseIcon,
  SearchIcon,
  SendIcon,
} from "lucide-react";
import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Connect,
  type OpenWorkspace,
  restore,
  Settings,
  SignOut,
  WorkspaceMenu,
} from "./account";
import { Workspace } from "./api";
import { BrowseChannels, Directs, Home, NewDM } from "./channels";
import { DataScreen } from "./data/data";
import { clearDrafts } from "./drafts";
import { FileScreen } from "./files/files";
import { Activity, Feed, Issues, Search } from "./inbox";
import { useAppleBar, useAppleTabs } from "./ios";
import { useLive } from "./live";
import {
  appleUI,
  native,
  observe,
  type Platform,
  type StoredSession,
} from "./native";
import {
  active,
  pop,
  push,
  type Route,
  rootNavigation,
  type Tab,
  tabs,
} from "./navigation";
import { ChannelScreen, ThreadDetail } from "./timeline";
import {
  Avatar,
  Header,
  IconButton,
  Loading,
  Page,
  Problem,
  Sheet,
  type SheetContent,
} from "./ui";
import {
  useApp,
  useSummary,
  WorkspaceContext,
  type WorkspaceUI,
} from "./workspace";
import "./mobile.css";

const tabIcons = {
  home: HouseIcon,
  dm: SendIcon,
  notes: BellIcon,
  files: FolderClosedIcon,
  data: DatabaseIcon,
};
const labels = {
  home: "Home",
  dm: "Direct messages",
  notes: "Notifications",
  files: "Project Files",
  data: "Structured Data",
};

function TabBar() {
  const { tab, choose } = useApp();
  const summary = useSummary().data;
  return (
    <nav className="m-tabs" aria-label="Navigation">
      {tabs.map((key) => {
        const Icon = tabIcons[key];
        const unread =
          key === "dm"
            ? summary?.dm
            : key === "home"
              ? summary?.home
              : key === "notes"
                ? summary?.notifications
                : 0;
        const dot =
          key === "home" && summary?.unreadChannelIds.length && !unread;
        return (
          <button
            key={key}
            type="button"
            aria-current={key === tab ? "page" : undefined}
            aria-label={labels[key]}
            aria-description={
              unread ? `${unread} unread` : dot ? "Unread" : undefined
            }
            onClick={() => choose(key)}
          >
            <span>
              <Icon
                aria-hidden
                size={21}
                strokeWidth={key === tab ? 2 : 1.75}
              />
              {unread || dot ? (
                <span
                  className={
                    key === "notes" || !unread ? "m-tab-dot" : "m-tab-count"
                  }
                  aria-hidden
                >
                  {key === "notes" || !unread
                    ? null
                    : unread > 99
                      ? "99+"
                      : unread}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </nav>
  );
}

function SystemTabs({ root, overlay }: { root: boolean; overlay: boolean }) {
  const { tab, choose } = useApp();
  const summary = useSummary().data;
  useAppleTabs(
    tab,
    root,
    {
      home:
        summary?.home || ((summary?.unreadChannelIds.length ?? 0) > 0 ? -1 : 0),
      dm: summary?.dm ?? 0,
      notes: summary?.notifications ? -1 : 0,
      files: 0,
      data: 0,
    },
    choose,
    overlay,
  );
  return null;
}
function RootHeader() {
  const { me, show, go } = useApp();
  useAppleBar({
    root: true,
    title: me.workspace.name,
    menu: [
      [
        {
          title: me.member.name,
          image: "person.crop.circle",
          run: () => go({ kind: "settings" }),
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
          run: () => show("Sign out?", <SignOut />),
        },
      ],
    ],
    action: {
      title: "Search",
      image: "magnifyingglass",
      run: () => go({ kind: "search" }),
    },
  });
  if (appleUI) return null;
  return (
    <header className="m-header m-root-header">
      <button
        type="button"
        className="m-workspace"
        onClick={() => show("Workspace", <WorkspaceMenu />)}
      >
        <Avatar name={me.workspace.name.slice(0, 1)} size={24} />
        <span>{me.workspace.name}</span>
        <ChevronDownIcon size={17} />
      </button>
      <IconButton
        label="Search"
        icon={SearchIcon}
        onClick={() => go({ kind: "search" })}
      />
    </header>
  );
}

function Screen({ route }: { route: Route }) {
  switch (route.kind) {
    case "home":
      return <Home />;
    case "channels":
      return <BrowseChannels />;
    case "dm":
      return <Directs />;
    case "newDM":
      return <NewDM />;
    case "notes":
      return <Activity />;
    case "search":
      return <Search route={route} />;
    case "issues":
      return <Issues projectId={route.projectId} />;
    case "feed":
      return <Feed feed={route.feed} />;
    case "channel":
      return <ChannelScreen route={route} />;
    case "thread":
      return <ThreadDetail route={route} />;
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
    case "settings":
      return <Settings />;
    case "about":
      return <About />;
  }
}

function About() {
  const [notices, setNotices] = useState("");
  useEffect(() => {
    void fetch("./notices.txt")
      .then((r) => r.text())
      .then(setNotices)
      .catch(() => setNotices("Couldn't load license information."));
  }, []);
  return (
    <Page header={<Header title="About Work System" />}>
      <div className="m-form">
        <h2>Work System</h2>
        <p>Mobile · 0.1.0</p>
        <details>
          <summary>License and third-party notices</summary>
          <pre className="m-notices">{notices || "Loading…"}</pre>
        </details>
      </div>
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
      void native("appearance", { dark }).catch(() => {});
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
}: {
  registration: OpenWorkspace;
  leave: () => Promise<void>;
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
  const cache = useQueryClient();
  const connection = useLive(api);
  const [nav, navigate] = useState(() =>
    link?.destination
      ? push(rootNavigation(), link.destination)
      : rootNavigation(),
  );
  const [sheets, setSheets] = useState<SheetContent[]>([]);
  const [notice, notify] = useState("");
  const appearance = useAppearance();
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
  const entry = active(nav);
  const isRoot = !nav.stacks[nav.tab].length;
  const back = useCallback(() => {
    if (sheets.length) {
      setSheets((v) => v.slice(0, -1));
      return;
    }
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
    const timer = setTimeout(() => notify(""), 2800);
    return () => clearTimeout(timer);
  }, [notice]);
  function choose(tab: Tab) {
    setSheets([]);
    if (nav.tab === tab) {
      document
        .querySelector(".m-page .m-scroll")
        ?.scrollTo({ top: 0, behavior: "smooth" });
      void cache.invalidateQueries({ type: "active" });
    }
    navigate((v) => ({ ...v, tab }));
  }
  const ui: WorkspaceUI = {
    ...appearance,
    api,
    me,
    connection,
    route: entry.route,
    entryId: entry.id,
    tab: nav.tab,
    scroll: scroll.current,
    screens: screens.current,
    close: () => setSheets([]),
    back,
    toast: notify,
    signOut: leave,
    choose,
    show(title, body, options) {
      setSheets((s) => [
        ...(options?.nested ? s : []),
        { title, body, large: options?.large },
      ]);
    },
    go(route, replace) {
      setSheets([]);
      navigate((v) => push(v, route, replace));
    },
    root(tab, route) {
      setSheets([]);
      navigate((v) => {
        const base = { ...v, tab, stacks: { ...v.stacks, [tab]: [] } };
        return route ? push(base, route) : base;
      });
    },
  };
  return (
    <WorkspaceContext.Provider value={ui}>
      {appleUI && <SystemTabs root={isRoot} overlay={sheets.length > 0} />}
      <main
        className="m-shell"
        data-root={isRoot || undefined}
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
        {connection === "offline" && (
          <div className="m-status" role="status">
            Reconnecting…
          </div>
        )}
        <Boundary key={entry.id} onReset={back}>
          <Screen route={entry.route} />
        </Boundary>
        {isRoot && !appleUI && <TabBar />}
      </main>
      {sheets.length > 0 && (
        <Sheet sheets={sheets} close={ui.close} back={back} />
      )}
      {notice && (
        <div role="status" className="m-toast">
          {notice}
        </div>
      )}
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
  | { kind: "failed"; error: unknown }
  | {
      kind: "connect";
      platform: Platform;
      saved?: React.ComponentProps<typeof Connect>["saved"];
      origin?: string;
      problem?: unknown;
    }
  | { kind: "open"; registration: OpenWorkspace; cache: QueryClient };
function App() {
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
      const { origin, platform } = await native<StoredSession>("restore");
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
        setStage({ kind: "connect", origin, platform, problem });
      }
    } catch (error) {
      setStage({ kind: "failed", error });
    }
  }, [open]);
  useEffect(() => {
    void start();
  }, [start]);
  if (stage.kind === "starting")
    return <Loading label="Opening Work System…" />;
  if (stage.kind === "failed")
    return <Problem error={stage.error} retry={start} />;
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
      clearDrafts();
      await native("clear");
      setStage({ kind: "connect", platform: api.platform, origin: api.origin });
    }
  }
  return (
    <QueryClientProvider client={stage.cache}>
      <Phone registration={stage.registration} leave={leave} />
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
        <div className="m-form">
          <h2>Couldn't open this view.</h2>
          <button
            type="button"
            className="m-outline"
            onClick={() =>
              this.props.onReset ? this.props.onReset() : location.reload()
            }
          >
            Go back
          </button>
        </div>
      );
    return this.props.children;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing mobile root.");
createRoot(root).render(
  <Boundary>
    <App />
  </Boundary>,
);
