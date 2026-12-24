import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { closeOrcaTabOnServer } from "./api-backend";
import { getPathLeaf, TAB_WINDOW_PATH } from "./app-navigation";
import { isApplePlatform } from "./comment-shortcuts";
import { Button } from "./components/ui/button";
import { HtmlTab } from "./HtmlTab";
import { cn } from "./lib/utils";
import { type PageRoundView, sendPageRoundEvent } from "./page-round";
import { REVIEW_CLOSE_DELAY_MS } from "./review-finish";
import {
  BlockingMark,
  TabPanel,
  TabPanelToggle,
  TabStateMark,
} from "./TabPanel";
import { buildHtmlFrame } from "./tab-frame";
import {
  getDocumentFileTitle,
  isBlockingTitle,
  isHtmlDocument,
  readTabPanelOpen,
  writeTabPanelOpen,
} from "./tab-panel";
import {
  REVIEW_DELIVERED_MESSAGE,
  readTabMessage,
  TAB_STATE_MESSAGE,
} from "./tab-protocol";
import {
  fetchTabMetadata,
  leaveTabWindow,
  pollTabWindow,
  TAB_WINDOW_POLL_INTERVAL_MS,
  type TabDocumentMetadata,
  type TabWindowCommand,
} from "./tab-window-client";

const DEFAULT_PAGE_ANSWER_TIMEOUT_MS = 30_000;

interface TabEntry {
  path: string;
  label: string | null;
  /** What to compare this document against; null means the last review. */
  since: string | null;
  done: boolean;
  openThreads: number;
  /** Moves when a finished document is opened again: its frame starts anew. */
  visit?: number;
}

interface TabWindowLocationState {
  windowId: string;
  paths: string[];
  active: string | null;
  /** Optional `since` per tab path. */
  sinceByPath?: Record<string, string>;
}

/** The tab window's URL carries a tab's `since` as `since=<since>\n<path>`. */
const SINCE_PARAM_SEPARATOR = "\n";

export function readTabWindowLocation(search: string): TabWindowLocationState {
  const params = new URLSearchParams(search);
  const paths = [
    ...new Set(
      params
        .getAll("tab")
        .map((path) => path.trim())
        .filter(Boolean),
    ),
  ];
  const requestedActive = params.get("active")?.trim() || null;
  const sinceByPath: Record<string, string> = {};
  for (const value of params.getAll("since")) {
    const at = value.indexOf(SINCE_PARAM_SEPARATOR);
    if (at <= 0) continue;
    const since = value.slice(0, at).trim();
    const path = value.slice(at + 1).trim();
    if (since && path && paths.includes(path)) sinceByPath[path] = since;
  }
  return {
    windowId:
      params.get("window")?.trim() ||
      globalThis.crypto?.randomUUID?.() ||
      `window-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    paths,
    active:
      requestedActive && paths.includes(requestedActive)
        ? requestedActive
        : (paths[0] ?? null),
    sinceByPath: Object.keys(sinceByPath).length > 0 ? sinceByPath : undefined,
  };
}

export function buildTabWindowLocation({
  windowId,
  paths,
  active,
  sinceByPath = {},
}: TabWindowLocationState) {
  const params = new URLSearchParams();
  params.set("window", windowId);
  for (const path of paths) params.append("tab", path);
  if (active) params.set("active", active);
  for (const path of paths) {
    const since = sinceByPath[path];
    if (since)
      params.append("since", `${since}${SINCE_PARAM_SEPARATOR}${path}`);
  }
  return `${TAB_WINDOW_PATH}?${params.toString()}`;
}

export function buildTabFrameUrl(
  path: string,
  label: string | null,
  since: string | null = null,
) {
  const params = new URLSearchParams();
  params.set("path", path);
  if (label) params.set("label", label);
  if (since) params.set("since", since);
  params.set("embedded", "1");
  return `/?${params.toString()}`;
}

function nextUnfinishedPath(tabs: TabEntry[], fromPath: string | null) {
  if (tabs.length === 0) return null;
  const start = Math.max(
    0,
    tabs.findIndex((tab) => tab.path === fromPath),
  );
  for (let offset = 1; offset <= tabs.length; offset += 1) {
    const candidate = tabs[(start + offset) % tabs.length];
    if (candidate && !candidate.done) return candidate.path;
  }
  return null;
}

/** Cmd/Ctrl+Shift+E: free in the rich-text editor and in the code editor. */
function isTabPanelShortcut(event: KeyboardEvent, apple: boolean) {
  return (
    event.key.toLowerCase() === "e" &&
    event.shiftKey &&
    !event.altKey &&
    (apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  );
}

/**
 * Titles, blocking marks and HTML pages' servers, asked again whenever the set
 * of tabs changes or `revision` moves (an HTML page may have a new server).
 */
function useTabMetadata(paths: string[], revision: number) {
  const [metadata, setMetadata] = useState<Record<string, TabDocumentMetadata>>(
    {},
  );
  const pathsKey = paths.join("\n");

  useEffect(() => {
    if (!pathsKey) return;
    void revision;
    let cancelled = false;
    fetchTabMetadata(pathsKey.split("\n"))
      .then((documents) => {
        if (cancelled) return;
        setMetadata((current) => ({
          ...current,
          ...Object.fromEntries(documents.map((item) => [item.path, item])),
        }));
      })
      .catch((error) => {
        console.error("Failed to read the tabs' titles:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [pathsKey, revision]);

  return metadata;
}

export function TabWindow() {
  const [initial] = useState(() =>
    readTabWindowLocation(window.location.search),
  );
  const [tabs, setTabs] = useState<TabEntry[]>(() =>
    initial.paths.map((path) => ({
      path,
      label: null,
      since: initial.sinceByPath?.[path] ?? null,
      done: false,
      openThreads: 0,
    })),
  );
  const [activePath, setActivePath] = useState<string | null>(initial.active);
  // An iframe is created the first time its tab comes forward and then stays
  // mounted while hidden, so switching tabs never loses an edit.
  const [activated, setActivated] = useState<string[]>(
    initial.active ? [initial.active] : [],
  );
  const [closeFailed, setCloseFailed] = useState(false);
  const [panelOpen, setPanelOpen] = useState(() =>
    readTabPanelOpen(window.innerWidth),
  );
  const [apple] = useState(() => isApplePlatform(window.navigator.platform));
  const panelShortcut = apple ? "⌘⇧E" : "Ctrl+Shift+E";
  const [revision, setRevision] = useState(0);
  const metadata = useTabMetadata(
    tabs.map((tab) => tab.path),
    revision,
  );
  const panelItems = tabs.map((tab) => {
    const title = metadata[tab.path]?.title ?? getDocumentFileTitle(tab.path);
    return {
      path: tab.path,
      title,
      blocking: metadata[tab.path]?.blocking === true || isBlockingTitle(title),
      done: tab.done,
      openThreads: tab.openThreads,
    };
  });

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activePathRef = useRef(activePath);
  activePathRef.current = activePath;
  const hadTabsRef = useRef(tabs.length > 0);
  /** The tabs about to close after their review was finished, by path. */
  const lingerTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );
  const [pages, setPages] = useState<Record<string, PageRoundView>>({});
  const pagesRef = useRef(pages);
  const [pageAnswerTimeoutMs, setPageAnswerTimeoutMs] = useState(
    DEFAULT_PAGE_ANSWER_TIMEOUT_MS,
  );
  const metadataRef = useRef(metadata);
  metadataRef.current = metadata;

  const panelOpenRef = useRef(panelOpen);
  panelOpenRef.current = panelOpen;
  const togglePanel = useCallback(() => {
    const next = !panelOpenRef.current;
    panelOpenRef.current = next;
    writeTabPanelOpen(next);
    setPanelOpen(next);
  }, []);

  const handleShortcut = useCallback(
    (event: KeyboardEvent) => {
      if (!isTabPanelShortcut(event, apple)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) togglePanel();
    },
    [apple, togglePanel],
  );

  useEffect(() => {
    window.addEventListener("keydown", handleShortcut, { capture: true });
    return () =>
      window.removeEventListener("keydown", handleShortcut, { capture: true });
  }, [handleShortcut]);

  const activate = useCallback((path: string) => {
    setActivePath(path);
    setActivated((current) =>
      current.includes(path) ? current : [...current, path],
    );
  }, []);

  const cancelLinger = useCallback((path: string) => {
    const timer = lingerTimersRef.current.get(path);
    if (timer === undefined) return false;
    clearTimeout(timer);
    lingerTimersRef.current.delete(path);
    return true;
  }, []);

  const removeTab = useCallback((path: string) => {
    const timer = lingerTimersRef.current.get(path);
    if (timer !== undefined) clearTimeout(timer);
    lingerTimersRef.current.delete(path);
    delete pagesRef.current[path];
    const remaining = tabsRef.current.filter((tab) => tab.path !== path);
    tabsRef.current = remaining;
    setTabs(remaining);
    setActivated((current) => current.filter((item) => item !== path));
    if (activePathRef.current === path) {
      const next =
        nextUnfinishedPath(tabsRef.current, path) ?? remaining[0]?.path ?? null;
      setActivePath(next);
      if (next) {
        setActivated((current) =>
          current.includes(next) ? current : [...current, next],
        );
      }
    }
  }, []);

  const lingerThenRemove = useCallback(
    (path: string) => {
      if (lingerTimersRef.current.has(path)) return;
      lingerTimersRef.current.set(
        path,
        setTimeout(() => removeTab(path), REVIEW_CLOSE_DELAY_MS),
      );
    },
    [removeTab],
  );

  /** The reviewer closes a tab: an unfinished page is thereby dismissed. */
  const closeByReviewer = useCallback(
    (path: string) => {
      const round = metadataRef.current[path]?.round;
      if (round !== undefined) {
        // The server leaves a finished round as it is.
        sendPageRoundEvent(path, round, "dismissed").catch((error) => {
          console.error("Failed to record the closed page:", error);
        });
      }
      removeTab(path);
    },
    [removeTab],
  );

  /** Takes a page's record in: a saved round closes its tab, unless told not to. */
  const receivePage = useCallback(
    (path: string, page: PageRoundView) => {
      if (!tabsRef.current.some((tab) => tab.path === path)) return;
      const known = pagesRef.current[path];
      // A poll that was under way may bring what is no longer so.
      if (known && page.sequence < known.sequence) return;
      pagesRef.current = { ...pagesRef.current, [path]: page };
      setPages(pagesRef.current);

      const saved = page.state === "saved";
      setTabs((current) =>
        current.some((tab) => tab.path === path && tab.done !== saved)
          ? current.map((tab) =>
              tab.path === path ? { ...tab, done: saved } : tab,
            )
          : current,
      );
      if (saved && !page.keepOpen && !page.viewOnly) lingerThenRemove(path);
      else cancelLinger(path);

      // Another round, or another server, than the frame was loaded for.
      const loaded = metadataRef.current[path]?.round;
      if (loaded !== undefined && loaded !== page.round) {
        setRevision((value) => value + 1);
      }
    },
    [cancelLinger, lingerThenRemove],
  );

  const handleDelivered = useCallback(
    (path: string) => {
      if (!tabsRef.current.some((tab) => tab.path === path)) return;
      const next = nextUnfinishedPath(
        tabsRef.current.map((tab) =>
          tab.path === path ? { ...tab, done: true } : tab,
        ),
        path,
      );
      setTabs((current) =>
        current.map((tab) =>
          tab.path === path ? { ...tab, done: true } : tab,
        ),
      );
      if (next && activePathRef.current === path) activate(next);

      lingerThenRemove(path);
    },
    [activate, lingerThenRemove],
  );

  const applyCommands = useCallback(
    (commands: TabWindowCommand[]) => {
      for (const command of commands) {
        if (command.type === "add") {
          const fresh = command.tabs.filter(
            (tab) =>
              tab.path &&
              !tabsRef.current.some((existing) => existing.path === tab.path),
          );
          if (fresh.length === 0) continue;
          const entries = fresh.map((tab) => ({
            path: tab.path,
            label: tab.label ?? null,
            since: tab.since?.trim() || null,
            done: false,
            openThreads: 0,
          }));
          tabsRef.current = [...tabsRef.current, ...entries];
          setTabs(tabsRef.current);
          const first = entries[0];
          if (first && !activePathRef.current) activate(first.path);
        } else if (command.type === "focus" || command.type === "refresh") {
          const { path } = command;
          if (!tabsRef.current.some((tab) => tab.path === path)) {
            // It closed itself while the command was on its way.
            tabsRef.current = [
              ...tabsRef.current,
              { path, label: null, since: null, done: false, openThreads: 0 },
            ];
            setTabs(tabsRef.current);
          } else if (!isHtmlDocument(path) && cancelLinger(path)) {
            setTabs((current) =>
              current.map((tab) =>
                tab.path === path
                  ? { ...tab, done: false, visit: (tab.visit ?? 0) + 1 }
                  : tab,
              ),
            );
          }
          if (command.type === "focus" || !activePathRef.current) {
            activate(path);
          }
          if (isHtmlDocument(path)) setRevision((value) => value + 1);
        } else if (command.type === "close") {
          if (tabsRef.current.some((tab) => tab.path === command.path)) {
            removeTab(command.path);
          }
        }
      }
    },
    [activate, cancelLinger, removeTab],
  );

  // Poll the server: report the tabs, apply the commands it hands back.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const result = await pollTabWindow(
          initial.windowId,
          tabsRef.current.map((tab) => ({
            path: tab.path,
            label: tab.label,
            active: tab.path === activePathRef.current,
            done: tab.done,
            openThreads: tab.openThreads,
          })),
        );
        if (!stopped) {
          applyCommands(result.commands);
          for (const [path, page] of Object.entries(result.pages)) {
            receivePage(path, page);
          }
          if (result.pageAnswerTimeoutMs !== null) {
            setPageAnswerTimeoutMs(result.pageAnswerTimeoutMs);
          }
        }
      } catch (error) {
        console.error("Failed to poll the Roughdraft tab window:", error);
      }
      if (!stopped) timer = setTimeout(poll, TAB_WINDOW_POLL_INTERVAL_MS);
    };

    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [applyCommands, initial.windowId, receivePage]);

  // Messages from the documents' iframes.
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const message = readTabMessage(event);
      if (!message) return;
      if (message.type === TAB_STATE_MESSAGE) {
        setTabs((current) =>
          current.map((tab) =>
            tab.path === message.path
              ? { ...tab, openThreads: message.openThreads }
              : tab,
          ),
        );
      } else if (message.type === REVIEW_DELIVERED_MESSAGE) {
        handleDelivered(message.path);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [handleDelivered]);

  // Keep the URL in step, so a reload or a server restart shows the same tabs.
  useEffect(() => {
    const nextLocation = buildTabWindowLocation({
      windowId: initial.windowId,
      paths: tabs.map((tab) => tab.path),
      active: activePath,
      sinceByPath: Object.fromEntries(
        tabs.flatMap((tab) => (tab.since ? [[tab.path, tab.since]] : [])),
      ),
    });
    const currentLocation = `${window.location.pathname}${window.location.search}`;
    if (nextLocation !== currentLocation) {
      window.history.replaceState(window.history.state, "", nextLocation);
    }
  }, [activePath, initial.windowId, tabs]);

  useEffect(() => {
    document.title = "Roughdraft reviews";
  }, []);

  useEffect(() => {
    const timers = lingerTimersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  // The window closes itself, like a single-document page does, once its last
  // tab is gone.
  useEffect(() => {
    if (tabs.length > 0) {
      hadTabsRef.current = true;
      return;
    }
    if (!hadTabsRef.current) return;

    let cancelled = false;
    void (async () => {
      // The server must not hand the next document to a window that is gone.
      const commands = await leaveTabWindow(initial.windowId).catch(() => []);
      if (cancelled) return;
      applyCommands(commands);
      if (tabsRef.current.length > 0) return;
      window.close();
      // An Orca browser tab ignores window.close(): ask the server to close it.
      await new Promise((resolve) => setTimeout(resolve, 150));
      const closed = await closeOrcaTabOnServer(window.location.href).catch(
        () => false,
      );
      if (!closed && !cancelled) setCloseFailed(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [applyCommands, initial.windowId, tabs.length]);

  return (
    <main
      data-testid="tab-window"
      className="flex h-screen min-w-0 overflow-hidden bg-[#FCFCFC] text-slate-950 dark:bg-background dark:text-slate-50"
    >
      {panelOpen ? (
        <TabPanel
          items={panelItems}
          activePath={activePath}
          shortcut={panelShortcut}
          onActivate={activate}
          onClose={closeByReviewer}
          onToggle={togglePanel}
        />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col">
        {panelOpen ? null : (
          <div className="flex shrink-0 items-center gap-1 border-b border-stone-200 bg-stone-50 px-2 py-1.5 dark:border-slate-800 dark:bg-slate-900">
            <TabPanelToggle
              open={false}
              shortcut={panelShortcut}
              onToggle={togglePanel}
            />
            <div
              data-testid="tab-window-strip"
              role="tablist"
              aria-label="Documents under review"
              className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
            >
              {panelItems.map((tab) => {
                const isActive = tab.path === activePath;
                const name = getPathLeaf(tab.path) ?? tab.path;
                return (
                  <div
                    key={tab.path}
                    className={cn(
                      "flex min-w-0 max-w-64 shrink-0 items-center gap-1 rounded-[7px] border border-transparent pl-2.5 pr-1 text-sm",
                      isActive
                        ? "border-stone-300 bg-white text-stone-950 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-50"
                        : "text-stone-600 hover:bg-stone-100 dark:text-slate-300 dark:hover:bg-slate-800/60",
                    )}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      title={tab.path}
                      data-testid={`tab-window-tab-${tab.path}`}
                      data-active={isActive ? "true" : "false"}
                      data-blocking={tab.blocking ? "true" : "false"}
                      className="flex min-w-0 items-center gap-1.5 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-950/25 dark:focus-visible:ring-slate-50/30"
                      onClick={() => activate(tab.path)}
                    >
                      {tab.blocking ? <BlockingMark path={tab.path} /> : null}
                      <span className="truncate">{name}</span>
                      <TabStateMark
                        path={tab.path}
                        done={tab.done}
                        openThreads={tab.openThreads}
                      />
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Close ${name}`}
                      data-testid={`tab-window-close-${tab.path}`}
                      onClick={() => closeByReviewer(tab.path)}
                    >
                      <X />
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          {tabs.length === 0 ? (
            <div
              data-testid="tab-window-empty"
              className="flex h-full items-center justify-center px-6 text-center text-sm text-slate-500 dark:text-slate-400"
            >
              {closeFailed
                ? "All reviews are done. Close this tab from the tab bar."
                : "Waiting for documents to review."}
            </div>
          ) : null}
          {tabs
            .filter((tab) => activated.includes(tab.path))
            .map((tab) => {
              const title = getPathLeaf(tab.path) ?? tab.path;
              const className = cn(
                "absolute inset-0 size-full border-0",
                tab.path !== activePath && "hidden",
              );
              if (isHtmlDocument(tab.path)) {
                const frame = buildHtmlFrame(tab.path, metadata[tab.path]);
                const round = metadata[tab.path]?.round ?? null;
                return frame ? (
                  <HtmlTab
                    key={`${tab.path}\n${frame.src}\n${round}`}
                    path={tab.path}
                    title={title}
                    frame={frame}
                    round={round}
                    page={pages[tab.path] ?? null}
                    answerTimeoutMs={pageAnswerTimeoutMs}
                    active={tab.path === activePath}
                    revision={revision}
                    onPageChange={(page) => receivePage(tab.path, page)}
                  />
                ) : null;
              }
              return (
                <iframe
                  key={`${tab.path}\n${tab.visit ?? 0}`}
                  data-testid={`tab-window-frame-${tab.path}`}
                  title={title}
                  src={buildTabFrameUrl(tab.path, tab.label, tab.since)}
                  // Keys pressed in a document stay in its frame.
                  onLoad={(event) =>
                    event.currentTarget.contentWindow?.addEventListener(
                      "keydown",
                      handleShortcut,
                      { capture: true },
                    )
                  }
                  className={className}
                />
              );
            })}
        </div>
      </div>
    </main>
  );
}
