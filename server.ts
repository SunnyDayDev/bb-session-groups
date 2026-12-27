import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { assignGroups, parseRules, groupSchema } from "./rules.ts";
import { listThreads, readMetadata } from "./threads.ts";
import { sessionPlan, inactivityWindow } from "./inactivity.ts";

const timeZone = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });
const projectId = z.string().min(1).max(128);
const threadIds = z.array(z.string().min(1).max(128));
const target = z.object({ timeZone, projectId });
const snapshot = z.object({
  groups: z.array(groupSchema),
});
export const rpcContract = defineRpcContract({
  save_groups: {
    input: z.object({ expected: z.string(), groups: z.string().max(65536) }),
    output: z.object({ groups: z.string(), conflict: z.boolean() }),
  },
  list_groups: {
    input: z.object({ timeZone }),
    output: snapshot,
  },
  preview_archive: {
    input: target.extend({ threadIds: threadIds.optional() }),
    output: z.object({
      threads: z.array(z.object({ id: z.string(), title: z.string() })),
    }),
  },
  archive_inactive: {
    input: target.extend({ threadIds: threadIds.min(1) }),
    output: z.object({ archived: z.number(), skipped: z.number(), failed: z.number() }),
  },
});

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    groups: {
      type: "string",
      label: "Исходные правила (JSON) для ручной правки",
      default: "[]",
      experimental_schema: z
        .string()
        .max(65536)
        .refine((value) => {
          try {
            parseRules(value);
            return true;
          } catch {
            return false;
          }
        }, "Проверьте JSON, условия и уникальность имён групп"),
    },
    inactive: { type: "boolean", label: "Группировать неактивные сессии", default: true },
  });
  const threads = bb.sdk.threads;
  const busyProjects = new Set<string>();
  async function loadPlan(zone: string, forArchive = true) {
    const config = await settings.get();
    const rules = parseRules(config.groups);
    const listed = await listThreads(threads, forArchive);
    const metadata = await readMetadata(threads, listed);
    const { groups, assigned } = assignGroups(listed, metadata, rules);
    if (!config.inactive) return { groups, plan: [] };
    const inactive = inactivityWindow(zone);
    const readOnlyUpdates = listed.filter((thread) => {
      if (assigned.has(thread.id) || thread.visibility !== "visible" || thread.lastReadAt == null)
        return false;
      // BB records lastReadAt and updatedAt in consecutive clock reads.
      const readDelta = thread.updatedAt - thread.lastReadAt;
      return readDelta >= 0 && readDelta <= 2 && !inactive(thread) && inactive(thread, thread.createdAt);
    });
    const activityTimes = new Map<string, number>();
    for (let offset = 0; offset < readOnlyUpdates.length; offset += 8) {
      await Promise.all(
        readOnlyUpdates.slice(offset, offset + 8).map(async (thread) => {
          try {
            const [event] = await threads.events.list({ threadId: thread.id, order: "desc", limit: "1" });
            activityTimes.set(thread.id, event?.createdAt ?? thread.createdAt);
          } catch {
            // Keep the newer timestamp if the thread's event history is unavailable.
          }
        }),
      );
    }
    const { visible, plan } = sessionPlan(listed, zone, activityTimes, assigned);
    if (visible.length)
      groups.push({ key: "inactive", label: "Неактивные", collapsed: true, ids: visible.map((t) => t.id) });
    return { groups, plan };
  }

  // Serialize the read/check/write sequence across editor windows.
  let pending = Promise.resolve();
  bb.rpc.register(rpcContract, {
    async save_groups({ expected, groups }) {
      const save = pending.then(async () => {
        const current = await settings.get();
        if (current.groups !== expected) return { groups: current.groups, conflict: true };
        parseRules(groups);
        const saved = await settings.experimental_set({ groups });
        return { groups: saved.groups, conflict: false };
      });
      pending = save.then(
        () => {},
        () => {},
      );
      return save;
    },
    async list_groups({ timeZone }) {
      const { groups } = await loadPlan(timeZone, false);
      return { groups };
    },
    async preview_archive({ projectId, timeZone, threadIds }) {
      // Narrow only the result. A hidden descendant outside the list still blocks its ancestors.
      const candidates = threadIds && new Set(threadIds);
      return {
        threads: (await loadPlan(timeZone)).plan
          .filter((thread) => thread.projectId === projectId && (!candidates || candidates.has(thread.id)))
          .map(({ id, title, titleFallback }) => ({
            id,
            title: title ?? titleFallback ?? "Сессия без названия",
          })),
      };
    },
    async archive_inactive({ projectId, timeZone, threadIds }) {
      if (busyProjects.has(projectId)) throw new Error("Архивирование уже выполняется.");
      busyProjects.add(projectId);
      try {
        const reviewed = new Set(threadIds);
        const archived = new Set<string>();
        const failed = new Set<string>();
        const { plan: initial } = await loadPlan(timeZone);
        for (const root of initial) {
          if (root.projectId !== projectId || !reviewed.has(root.id)) continue;
          if (archived.has(root.id)) continue;
          try {
            // A session can resume or gain children while the dialog is open
            // or while another thread from this batch is being archived.
            const { plan: fresh } = await loadPlan(timeZone);
            const thread = fresh.find((t) => t.id === root.id && t.projectId === projectId);
            if (!thread) continue;
            const result = await threads.archive({ threadId: thread.id });
            for (const id of result.archivedThreadIds) {
              if (reviewed.has(id)) archived.add(id);
            }
          } catch (error) {
            failed.add(root.id);
            bb.log.warn(`Could not archive inactive session ${root.id}: ${String(error)}`);
          }
        }
        const failures = [...failed].filter((id) => !archived.has(id)).length;
        return {
          archived: archived.size,
          failed: failures,
          skipped: reviewed.size - archived.size - failures,
        };
      } finally {
        busyProjects.delete(projectId);
      }
    },
  });
}
