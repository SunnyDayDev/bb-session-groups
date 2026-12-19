import { z } from "zod";
import type { Thread } from "./inactivity.ts";

const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}]+$/u);
const match = z
  .strictObject({
    projectId: name.optional(),
    originPluginId: name.optional(),
    providerId: name.optional(),
    sectionId: name.optional(),
    titleContains: name.optional(),
    metadata: z
      .record(name, z.union([z.string(), z.number(), z.boolean()]))
      .refine((value) => Object.keys(value).length > 0)
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "Укажите хотя бы одно условие");
const rule = z.strictObject({
  name,
  label: name.optional(),
  collapsed: z.boolean().default(true),
  icon: z.string().trim().min(1).max(16).optional(),
  match: match.optional(),
});
const rules = z
  .array(rule)
  .max(100)
  .refine(
    (items) => new Set(items.map((item) => item.name)).size === items.length,
    "Имена групп должны быть уникальны",
  );
export function parseRules(text: string) {
  return rules.parse(JSON.parse(text));
}
export const groupSchema = z.object({
  key: z.string(),
  label: z.string(),
  icon: z.string().optional(),
  collapsed: z.boolean(),
  ids: z.array(z.string()),
});
type Rules = z.infer<typeof rules>;
type Metadata = Record<string, unknown>;

function matches(thread: Thread, meta: Metadata, condition: z.infer<typeof match>) {
  const { titleContains, metadata, ...exact } = condition;
  if (
    titleContains &&
    !(thread.title ?? thread.titleFallback ?? "").toLowerCase().includes(titleContains.toLowerCase())
  )
    return false;
  if (
    metadata &&
    !Object.entries(metadata).every(([key, value]) => Object.hasOwn(meta, key) && meta[key] === value)
  )
    return false;
  return Object.entries(exact).every(([key, value]) => thread[key as keyof typeof exact] === value);
}

export function assignGroups(
  threads: readonly Thread[],
  metadata: ReadonlyMap<string, Metadata>,
  config: Rules,
) {
  const settings = new Map(config.map((item, index) => [item.name, { item, index }]));
  const byName = new Map<string, string[]>();
  const assigned = new Set<string>();
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.visibility !== "visible") continue;
    const meta = metadata.get(thread.id) ?? {};
    const tag = name.safeParse(meta.sessionGroup);
    const group = tag.success
      ? tag.data
      : config.find((r) => r.match && matches(thread, meta, r.match))?.name;
    if (!group) continue;
    const ids = byName.get(group) ?? [];
    ids.push(thread.id);
    assigned.add(thread.id);
    byName.set(group, ids);
  }
  const rank = (key: string) => settings.get(key)?.index ?? config.length;
  const groups = [...byName]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, "ru"))
    .map(([id, ids]) => {
      const item = settings.get(id)?.item;
      return {
        key: "named:" + id,
        label: item?.label ?? id,
        collapsed: item?.collapsed ?? true,
        ...(item?.icon ? { icon: item.icon } : {}),
        ids,
      };
    });
  return { groups, assigned };
}
