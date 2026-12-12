import {
  Check,
  OctagonAlert,
  PanelLeftClose,
  PanelLeftOpen,
  X,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { getPathLeaf } from "./app-navigation";
import { Button } from "./components/ui/button";
import { cn } from "./lib/utils";
import { getDocumentProjectLabel } from "./tab-panel";

export interface TabPanelItem {
  path: string;
  title: string;
  blocking: boolean;
  done: boolean;
  openThreads: number;
}

export function TabStateMark({
  path,
  done,
  openThreads,
}: {
  path: string;
  done: boolean;
  openThreads: number;
}) {
  if (done) {
    return (
      <Check
        data-testid={`tab-window-done-${path}`}
        aria-label="Review delivered"
        className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
      />
    );
  }
  return openThreads > 0 ? (
    <span
      data-testid={`tab-window-open-${path}`}
      role="img"
      aria-label={`${openThreads} open threads`}
      className="size-1.5 shrink-0 rounded-full bg-amber-500"
    />
  ) : null;
}

export function BlockingMark({ path }: { path: string }) {
  return (
    <OctagonAlert
      data-testid={`tab-window-blocking-${path}`}
      aria-label="Blocking"
      className="size-3.5 shrink-0 text-red-600 dark:text-red-400"
    />
  );
}

export function TabPanelToggle({
  open,
  shortcut,
  onToggle,
}: {
  open: boolean;
  shortcut: string;
  onToggle: () => void;
}) {
  const label = open ? "Hide document list" : "Show document list";
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-lg"
      aria-label={label}
      aria-expanded={open}
      title={`${label} (${shortcut})`}
      data-testid="tab-window-panel-toggle"
      onClick={onToggle}
    >
      {open ? <PanelLeftClose /> : <PanelLeftOpen />}
    </Button>
  );
}

/** Every open document, listed down the left of the tab window. */
export function TabPanel({
  items,
  activePath,
  shortcut,
  onActivate,
  onClose,
  onToggle,
}: {
  items: TabPanelItem[];
  activePath: string | null;
  shortcut: string;
  onActivate: (path: string) => void;
  onClose: (path: string) => void;
  onToggle: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  // A long list follows the document that comes forward on its own.
  useEffect(() => {
    if (!activePath) return;
    listRef.current
      ?.querySelector('[data-testid^="tab-window-tab-"][data-active="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activePath]);

  return (
    <aside
      data-testid="tab-window-panel"
      className="flex w-65 max-w-[45vw] shrink-0 flex-col border-r border-stone-200 bg-stone-50 dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-stone-200 py-1.5 pr-2 pl-3 dark:border-slate-800">
        <span className="truncate text-xs font-medium text-stone-500 dark:text-slate-400">
          Documents
        </span>
        <TabPanelToggle open shortcut={shortcut} onToggle={onToggle} />
      </div>
      <div
        ref={listRef}
        role="tablist"
        aria-orientation="vertical"
        aria-label="Documents under review"
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5"
      >
        {items.map((item) => {
          const isActive = item.path === activePath;
          return (
            <div
              key={item.path}
              className={cn(
                "group flex shrink-0 items-start gap-1 rounded-[7px] border border-transparent pr-1 text-sm",
                isActive
                  ? "border-stone-300 bg-white text-stone-950 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-50"
                  : "text-stone-600 hover:bg-stone-100 dark:text-slate-300 dark:hover:bg-slate-800/60",
                item.blocking &&
                  "border-l-3 border-l-red-500 dark:border-l-red-500",
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                title={item.path}
                data-testid={`tab-window-tab-${item.path}`}
                data-active={isActive ? "true" : "false"}
                data-blocking={item.blocking ? "true" : "false"}
                className="min-w-0 flex-1 rounded-[6px] py-1.5 pl-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-950/25 dark:focus-visible:ring-slate-50/30"
                onClick={() => onActivate(item.path)}
              >
                <span className="flex items-center gap-1.5">
                  {item.blocking ? <BlockingMark path={item.path} /> : null}
                  <span
                    className={cn(
                      "line-clamp-2 min-w-0 flex-1 break-words leading-snug",
                      isActive && "font-medium",
                    )}
                  >
                    {item.title}
                  </span>
                  <TabStateMark
                    path={item.path}
                    done={item.done}
                    openThreads={item.openThreads}
                  />
                </span>
                <span className="block truncate text-xs text-stone-400 dark:text-slate-500">
                  {getDocumentProjectLabel(item.path)}
                </span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Close ${getPathLeaf(item.path) ?? item.path}`}
                data-testid={`tab-window-close-${item.path}`}
                className="mt-1.5 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                onClick={() => onClose(item.path)}
              >
                <X />
              </Button>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
