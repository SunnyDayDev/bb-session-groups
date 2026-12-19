import {
  definePluginApp,
  experimental_useProviders,
  experimental_useSidebarThreads,
  useRpc,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { SessionGroup } from "./sidebar";
import type { rpcContract } from "./server";
import { groupThreads } from "./groups";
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
  projectId: string;
  section: HTMLElement;
  body: HTMLElement;
  archiveButtonClass: string;
}
interface ArchiveRequest {
  projectId: string;
  trigger: HTMLButtonElement;
}

const personalProject = "proj_personal";
const activityZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function SessionGroupsSidebar() {
  const rpc = useRpc<Methods>();
  const { values } = useSettings();
  const { threads } = experimental_useSidebarThreads();
  const { providers } = experimental_useProviders();
  const [snapshot, setSnapshot] = useState<Snapshot>([]);
  const [preferences, setPreferences] = useState<SidebarPreferences>();
  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  const [expanded, setExpanded] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [archiveRequest, setArchiveRequest] = useState<ArchiveRequest>();
  const [archivingProjects, setArchivingProjects] = useState<ReadonlySet<string>>(new Set());
  const masks = useRef(new Set<HTMLElement>());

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
  }, [refresh, threads.length, values?.groups, values?.inactive]);

  const byProject = useMemo(() => groupThreads(threads, snapshot), [threads, snapshot]);
  const providerIcons = useMemo(
    () => new Map(preferences?.showProviderIcons ? providers.map((provider) => [provider.id, provider]) : []),
    [preferences?.showProviderIcons, providers],
  );
  const showActive = preferences?.threadLifecycles?.includes("active") ?? false;
  const organizeByProject = showActive && preferences?.organizationMode === "project";

  useEffect(() => {
    let frame = 0;
    function sync() {
      frame = 0;
      const nextGroups: ProjectGroup[] = [];
      if (organizeByProject) {
        const sections = document.querySelectorAll<HTMLElement>(
          '[data-sidebar-project-id], [data-sidebar-visibility-group="threads"]',
        );
        for (const section of sections) {
          const projectId = section.dataset.sidebarProjectId ?? personalProject;
          if (!byProject.has(projectId) || nextGroups.some((g) => g.projectId === projectId)) continue;
          const header = section.querySelector<HTMLElement>('[data-sidebar-sticky-tier="label"]');
          if (!header) continue;
          const body = header.nextElementSibling;
          if (!(body instanceof HTMLElement) || !body.classList.contains("mt-1")) continue;
          const newThread = header.querySelector('button[aria-label^="New thread"]');
          nextGroups.push({
            projectId,
            section,
            body,
            archiveButtonClass: newThread?.className ?? "",
          });
        }
      }
      setGroups((previous) =>
        previous.length === nextGroups.length &&
        previous.every(
          (group, index) =>
            group.projectId === nextGroups[index].projectId &&
            group.section === nextGroups[index].section &&
            group.body === nextGroups[index].body &&
            group.archiveButtonClass === nextGroups[index].archiveButtonClass,
        )
          ? previous
          : nextGroups,
      );

      syncMasks(document, nextGroups, byProject, masks.current);
    }

    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(sync);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-sidebar-thread-id",
        "data-sidebar-windowed-nav",
        "aria-expanded",
        "data-sidebar-project-id",
        "data-sidebar-sticky-tier",
      ],
    });
    sync();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [byProject, organizeByProject, showActive]);

  useEffect(
    () => () => {
      syncMasks(document, [], new Map(), masks.current);
    },
    [],
  );

  function toggle(key: string, value: boolean) {
    setExpanded((previous) => new Map(previous).set(key, value));
  }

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
      {groups.map(({ projectId, body, archiveButtonClass }) => {
        const rows = byProject.get(projectId);
        if (!body.isConnected || !rows || !organizeByProject) return null;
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
                onArchive={(trigger) => setArchiveRequest({ projectId, trigger })}
              />
            );
          }),
          body,
          projectId,
        );
      })}
      {archiveRequest && (
        <ArchiveDialog
          request={archiveRequest}
          onClose={() => {
            setArchiveRequest(undefined);
            if (archiveRequest.trigger.isConnected) archiveRequest.trigger.focus({ preventScroll: true });
          }}
          onConfirm={(threadIds) => void archive(archiveRequest.projectId, threadIds)}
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
    void rpc.call("preview_archive", { projectId, timeZone: activityZone() }).then(
      ({ threads }) => {
        if (!current) return;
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
  }, [projectId, rpc]);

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
