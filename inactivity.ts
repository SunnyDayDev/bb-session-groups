import type { BbPluginApi } from "@get-bb/plugin-sdk";

export type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];

export function inactivityWindow(timeZone: string, now = Date.now()) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  function calendarDate(timestamp: number) {
    const parts = format.formatToParts(timestamp);
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)!.value;
    return [get("year"), get("month"), get("day")];
  }
  const [year, month, day] = calendarDate(now).map(Number);
  const yesterday = new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);

  return (thread: Thread, lastUpdatedAt = thread.updatedAt) =>
    thread.archivedAt === null &&
    thread.pinnedAt === null &&
    (thread.runtime.displayStatus === "idle" || thread.runtime.displayStatus === "error") &&
    !thread.hasPendingInteraction &&
    thread.queuedWork === "none" &&
    Object.values(thread.activity).every((count) => count === 0) &&
    calendarDate(Math.max(thread.createdAt, lastUpdatedAt, thread.latestAttentionAt)).join("-") < yesterday;
}

export function sessionPlan(
  threads: readonly Thread[],
  timeZone: string,
  activityTimes?: ReadonlyMap<string, number>,
  assigned: ReadonlySet<string> = new Set(),
) {
  const inactive = inactivityWindow(timeZone);
  const visible = threads.filter(
    (thread) =>
      thread.visibility === "visible" &&
      !assigned.has(thread.id) &&
      inactive(thread, activityTimes?.get(thread.id)),
  );

  // archive(threadId) cannot constrain the cascade. Exclude every ancestor
  // of a live session, including paths through hidden or archived threads.
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const ancestors = new Set<string>();
  const pending = threads.filter((thread) => thread.archivedAt === null);
  while (pending.length) {
    const thread = pending.pop()!;
    for (const id of [
      thread.parentThreadId,
      thread.lifecycleOwnerThreadId,
      thread.visibility === "hidden" ? thread.sourceThreadId : null,
    ]) {
      if (!id || ancestors.has(id)) continue;
      ancestors.add(id);
      const parent = byId.get(id);
      if (parent) pending.push(parent);
    }
  }
  const plan = visible.filter((thread) => !ancestors.has(thread.id));
  return { visible, plan };
}
