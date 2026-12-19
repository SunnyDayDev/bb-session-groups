import { parseRules } from "./rules";

export const fields = {
  titleContains: "Заголовок содержит",
  projectId: "Проект",
  providerId: "Провайдер",
  originPluginId: "Плагин-создатель",
  sectionId: "Раздел",
  metadata: "Метаданные",
};
export type Field = keyof typeof fields;
export type Condition = {
  field: Field;
  key: string;
  type: "string" | "number" | "boolean";
  value: string;
};
export function condition(field: Field, value: string | number | boolean = "", key = ""): Condition {
  return {
    field,
    key,
    type: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string",
    value: String(value),
  };
}

export function readDraft(source: string) {
  return parseRules(source).map(({ name, label = "", icon = "", collapsed, match }) => {
    const { metadata, ...exact } = match ?? {};
    const conditions = [
      ...Object.entries(exact).map(([field, value]) => condition(field as Field, value)),
      ...Object.entries(metadata ?? {}).map(([key, value]) => condition("metadata", value, key)),
    ];
    return { name, label, icon, collapsed, conditions };
  });
}
export type Draft = ReturnType<typeof readDraft>[number];

export function writeDraft(rows: Draft[]) {
  const names = new Set<string>();
  const rules = rows.map((row, index) => {
    const name = row.name.trim();
    const prefix = "Группа №" + (index + 1) + ". ";
    if (!name) throw Error(prefix + "Введите имя группы.");
    if (names.has(name)) throw Error(prefix + "Имя «" + name + "» уже занято.");
    names.add(name);
    const match = new Map<string, string>();
    const metadata = new Map<string, string | number | boolean>();
    for (const { field, key, type, value } of row.conditions) {
      if (field !== "metadata") {
        if (match.has(field)) throw Error(prefix + "Повтор условия «" + fields[field] + "».");
        if (!value.trim()) throw Error(prefix + "Заполните условие «" + fields[field] + "».");
        match.set(field, value.trim());
        continue;
      }
      const id = key.trim();
      if (!id || id === "__proto__") throw Error(prefix + "Укажите допустимое имя атрибута.");
      if (metadata.has(id)) throw Error(prefix + "Повтор атрибута «" + id + "».");
      if (type === "number" && (!value.trim() || !Number.isFinite(Number(value))))
        throw Error(prefix + "Введите число для «" + id + "».");
      metadata.set(id, type === "string" ? value : type === "boolean" ? value === "true" : Number(value));
    }
    return {
      name,
      label: row.label.trim() || undefined,
      icon: row.icon.trim() || undefined,
      collapsed: row.collapsed,
      match: row.conditions.length
        ? { ...Object.fromEntries(match), metadata: metadata.size ? Object.fromEntries(metadata) : undefined }
        : undefined,
    };
  });
  const result = JSON.stringify(rules);
  if (result.length > 65536) throw Error("Сократите правила до 65 536 символов.");
  try {
    parseRules(result);
  } catch {
    throw Error("Проверьте длину полей и уберите управляющие символы.");
  }
  return result;
}
