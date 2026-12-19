import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Thread } from "./inactivity.ts";

type Threads = BbPluginApi["sdk"]["threads"];

export async function listThreads(api: Threads, withArchive: boolean) {
  const listed: Thread[] = [];
  const seen = new Set<string>();
  const limit = 100;
  for (const archived of withArchive ? [false, true] : [false]) {
    for (let offset = 0; ; offset += limit) {
      const page = await api.list({ archived, includeHidden: true, limit, offset });
      for (const row of page) {
        if (!row.id || seen.has(row.id) || (row.archivedAt !== null) !== archived)
          throw Error("Список сессий изменился");
        seen.add(row.id);
        listed.push(row);
      }
      if (page.length < limit) break;
    }
  }
  if (withArchive) {
    const { total } = await api.count({ includeArchived: true, includeHidden: true });
    if (total !== listed.length) throw Error("Не удалось проверить все связи сессий");
  }
  return listed;
}

export async function readMetadata(api: Threads, threads: readonly Thread[]) {
  const origins = new Map<string, string[]>();
  for (const { originPluginId, visibility, id, archivedAt } of threads) {
    if (!originPluginId || visibility !== "visible" || archivedAt !== null) continue;
    const ids = origins.get(originPluginId) ?? [];
    ids.push(id);
    origins.set(originPluginId, ids);
  }
  const metadata = new Map<string, Record<string, unknown>>();
  for (const [pluginId, ids] of origins) {
    for (let offset = 0; offset < ids.length; offset += 200) {
      const threadIds = ids.slice(offset, offset + 200);
      const result = await api.experimental_listPluginMetadata({ pluginId, threadIds });
      // The SDK omits rows without a namespace. A failed request must not mean "untagged".
      for (const row of result.threads) {
        if (!threadIds.includes(row.threadId) || metadata.has(row.threadId))
          throw Error("Неожиданные метаданные сессии");
        metadata.set(row.threadId, row.metadata);
      }
    }
  }
  return metadata;
}
