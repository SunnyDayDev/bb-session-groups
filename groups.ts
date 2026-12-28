import type { z } from "zod";
import type { groupSchema } from "./rules.ts";

interface Session {
  id: string;
  projectId: string;
  updatedAt: number;
  isArchived: boolean;
  isHidden: boolean;
  isPinned: boolean;
  pinnedAt: number | null;
}

type Group = z.infer<typeof groupSchema>;

export function isUnpinned(thread: Session) {
  return thread.isPinned === false && thread.pinnedAt === null;
}

// Keep live sidebar rows and their host actions. The server supplies membership only.
export function groupThreads<T extends Session>(
  threads: readonly T[],
  snapshot: readonly Group[],
  allowed?: ReadonlySet<string>,
) {
  type Rows = Omit<Group, "ids"> & { threads: T[] };
  const projects = new Map<string, Rows[]>();
  const live = new Map(threads.map((thread) => [thread.id, thread]));
  for (const { ids, ...group } of snapshot) {
    const buckets = new Map<string, T[]>();
    for (const id of ids) {
      if (allowed && !allowed.has(id)) continue;
      const thread = live.get(id);
      if (!thread || thread.isArchived || thread.isHidden) continue;
      if (group.key === "inactive" && !isUnpinned(thread)) continue;
      live.delete(id);
      const rows = buckets.get(thread.projectId) ?? [];
      rows.push(thread);
      buckets.set(thread.projectId, rows);
    }
    for (const [project, rows] of buckets) {
      rows.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
      const groups = projects.get(project) ?? [];
      groups.push({ ...group, threads: rows });
      projects.set(project, groups);
    }
  }
  return projects;
}
