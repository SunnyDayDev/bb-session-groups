import {
  experimental_Icon as Icon,
  experimental_useProviders,
  experimental_useSidebarThreads,
  useRpc,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useMemo, useState } from "react";
import { condition, fields, readDraft, writeDraft, type Condition, type Draft, type Field } from "./editor";
import type { rpcContract } from "./server";

type Choices = Partial<Record<Field, Map<string, string>>>;
function useChoices(): Choices {
  const { projects, sections, threads } = experimental_useSidebarThreads();
  const { providers } = experimental_useProviders();
  return useMemo(
    () => ({
      projectId: new Map(projects.map((p) => [p.id, p.name])),
      sectionId: new Map(sections.map((s) => [s.id, s.name])),
      providerId: new Map(providers.map((p) => [p.id, p.displayName])),
      originPluginId: new Map(
        threads.flatMap((t) => (t.originPluginId ? [[t.originPluginId, t.originPluginId] as const] : [])),
      ),
    }),
    [projects, sections, providers, threads],
  );
}

function describe({ field, value, key, type }: Condition, choices: Choices) {
  if (field === "metadata") {
    const display =
      type === "string" ? "«" + value + "»" : type === "boolean" ? (value === "true" ? "да" : "нет") : value;
    return (key || "Атрибут") + " = " + display;
  }
  if (field === "titleContains") return "В заголовке «" + value + "»";
  return fields[field] + " · " + (choices[field]?.get(value) || value || "…");
}

function ConditionRow({
  item,
  used,
  choices,
  onChange,
  onRemove,
}: {
  item: Condition;
  used: Field[];
  choices: Choices;
  onChange(next: Condition): void;
  onRemove(): void;
}) {
  const list = useId();
  const { field, key, type, value } = item;
  const options = choices[field];
  const setValue = (value: string) => onChange({ ...item, value });
  return (
    <div className="sg-condition">
      <select
        aria-label="Условие"
        value={field}
        onChange={(e) => onChange(condition(e.target.value as Field))}
      >
        {Object.entries(fields).map(([id, label]) => (
          <option
            key={id}
            value={id}
            disabled={id !== field && id !== "metadata" && used.includes(id as Field)}
          >
            {label}
          </option>
        ))}
      </select>
      {field === "metadata" ? (
        <>
          <input
            aria-label="Имя атрибута"
            placeholder="Атрибут"
            maxLength={120}
            value={key}
            onChange={(e) => onChange({ ...item, key: e.target.value })}
          />
          <select
            aria-label="Тип значения"
            value={type}
            onChange={(e) => {
              const type = e.target.value as Condition["type"];
              onChange({ ...item, type, value: type === "boolean" ? "true" : value });
            }}
          >
            <option value="string">Текст</option>
            <option value="number">Число</option>
            <option value="boolean">Да / нет</option>
          </select>
          {type === "boolean" ? (
            <select aria-label="Значение" value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="true">Да</option>
              <option value="false">Нет</option>
            </select>
          ) : type === "number" ? (
            <input
              aria-label="Число"
              inputMode="decimal"
              placeholder="Число"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          ) : (
            <textarea
              rows={1}
              aria-label="Текст"
              placeholder="Значение"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </>
      ) : (
        <>
          <input
            aria-label={fields[field]}
            list={options ? list : undefined}
            placeholder={options ? "Выберите или введите ID" : "Часть заголовка"}
            maxLength={120}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          {options && (
            <datalist id={list}>
              {Array.from(options, ([id, label]) => (
                <option key={id} value={id} label={label} />
              ))}
            </datalist>
          )}
        </>
      )}
      <button type="button" aria-label="Убрать условие" title="Убрать условие" onClick={onRemove}>
        <Icon name="X" aria-hidden />
      </button>
    </div>
  );
}

function GroupForm({
  row,
  choices,
  update,
  remove,
}: {
  row: Draft;
  choices: Choices;
  update(patch: Partial<Draft>): void;
  remove(): void;
}) {
  const { conditions } = row;
  const used = conditions.map((c) => c.field);
  const next = Object.keys(fields).find((f) => !used.includes(f as Field)) as Field | undefined;
  return (
    <div className="sg-form">
      <div className="sg-fields">
        <label>
          Имя группы <small>(метка sessionGroup)</small>
          <input
            autoFocus={!row.name}
            value={row.name}
            maxLength={120}
            placeholder="Например, review"
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>
        <label>
          Подпись в боковой панели
          <input
            value={row.label}
            maxLength={120}
            placeholder={row.name || "Как имя группы"}
            onChange={(e) => update({ label: e.target.value })}
          />
        </label>
      </div>
      <div className="sg-line">
        <label>
          Значок{" "}
          <input
            aria-label="Значок"
            className="sg-icon"
            value={row.icon}
            maxLength={16}
            placeholder="Свой"
            onChange={(e) => update({ icon: e.target.value })}
          />
        </label>
        {["", "🔍", "💬", "🛠️", "📝", "🚀", "🧪"].map((icon) => (
          <button
            key={icon}
            type="button"
            aria-pressed={row.icon === icon}
            title={icon || "Стандартный значок"}
            aria-label={icon || "Стандартный значок"}
            onClick={() => update({ icon })}
          >
            {icon || <Icon name="Layers" aria-hidden />}
          </button>
        ))}
      </div>
      <label className="sg-line">
        <input
          type="checkbox"
          checked={row.collapsed}
          onChange={(e) => update({ collapsed: e.target.checked })}
        />
        Сворачивать по умолчанию
      </label>
      <div className="sg-conditions">
        <strong>Для сессий без метки</strong>
        <p>
          {conditions.length
            ? "Должны выполняться все условия."
            : "Пока сюда попадают только сессии с меткой группы."}
        </p>
        {conditions.map((item, i) => (
          <ConditionRow
            key={i}
            item={item}
            used={used}
            choices={choices}
            onChange={(item) =>
              update({ conditions: conditions.map((c, index) => (index === i ? item : c)) })
            }
            onRemove={() => update({ conditions: conditions.filter((_, index) => index !== i) })}
          />
        ))}
        <div className="sg-actions">
          <button
            type="button"
            onClick={() => update({ conditions: [...conditions, condition(next ?? "metadata")] })}
          >
            <Icon name="Plus" aria-hidden />
            Добавить условие
          </button>
          <button type="button" className="sg-remove" onClick={remove}>
            <Icon name="Trash2" aria-hidden />
            Удалить группу
          </button>
        </div>
      </div>
    </div>
  );
}

function loadRows(text: unknown) {
  if (typeof text !== "string") return;
  try {
    return readDraft(text);
  } catch {
    return;
  }
}

export function GroupSettings() {
  const { values, isLoading } = useSettings();
  const rpc = useRpc<typeof rpcContract>();
  const choices = useChoices();
  const [source, setSource] = useState(values?.groups);
  const [draft, setDraft] = useState<{ expected: string; rows: Draft[] }>();
  const [open, setOpen] = useState<number>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  useEffect(() => setSource(values?.groups), [values?.groups]);
  const saved = useMemo(() => loadRows(source), [source]);
  useEffect(() => {
    let active = true;
    if (saved)
      void rpc
        .call("list_groups", { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" })
        .then(
          ({ groups }) => {
            if (active)
              setTags(
                groups
                  .filter((g) => g.key.startsWith("named:"))
                  .map((g) => g.key.slice(6))
                  .filter((name) => !saved.some((row) => row.name === name)),
              );
          },
          () => {
            if (active) setTags([]);
          },
        );
    return () => {
      active = false;
    };
  }, [rpc, saved]);
  const rows = draft?.rows ?? saved;
  const expected = draft?.expected ?? source;
  if (!rows || typeof expected !== "string")
    return isLoading ? (
      <p>Загружаю группы…</p>
    ) : (
      <p role="alert">Не удалось прочитать группы. Проверьте исходные правила.</p>
    );
  const conflict = draft && expected !== source;
  const change = (rows: Draft[], index?: number) => {
    setConfirmed(false);
    setError("");
    setDraft({ expected, rows });
    setOpen(index);
  };
  const add = (name = "") => {
    change([...rows, { name, label: "", icon: "", collapsed: true, conditions: [] }], rows.length);
  };
  const move = (from: number, to: number) => {
    const next = [...rows];
    next.splice(to, 0, ...next.splice(from, 1));
    change(next, open === from ? to : open === to ? from : open);
  };
  function reset() {
    setDraft(undefined);
    setOpen(undefined);
    setError("");
  }
  async function save() {
    if (!draft || busy || conflict) return;
    let groups;
    try {
      groups = writeDraft(draft.rows);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    setBusy(true);
    try {
      const result = await rpc.call("save_groups", { groups, expected: draft.expected });
      setSource(result.groups);
      if (!result.conflict) {
        reset();
        setConfirmed(true);
      }
    } catch {
      setError("Не удалось сохранить группы. Попробуйте ещё раз.");
    } finally {
      setBusy(false);
    }
  }
  const alert = conflict
    ? "Правила уже изменились. Скопируйте нужные правки и нажмите «Отмена», чтобы загрузить актуальные группы."
    : error;
  const availableTags = tags.filter((tag) => !rows.some((row) => row.name === tag));
  return (
    <fieldset className="bb-session-editor" disabled={busy}>
      <p>Сначала учитывается метка сессии. Без метки действует первое подходящее правило сверху вниз.</p>
      {!rows.length && (
        <p className="sg-empty">Своих правил пока нет. Сессии с одинаковыми метками уже собираются вместе.</p>
      )}
      {rows.map((row, i) => {
        const label = row.label || row.name || "Новая группа";
        const expanded = open === i;
        return (
          <div className="sg-item" key={i}>
            <div className="sg-head">
              <button
                type="button"
                className="sg-summary"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? undefined : i)}
              >
                <Icon name={expanded ? "ChevronDown" : "ChevronRight"} aria-hidden />
                <span className="sg-glyph">{row.icon || <Icon name="Layers" aria-hidden />}</span>
                <span className="sg-details">
                  <span className="sg-line">
                    <strong>{label}</strong>
                    {row.label && <code>{row.name}</code>}
                    {!row.collapsed && <small>Раскрыта</small>}
                  </span>
                  <span className="sg-line">
                    {row.conditions.length
                      ? row.conditions.map((c, index) => (
                          <span className="sg-chip" key={index}>
                            {describe(c, choices)}
                          </span>
                        ))
                      : "Только по метке"}
                  </span>
                </span>
              </button>
              <button
                type="button"
                title="Поднять"
                aria-label={"Поднять " + label}
                disabled={!i}
                onClick={() => move(i, i - 1)}
              >
                <Icon name="ArrowUp" aria-hidden />
              </button>
              <button
                type="button"
                title="Опустить"
                aria-label={"Опустить " + label}
                disabled={i === rows.length - 1}
                onClick={() => move(i, i + 1)}
              >
                <Icon name="ArrowDown" aria-hidden />
              </button>
            </div>
            {expanded && (
              <GroupForm
                row={row}
                choices={choices}
                update={(patch) =>
                  change(
                    rows.map((r, index) => (index === i ? { ...row, ...patch } : r)),
                    i,
                  )
                }
                remove={() => change(rows.filter((_, index) => index !== i))}
              />
            )}
          </div>
        );
      })}
      {availableTags.length > 0 && (
        <div className="sg-line">
          Настроить метку
          {availableTags.map((tag) => (
            <button key={tag} type="button" disabled={rows.length >= 100} onClick={() => add(tag)}>
              <Icon name="Plus" aria-hidden />
              {tag}
            </button>
          ))}
        </div>
      )}
      <div className="sg-footer">
        {alert && <p role="alert">{alert}</p>}
        <div className="sg-actions">
          <button type="button" disabled={rows.length >= 100} onClick={() => add()}>
            <Icon name="Plus" aria-hidden />
            Добавить группу
          </button>
          {confirmed && <p role="status">Изменения сохранены</p>}
          {draft && (
            <div className="sg-line">
              <button type="button" onClick={reset}>
                Отмена
              </button>
              <button type="button" className="sg-save" disabled={!!conflict} onClick={save}>
                {busy ? "Сохраняю…" : "Сохранить"}
              </button>
            </div>
          )}
        </div>
      </div>
    </fieldset>
  );
}
