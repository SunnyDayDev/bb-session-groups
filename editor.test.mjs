import test from "node:test";
import assert from "node:assert/strict";
import { readDraft, writeDraft } from "./editor.ts";
import { parseRules } from "./rules.ts";

test("Форма сохраняет все поля, включая точные типы и пустую строку в метаданных", () => {
  const match = {
    projectId: "p",
    sectionId: "s",
    originPluginId: "sample",
    providerId: "agent",
    titleContains: "ревью",
    metadata: { role: " reviewer ", active: false, attempt: 2, text: "2", empty: "", lines: "one\ntwo" },
  };
  const raw = JSON.stringify([
    { name: "review", label: "Ревью", icon: "🔍", collapsed: false, match },
    { name: "tag" },
  ]);
  const rows = readDraft(raw);
  assert.deepEqual(parseRules(writeDraft(rows)), parseRules(raw));
  rows[0].conditions = [];
  assert.equal(parseRules(writeDraft(rows))[0].match, undefined);
  assert.throws(() => readDraft("не JSON"));
});
test("Редактор не перезаписывает повторные условия и не превращает пропуск в ноль", () => {
  const rows = readDraft('[{"name":"tag","match":{"metadata":{"x":2},"projectId":"p"}}]');
  const [project, meta] = rows[0].conditions;
  assert.throws(() => writeDraft([...rows, ...rows]), /имя|метк/i);
  for (const condition of [project, meta]) {
    const changed = (conditions) => writeDraft([{ ...rows[0], conditions }]);
    assert.throws(() => changed([condition, condition]), /повтор/i);
    assert.throws(() => changed([{ ...condition, value: " " }]));
  }
  assert.throws(() => writeDraft([{ ...rows[0], conditions: [{ ...meta, key: "" }] }]));
  assert.throws(() => writeDraft([{ ...rows[0], conditions: [{ ...meta, value: "Infinity" }] }]));
});
