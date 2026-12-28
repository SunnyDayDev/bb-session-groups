import {
  definePluginApp,
  experimental_useProviders,
  experimental_useSidebarThreads,
  useRpc,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { SessionGroup } from "./sidebar";
import type { rpcContract } from "./server";
import { groupThreads, isUnpinned } from "./groups";
import { listRoot, readScope, scopeAttribute, type ListScope } from "./scope";
import { syncMasks } from "./masks";
import { GroupSettings } from "./settings";
import "./app.css";

type Methods = typeof rpcContract;
type Snapshot = Methods["list_groups"]["output"]["_output"]["groups"];
interface SidebarPreferences {
  organizationMode: string;
  threadLifecycles: string[];
  showProviderIcons: boolean;
  showRowMetadata: boolean;
}
interface ProjectGroup {
  scope: ListScope;
  projectId: string;
  section: HTMLElement;
  body: HTMLElement;
  archiveButtonClass: string;
}
interface ArchiveRequest {
  scope: ListScope;
  body: HTMLElement;
  candidates: ReadonlySet<string>;
  projectId: string;
  trigger: HTMLButtonElement;
}

const personalProject = "proj_personal";
const activityZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function SessionGroupsSidebar() {
  const rpc = useRpc<Methods>();
  const { values } = useSettings();
  const { threads, status } = experimental_useSidebarThreads();
  const { providers } = experimental_useProviders();
  const [snapshot, setSnapshot] = useState<Snapshot>([]);
  const [preferences, setPreferences] = useState<SidebarPreferences>();
  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  const [expanded, setExpanded] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [archiveRequest, setArchiveRequest] = useState<ArchiveRequest>();
  const [archivingProjects, setArchivingProjects] = useState<ReadonlySet<string>>(new Set());
  const masks = useRef(new Set<HTMLElement>());

  // Pinning can change membership without changing the number or order of rows.
  const { protectedIds, pinKey } = useMemo(() => {
    const ids = threads.filter((row) => !isUnpinned(row)).map((row) => row.id);
    return { protectedIds: new Set(ids), pinKey: JSON.stringify(ids.sort()) };
  }, [threads]);

  // Don't restore stale membership on unpin while the next RPC is in flight.
  useLayoutEffect(() => {
    const inactive = snapshot.find((group) => group.key === "inactive");
    if (!inactive) return;
    if (status !== "ready") {
      setSnapshot(snapshot.filter((group) => group !== inactive));
      return;
    }
    if (!protectedIds.size || !inactive.ids.some((id) => protectedIds.has(id))) return;
    const ids = inactive.ids.filter((id) => !protectedIds.has(id));
    setSnapshot(snapshot.map((group) => (group === inactive ? { ...group, ids } : group)));
  }, [protectedIds, snapshot, status]);

  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const { groups } = await rpc.call("list_groups", { timeZone: activityZone() });
      if (current === generation.current) setSnapshot(groups);
    } catch {
      if (current === generation.current) setSnapshot([]);
    }
  }, [rpc]);

  useEffect(() => {
    const controller = new AbortController();
    let request = 0;
    async function readPreferences() {
      const current = ++request;
      try {
        const response = await fetch("/api/v1/plugins/thread-list/rpc/listPreferences", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "null",
          signal: controller.signal,
        });
        const data = (await response.json()) as { ok: boolean; result: { preferences: SidebarPreferences } };
        if (current === request && response.ok && data.ok) setPreferences(data.result.preferences);
      } catch {
        // The layout is safe to leave to the host until its preferences load.
      }
    }

    function update() {
      if (document.hidden) return;
      void readPreferences();
      void refresh();
    }
    function onFilterClick(event: Event) {
      if (
        event.target instanceof Element &&
        event.target.closest('[role="menuitemcheckbox"],[role="menuitemradio"]')
      ) {
        window.setTimeout(() => {
          if (!controller.signal.aborted) void readPreferences();
        }, 350);
      }
    }
    update();
    const timer = window.setInterval(update, 15_000);
    window.addEventListener("focus", update, { signal: controller.signal });
    document.addEventListener("click", onFilterClick, { signal: controller.signal });
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [refresh, threads.length, pinKey, status, values?.groups, values?.inactive]);

  const providerIcons = useMemo(
    () => new Map(preferences?.showProviderIcons ? providers.map((provider) => [provider.id, provider]) : []),
    [preferences?.showProviderIcons, providers],
  );
  const showActive = preferences?.threadLifecycles?.includes("active") ?? false;
  const organizeByProject = showActive && preferences?.organizationMode === "project";

  const mounts = useMemo(() => {
    if (!organizeByProject) return [];
    const byScope = new Map<ListScope, ReturnType<typeof groupThreads<(typeof threads)[number]>>>();
    return groups.flatMap((mount) => {
      const { scope, projectId } = mount;
      let projects = byScope.get(scope);
      if (!projects) {
        projects = groupThreads(threads, snapshot, scope.ids);
        byScope.set(scope, projects);
      }
      const rows = projects.get(projectId);
      return rows ? [{ ...mount, groups: rows }] : [];
    });
  }, [groups, threads, snapshot, organizeByProject]);

  useLayoutEffect(() => {
    let frame = 0;
    let disposed = false;
    function sync() {
      frame = 0;
      const nextGroups: ProjectGroup[] = [];
      if (organizeByProject) {
        const sections = document.querySelectorAll<HTMLElement>(
          '[data-sidebar-project-id], [data-sidebar-visibility-group="threads"]',
        );
        for (const section of sections) {
          const projectId = section.dataset.sidebarProjectId ?? personalProject;
          const scope = readScope(listRoot(section));
          if (!scope || nextGroups.some((g) => g.scope === scope && g.projectId === projectId)) continue;
          const header = section.querySelector<HTMLElement>('[data-sidebar-sticky-tier="label"]');
          if (!header) continue;
          const body = header.nextElementSibling;
          if (
            !(body instanceof HTMLElement) ||
            !body.classList.contains("mt-1") ||
            body.closest('[data-sidebar-visibility-group="pinned"]') ||
            listRoot(body) !== scope.root
          )
            continue;
          const newThread = header.querySelector('button[aria-label^="New thread"]');
          nextGroups.push({
            scope,
            projectId,
            section,
            body,
            archiveButtonClass: newThread?.className ?? "",
          });
        }
      }
      const same = (group: ProjectGroup, next: ProjectGroup) =>
        group.scope === next.scope &&
        group.projectId === next.projectId &&
        group.section === next.section &&
        group.body === next.body &&
        group.archiveButtonClass === next.archiveButtonClass;
      if (groups.length !== nextGroups.length || !groups.every((g, i) => same(g, nextGroups[i]))) {
        setGroups(nextGroups);
        syncMasks(
          document,
          mounts.filter((m) => nextGroups.some((n) => same(m, n))),
          masks.current,
        );
      } else {
        syncMasks(document, mounts, masks.current);
      }
    }

    const observer = new MutationObserver((changes) => {
      if (disposed) return;
      if (changes.some((change) => change.attributeName === scopeAttribute)) {
        cancelAnimationFrame(frame);
        sync();
        void refresh();
      } else if (!frame) frame = requestAnimationFrame(sync);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        scopeAttribute,
        "data-sidebar-thread-id",
        "data-sidebar-windowed-nav",
        "aria-expanded",
        "data-sidebar-project-id",
        "data-sidebar-visibility-group",
        "data-sidebar-sticky-tier",
      ],
    });
    sync();
    return () => {
      disposed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [groups, mounts, organizeByProject, refresh]);

  useLayoutEffect(
    () => () => {
      syncMasks(document, [], masks.current);
    },
    [],
  );

  function toggle(key: string, value: boolean) {
    setExpanded((previous) => new Map(previous).set(key, value));
  }

  function isCurrent(request: ArchiveRequest) {
    const { trigger, scope, projectId, body, candidates } = request;
    if (
      !trigger.isConnected ||
      !body.contains(trigger) ||
      readScope(listRoot(trigger)) !== scope ||
      values?.inactive === false
    )
      return false;
    const mount = mounts.find((m) => m.scope === scope && m.projectId === projectId && m.body === body);
    const rows = mount?.groups.find((group) => group.key === "inactive")?.threads;
    return !!rows && rows.length === candidates.size && rows.every((row) => candidates.has(row.id));
  }

  useLayoutEffect(() => {
    if (archiveRequest && !isCurrent(archiveRequest)) setArchiveRequest(undefined);
  });

  async function archive(projectId: string, threadIds: string[]) {
    setArchivingProjects((previous) => new Set(previous).add(projectId));
    try {
      const { skipped, failed } = await rpc.call("archive_inactive", {
        projectId,
        threadIds,
        timeZone: activityZone(),
      });
      if (skipped || failed) {
        const details = [];
        if (skipped) details.push(`Пропущено — ${skipped}.`);
        if (failed) details.push(`С ошибкой — ${failed}.`);
        toast.warning("Архивированы не все сессии", { description: details.join(" ") });
      }
    } catch {
      toast.error("Не удалось завершить архивирование сессий");
    } finally {
      await refresh();
      setArchivingProjects((previous) => {
        const next = new Set(previous);
        next.delete(projectId);
        return next;
      });
    }
  }

  return (
    <>
      {mounts.map(({ scope, projectId, body, archiveButtonClass, groups: rows }, index) => {
        if (!body.isConnected) return null;
        return createPortal(
          rows.map((group) => {
            const key = JSON.stringify([projectId, group.key]);
            const open = expanded.get(key) ?? !group.collapsed;
            return (
              <SessionGroup
                key={key}
                kind={group.key}
                label={group.label}
                icon={group.icon}
                threads={group.threads}
                providers={providerIcons}
                showMetadata={!!preferences?.showRowMetadata}
                expanded={open}
                archiveButtonClass={archiveButtonClass}
                archiving={archivingProjects.has(projectId)}
                onToggle={() => toggle(key, !open)}
                onArchive={(trigger) => {
                  const request = {
                    projectId,
                    trigger,
                    scope,
                    body,
                    candidates: new Set(group.threads.map((row) => row.id)),
                  };
                  if (isCurrent(request)) setArchiveRequest(request);
                }}
              />
            );
          }),
          body,
          JSON.stringify([index, projectId]),
        );
      })}
      {archiveRequest && (
        <ArchiveDialog
          request={archiveRequest}
          onClose={() => {
            setArchiveRequest(undefined);
            if (archiveRequest.trigger.isConnected) archiveRequest.trigger.focus({ preventScroll: true });
          }}
          onConfirm={(threadIds) => {
            if (isCurrent(archiveRequest)) void archive(archiveRequest.projectId, threadIds);
            else setArchiveRequest(undefined);
          }}
        />
      )}
    </>
  );
}

function ArchiveDialog({
  request,
  onClose,
  onConfirm,
}: {
  request: ArchiveRequest;
  onClose(): void;
  onConfirm(threadIds: string[]): void;
}) {
  const rpc = useRpc<Methods>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [threads, setThreads] = useState<Methods["preview_archive"]["output"]["_output"]["threads"]>();
  const [summary, setSummary] = useState("Проверяю список сессий…");
  const { projectId } = request;

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => {
      if (modal?.open) modal.close();
    };
  }, []);

  useEffect(() => {
    let current = true;
    void rpc
      .call("preview_archive", {
        projectId,
        timeZone: activityZone(),
        ...(request.scope.ids && { threadIds: [...request.candidates] }),
      })
      .then(
        (result) => {
          if (
            !current ||
            !request.trigger.isConnected ||
            readScope(listRoot(request.trigger)) !== request.scope
          )
            return;
          const threads = result.threads.filter((row) => request.candidates.has(row.id));
          setThreads(threads);
          setSummary(
            threads.length
              ? `Сессий к архивированию: ${threads.length}`
              : "Нет сессий для безопасного архивирования.",
          );
        },
        () => {
          if (current) setSummary("Не удалось получить список неактивных сессий.");
        },
      );
    return () => {
      current = false;
    };
  }, [projectId, request, rpc]);

  function confirm() {
    if (!threads?.length || !dialog.current?.open) return;
    dialog.current.close();
    onConfirm(threads.map(({ id }) => id));
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="bb-session-groups-dialog"
      aria-labelledby="bb-session-groups-dialog-title"
      onClose={onClose}
    >
      <h2 id="bb-session-groups-dialog-title">Архивировать неактивные сессии</h2>
      <p role="status">{summary}</p>
      {!!threads?.length && (
        <ul>
          {threads.map(({ id, title }) => (
            <li key={id}>{title}</li>
          ))}
        </ul>
      )}
      <div className="bb-session-groups-dialog-actions">
        <button autoFocus type="button" onClick={() => dialog.current?.close()}>
          Отмена
        </button>
        <button type="button" disabled={!threads?.length} onClick={confirm}>
          Архивировать
        </button>
      </div>
    </dialog>,
    document.body,
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({ id: "group-editor", title: "Группы сессий", component: GroupSettings });
  app.slots.experimental_appOverlay({ id: "session-groups", component: SessionGroupsSidebar });
});
