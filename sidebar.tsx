import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadActionsContextMenu as ThreadContextMenu,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  experimental_ThreadRowMetadata as ThreadRowMetadata,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  ThreadTitle,
  useBbContext,
  useBbNavigate,
  useSdk,
  useSidebarThreadRowStatus,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { useId, useState, type MouseEvent } from "react";

type Provider = React.ComponentProps<typeof ProviderIcon>["provider"];

interface SessionGroupProps {
  kind: string;
  label: string;
  icon?: string;
  threads: readonly PluginSidebarThread[];
  providers: ReadonlyMap<string, Provider>;
  showMetadata: boolean;
  expanded: boolean;
  archiveButtonClass: string;
  archiving: boolean;
  onToggle(): void;
  onArchive(trigger: HTMLButtonElement): void;
}

export function SessionGroup({
  kind,
  label,
  icon,
  threads,
  providers,
  showMetadata,
  expanded,
  archiveButtonClass,
  archiving,
  onToggle,
  onArchive,
}: SessionGroupProps) {
  const panelId = useId();
  const selectedId = useBbContext().threadId;
  const visibleThreads = expanded
    ? threads
    : kind !== "inactive"
      ? []
      : threads.filter((thread) => thread.id === selectedId);
  return (
    <div className="bb-session-groups-group" data-session-group={kind}>
      <div className="bb-session-groups-heading bb-session-groups-row text-xs font-normal leading-5 text-muted-foreground">
        <button
          type="button"
          className="bb-session-groups-toggle outline-none ring-sidebar-ring focus-visible:ring-2"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={(event) => {
            onToggle();
            if (event.detail > 0) event.currentTarget.blur();
          }}
        >
          {icon ? (
            <span className="bb-session-groups-icon" aria-hidden>
              {icon}
            </span>
          ) : kind !== "inactive" ? (
            <Icon name="Layers" className="size-4" aria-hidden />
          ) : (
            <span aria-hidden="true" className="bb-session-groups-sleep">
              Z<sup>z</sup>
            </span>
          )}
          <span>
            {label} ({threads.length})
          </span>
          <Icon name="ChevronRight" className="bb-session-groups-chevron size-3" aria-hidden />
        </button>
        {kind === "inactive" && (
          <button
            type="button"
            className={`${archiveButtonClass} bb-session-groups-archive`}
            aria-label="Архивировать неактивные сессии"
            title="Архивировать неактивные сессии"
            aria-haspopup="dialog"
            disabled={archiving}
            onClick={(event) => onArchive(event.currentTarget)}
          >
            <Icon name="Archive" className="size-4 max-md:pointer-coarse:size-5" aria-hidden />
          </button>
        )}
      </div>
      <div id={panelId} className="bb-session-groups-children" hidden={!visibleThreads.length}>
        {visibleThreads.map((thread) => (
          <GroupThread
            key={thread.id}
            thread={thread}
            selected={thread.id === selectedId}
            provider={providers.get(thread.providerId)}
            showMetadata={showMetadata}
          />
        ))}
      </div>
    </div>
  );
}

function GroupThread({
  thread,
  selected,
  provider,
  showMetadata,
}: {
  thread: PluginSidebarThread;
  selected: boolean;
  provider?: Provider;
  showMetadata: boolean;
}) {
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const rowStatus = useSidebarThreadRowStatus(thread.id);
  const [name, setName] = useState<string | null>(null);
  const [renameError, setRenameError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const target = {
    ...thread,
    environment: thread.environment?.id ? { id: thread.environment.id, path: thread.environment.path } : null,
  };

  function requestRename() {
    setRenameError(false);
    setName(thread.title ?? thread.titleFallback ?? "");
  }

  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (event.altKey || event.shiftKey) return;
    event.preventDefault();
    navigate.toThread(thread.id, { split: event.metaKey || event.ctrlKey });
  }

  async function saveName() {
    const title = name?.trim();
    if (!title || saving) return;
    setSaving(true);
    try {
      await sdk.threads.update({ threadId: thread.id, title });
      setName(null);
    } catch {
      setRenameError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <ThreadContextMenu
      thread={target}
      requestRename={requestRename}
      disabled={name !== null}
      onOpenChange={setMenuOpen}
    >
      <div
        className="bb-session-groups-thread bb-session-groups-row text-sm text-sidebar-foreground"
        data-selected={selected || undefined}
        data-menu-open={menuOpen || undefined}
      >
        {name === null ? (
          <div className="bb-session-groups-thread-content">
            <a
              href={thread.href}
              data-sidebar-thread-id={thread.id}
              data-sidebar-thread-shortcut-target=""
              aria-current={selected ? "page" : undefined}
              onClick={open}
              title={thread.displayTitle}
            >
              {provider && (
                <span className="inline-flex size-4 shrink-0 items-center justify-center">
                  <ProviderIcon providerKind="agent" provider={provider} className="size-3.5" />
                </span>
              )}
              <span className="bb-session-groups-thread-title">
                <ThreadTitle threadId={thread.id} />
              </span>
            </a>
            {showMetadata && <ThreadRowMetadata thread={thread} />}
          </div>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveName();
            }}
          >
            <input
              autoFocus
              aria-label="Название сессии"
              value={name}
              disabled={saving}
              onChange={(event) => setName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setName(null);
                }
              }}
            />
            {renameError && <span role="alert">Не удалось сохранить название.</span>}
          </form>
        )}
        {name === null && (
          <>
            <ThreadStatusGlyph indicator={thread.indicator} rowStatus={rowStatus} />
            <ThreadActionsMenu
              thread={target}
              requestRename={requestRename}
              side="right"
              align="start"
              onOpenChange={setMenuOpen}
              trigger={(props) => (
                <button
                  {...props}
                  type="button"
                  className="bb-session-groups-thread-actions"
                  aria-label="Thread actions"
                >
                  <Icon name="MoreHorizontal" className="size-4" aria-hidden />
                </button>
              )}
            />
          </>
        )}
      </div>
    </ThreadContextMenu>
  );
}
