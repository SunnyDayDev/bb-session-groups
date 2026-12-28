import plugin from "./server.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { sessionPlan } from "./inactivity.ts";

const old = {
  id: "root",
  projectId: "p",
  originPluginId: null,
  visibility: "visible",
  archivedAt: null,
  pinnedAt: null,
  createdAt: 1,
  updatedAt: 2,
  latestAttentionAt: 0,
  runtime: { displayStatus: "idle" },
  queuedWork: "none",
  activity: {},
  parentThreadId: null,
  sourceThreadId: null,
  lifecycleOwnerThreadId: null,
};

const tagged = { ...old, id: "b", originPluginId: "example" };
const target = { projectId: "p", timeZone: "UTC" };
function harness(rows, metadata = {}, groups = [], inactive = true) {
  let rpc, settings;
  const calls = [],
    batches = [];
  const threads = {
    list: async ({ archived, offset, limit }) =>
      rows.filter((t) => (t.archivedAt !== null) === archived).slice(offset, offset + limit),
    count: async () => ({ total: rows.length }),
    experimental_listPluginMetadata: async ({ pluginId, threadIds }) => {
      batches.push([pluginId, threadIds]);
      return {
        threads: threadIds
          .filter((id) => metadata[id])
          .map((threadId) => ({ threadId, metadata: metadata[threadId] })),
      };
    },
    archive: async ({ threadId }) => {
      calls.push(threadId);
      return { archivedThreadIds: [threadId] };
    },
  };
  plugin({
    sdk: { threads },
    log: { warn() {} },
    settings: {
      define: (defs) => {
        settings = defs;
        return { get: async () => ({ groups: JSON.stringify(groups), inactive }) };
      },
    },
    rpc: { register: (_, handlers) => (rpc = handlers) },
  });
  return { rpc, calls, batches, threads, settings };
}

test("Закрепление A оставляет в неактивных, предпросмотре и прямом архиве только B", async () => {
  const { rpc, calls } = harness([
    { ...old, id: "a", title: "A", pinnedAt: 1 },
    { ...old, id: "b", title: "B" },
  ]);
  const both = { ...target, threadIds: ["a", "b"] };
  const { groups } = await rpc.list_groups(target);
  const project = await rpc.preview_archive(target);
  const selection = await rpc.preview_archive(both);
  const result = await rpc.archive_inactive(both);
  const preview = { threads: [{ id: "b", title: "B" }] };
  assert.deepEqual(
    { groups, project, selection, result, calls },
    {
      groups: [{ key: "inactive", label: "Неактивные", collapsed: true, ids: ["b"] }],
      project: preview,
      selection: preview,
      result: { archived: 1, skipped: 1, failed: 0 },
      calls: ["b"],
    },
  );
});

test("После открепления состав и предпросмотр зависят от новой даты обновления", async () => {
  const row = { ...old, pinnedAt: 1 };
  const { rpc } = harness([row]);
  const check = async (ids) => {
    const { groups } = await rpc.list_groups(target);
    assert.deepEqual(
      groups.flatMap((group) => group.ids),
      ids,
    );
    const { threads } = await rpc.preview_archive(target);
    assert.deepEqual(
      threads.map((thread) => thread.id),
      ids,
    );
  };
  await check([]);
  row.pinnedAt = null;
  row.updatedAt = Date.now();
  await check([]);
  row.updatedAt = old.updatedAt;
  await check([old.id]);
});

test("Закрепление после просмотра и во время архива пропускает только защищённые ID", async () => {
  const rows = ["a", "b", "c", "d"].map((id) => ({ ...old, id }));
  const { rpc, calls, threads } = harness(rows);
  const threadIds = (await rpc.preview_archive(target)).threads.map((row) => row.id);
  assert.deepEqual(threadIds, ["a", "b", "c", "d"]);
  rows[0].pinnedAt = 0;
  const archive = threads.archive;
  threads.archive = async (input) => {
    if (input.threadId === "b") rows[2].pinnedAt = 2;
    return archive(input);
  };
  assert.deepEqual(await rpc.archive_inactive({ ...target, threadIds }), {
    archived: 2,
    skipped: 2,
    failed: 0,
  });
  assert.deepEqual(calls, ["b", "d"]);
});

test("Неизвестное закрепление исключает сессию, живой потомок вне области защищает предка", async () => {
  for (const pinnedAt of [0, undefined, "invalid"]) {
    const { rpc, calls } = harness([
      old,
      { ...old, id: "child", pinnedAt },
      { ...old, id: "middle", archivedAt: 4, parentThreadId: old.id },
      { ...old, id: "outside", pinnedAt, projectId: "q", parentThreadId: "middle" },
    ]);
    assert.deepEqual(
      (await rpc.list_groups(target)).groups.map((group) => group.ids),
      [[old.id]],
    );
    const input = { ...target, threadIds: [old.id, "child"] };
    assert.deepEqual((await rpc.preview_archive(input)).threads, []);
    assert.deepEqual(await rpc.archive_inactive(input), { archived: 0, skipped: 2, failed: 0 });
    assert.deepEqual(calls, []);
  }
});

test("Ошибка повторного чтения списка не разрешает архив по прежнему составу", async () => {
  const { rpc, calls, threads } = harness([old]);
  const input = { ...target, threadIds: [old.id] };
  assert.equal((await rpc.preview_archive(input)).threads.length, 1);
  const list = threads.list;
  let checked = false;
  threads.list = async (query) => {
    if (checked) throw Error("offline");
    if (query.archived) checked = true;
    return list(query);
  };
  assert.deepEqual(await rpc.archive_inactive(input), { archived: 0, skipped: 0, failed: 1 });
  await assert.rejects(rpc.preview_archive(input), /offline/);
  await assert.rejects(rpc.list_groups(target), /offline/);
  assert.deepEqual(calls, []);
});

test("У закреплённых сессий сохраняется приоритет метки и первого правила", async () => {
  const { rpc } = harness(
    [
      { ...old, pinnedAt: 1 },
      { ...tagged, pinnedAt: 2 },
    ],
    { b: { sessionGroup: "tag" } },
    ["first", "second"].map((name) => ({ name, match: { projectId: "p" } })),
  );
  assert.deepEqual(
    (await rpc.list_groups(target)).groups.map((group) => [group.key, group.ids]),
    [
      ["named:first", [old.id]],
      ["named:tag", ["b"]],
    ],
  );
  assert.deepEqual((await rpc.preview_archive(target)).threads, []);
});

test("Метка объединяет создателей, не раскрывает метаданные и имеет приоритет над правилами", async () => {
  const rows = [
    old,
    tagged,
    { ...tagged, id: "c", originPluginId: "second" },
    { ...old, id: "d", title: "MY issue", providerId: "agent" },
  ];
  const { rpc, batches } = harness(
    rows,
    { b: { sessionGroup: " Review ", private: "secret" }, c: { sessionGroup: "Review" } },
    [
      { name: "Issues", match: { titleContains: "issue", providerId: "agent" } },
      { name: "All", match: { projectId: "p" } },
      { name: "Review", label: "Проверка", collapsed: false, icon: "🔍" },
    ],
  );
  const view = await rpc.list_groups(target);
  assert.deepEqual(
    view.groups.map((g) => [g.label, g.ids]),
    [
      ["Issues", ["d"]],
      ["All", ["root"]],
      ["Проверка", ["b", "c"]],
    ],
  );
  assert.equal(view.groups[2].collapsed, false);
  assert.equal(view.groups[2].icon, "🔍");
  assert.ok(!JSON.stringify(view).includes("secret"));
  assert.deepEqual(batches, [
    ["example", ["b"]],
    ["second", ["c"]],
  ]);
  assert.deepEqual((await rpc.preview_archive(target)).threads, []);
});
test("Метаданные правила, запасная группа и выключение неактивных", async () => {
  const rules = [{ name: "Review", match: { metadata: { role: "reviewer" } } }];
  const { rpc } = harness([old, tagged], { b: { role: "reviewer" } }, rules);
  assert.deepEqual(
    (await rpc.list_groups(target)).groups.map((g) => g.label),
    ["Review", "Неактивные"],
  );
  const disabled = harness([old, tagged], { b: { role: "reviewer" } }, rules, false);
  assert.deepEqual(
    (await disabled.rpc.list_groups(target)).groups.map((g) => g.label),
    ["Review"],
  );
  assert.deepEqual((await disabled.rpc.preview_archive(target)).threads, []);
  await disabled.rpc.archive_inactive({ ...target, threadIds: ["root"] });
  assert.deepEqual(disabled.calls, []);
});
test("Некорректные правила отклоняются при сохранении", () => {
  const schema = harness([]).settings.groups.experimental_schema;
  for (const value of [
    "!",
    '[{"name":"a","match":{}}]',
    '[{"name":"a"},{"name":" a"}]',
    '[{"name":"a","match":{"unknown":true}}]',
  ])
    assert.equal(schema.safeParse(value).success, false);
});
test("Более 200 тредов и ошибка чтения меток", async () => {
  const rows = Array.from({ length: 203 }, (_, id) => ({ ...tagged, id: String(id) }));
  const { rpc, batches, threads, calls } = harness(rows, { 202: { sessionGroup: "Last" } });
  assert.deepEqual((await rpc.list_groups(target)).groups[0].ids, ["202"]);
  assert.deepEqual(
    batches.map((b) => b[1].length),
    [200, 3],
  );
  threads.experimental_listPluginMetadata = async () => {
    throw Error("offline");
  };
  await assert.rejects(rpc.archive_inactive({ ...target, threadIds: ["0"] }), /offline/);
  assert.deepEqual(calls, []);
});
test("Смена метки и связи между просмотром и архивом", async () => {
  const rows = [old, tagged, { ...old, id: "safe" }],
    metadata = {};
  const { rpc, calls } = harness(rows, metadata);
  const { threads } = await rpc.preview_archive(target);
  assert.equal(threads.length, 3);
  metadata.b = { sessionGroup: "Review" };
  rows.push({ ...old, id: "hidden", visibility: "hidden", parentThreadId: old.id });
  assert.deepEqual(await rpc.archive_inactive({ ...target, threadIds: threads.map((t) => t.id) }), {
    archived: 1,
    skipped: 2,
    failed: 0,
  });
  assert.deepEqual(calls, ["safe"]);
});
for (const relation of ["parentThreadId", "sourceThreadId", "lifecycleOwnerThreadId"]) {
  test("Каскад через " + relation, async () => {
    const { rpc } = harness([
      old,
      { ...old, id: "middle", archivedAt: 4, parentThreadId: old.id },
      { ...tagged, [relation]: "middle", visibility: "hidden" },
    ]);
    assert.deepEqual((await rpc.preview_archive(target)).threads, []);
  });
}
test("Порядок, дубликаты и изоляция проектов", async () => {
  const { groupThreads } = await import("./groups.ts");
  const group = { key: "named:r", ids: ["b", "a", "c", "h", "x"] };
  const data = [
    tagged,
    tagged,
    { ...old, id: "a" },
    { ...old, id: "c", projectId: "q" },
    { ...old, id: "h", isHidden: true },
    { ...old, id: "x", isArchived: true },
  ];
  for (const rows of [data, data.toReversed()]) {
    const projects = groupThreads(rows, [group]);
    assert.deepEqual(
      projects.get("p")[0].threads.map((t) => t.id),
      ["a", "b"],
    );
    assert.deepEqual(
      projects.get("q")[0].threads.map((t) => t.id),
      ["c"],
    );
  }
});
test("Устаревший снимок не переносит закреплённые и непроверенные строки в неактивные", async () => {
  const { groupThreads } = await import("./groups.ts");
  const rows = [
    { ...old, id: "flag", isPinned: true },
    { ...old, id: "time", isPinned: false, pinnedAt: 0 },
    { ...old, id: "unknown", isPinned: undefined },
    { ...old, id: "missing", isPinned: false, pinnedAt: undefined },
    { ...old, id: "named", isPinned: true, pinnedAt: 1 },
    { ...old, isPinned: false },
  ];
  const groups = [
    { key: "named:inactive", ids: ["named"] },
    { key: "inactive", ids: rows.map((row) => row.id) },
  ];
  assert.deepEqual(
    groupThreads(rows, groups)
      .get("p")
      .map((g) => g.threads.map((t) => t.id)),
    [["named"], [old.id]],
  );
});
test("Маски только после вставки, смешанный контейнер и замена DOM", async () => {
  const { parseHTML } = await import("linkedom");
  const { syncMasks } = await import("./masks.ts");
  const { document } = parseHTML(
    '<html><body><section><div data-sidebar-windowed-item><div data-sidebar-rename-row><a data-sidebar-thread-id="b"></a></div><div data-sidebar-rename-row><a data-sidebar-thread-id="manual"></a></div></div></section></body></html>',
  );
  const body = document.querySelector("section");
  const group = { body, scope: { root: null }, groups: [{ key: "named:r", threads: [tagged] }] };
  const masks = new Set();
  const sync = () => syncMasks(document, [group], masks);
  sync();
  assert.equal(masks.size, 0);
  const marker = document.createElement("div");
  marker.dataset.sessionGroup = "named:r";
  body.append(marker);
  sync();
  sync();
  assert.equal(masks.size, 1);
  assert.ok(masks.has(body.querySelector("[data-sidebar-rename-row]")));
  const row = [...masks][0];
  row.replaceWith(row.cloneNode(true));
  sync();
  assert.equal(row.classList.length, 0);
  assert.equal(masks.size, 1);
  marker.remove();
  sync();
  assert.equal(masks.size, 0);
  assert.equal(body.querySelector("[data-sidebar-rename-row]").classList.length, 0);
});
test("Смена местного дня и незавершённый запрос", async () => {
  const { inactivityWindow } = await import("./inactivity.ts");
  const t = { ...old, updatedAt: Date.parse("2026-12-13T20:59Z") };
  const midnight = Date.parse("2026-12-14T21:00Z");
  assert.equal(inactivityWindow("Europe/Moscow", midnight - 1)(t), false);
  assert.equal(inactivityWindow("Europe/Moscow", midnight)(t), true);
  assert.equal(inactivityWindow("Europe/Moscow", midnight)({ ...t, hasPendingInteraction: true }), false);
});

test("Не предлагать каскад без гарантии состава, даже если все дети неактивны", async () => {
  const child = { ...old, id: "child", parentThreadId: old.id };
  const { visible, plan } = sessionPlan([old, child], "UTC");
  assert.deepEqual(visible, [old, child]);
  assert.deepEqual(plan, [child]);
});

test("Идентификатор пакета соответствует session-groups", async () => {
  const { default: manifest } = await import("./package.json", { with: { type: "json" } });
  assert.equal(manifest.name, "bb-plugin-session-groups");
});

test("Отключение между просмотром и подтверждением сохраняет сессии", async () => {
  const { threads, settings, calls } = harness([old]);
  assert.equal(settings.inactive.default, true);
  let rpc,
    enabled = true;
  plugin({
    sdk: { threads },
    settings: { define: () => ({ get: async () => ({ groups: "[]", inactive: enabled }) }) },
    rpc: { register: (_, handlers) => (rpc = handlers) },
  });
  assert.equal((await rpc.preview_archive(target)).threads.length, 1);
  enabled = false;
  const result = await rpc.archive_inactive({ ...target, threadIds: ["root"] });
  assert.equal(result.skipped, 1);
  assert.equal(calls.length, 0);
  enabled = true;
  assert.equal((await rpc.list_groups(target)).groups[0].key, "inactive");
});

test("Неполный список связей запрещает архив", async () => {
  const { threads, rpc, calls } = harness([old]);
  threads.count = async () => ({ total: 2 });
  await assert.rejects(rpc.preview_archive(target), /связи/);
  await assert.rejects(rpc.archive_inactive({ ...target, threadIds: ["root"] }), /связи/);
  assert.deepEqual(calls, []);
});

test("Метка с именем inactive не даёт разрешения на архив", async () => {
  const { rpc } = harness([tagged], { b: { sessionGroup: "inactive" } });
  assert.equal((await rpc.list_groups(target)).groups[0].key, "named:inactive");
  assert.deepEqual((await rpc.preview_archive(target)).threads, []);
});

test("Новая метка в ходе операции защищает следующий тред", async () => {
  const metadata = {};
  const { rpc, threads } = harness([old, tagged], metadata);
  threads.archive = async ({ threadId }) => {
    assert.equal(threadId, old.id);
    metadata.b = { sessionGroup: "Проверка" };
    return { archivedThreadIds: [old.id] };
  };
  assert.deepEqual(await rpc.archive_inactive({ ...target, threadIds: [old.id, tagged.id] }), {
    archived: 1,
    skipped: 1,
    failed: 0,
  });
});

test("Сохранение меняет только groups и отклоняет конфликт, неверное правило и вторую запись", async () => {
  const values = { groups: "[]", inactive: false };
  const writes = [];
  let rpc;
  plugin({
    sdk: { threads: {} },
    settings: {
      define: () => ({
        get: async () => ({ ...values }),
        experimental_set: async (patch) => {
          writes.push(patch);
          return Object.assign(values, patch);
        },
      }),
    },
    rpc: { register: (_, handlers) => (rpc = handlers) },
  });
  const groups = '[{"name":"tag"}]';
  const save = (next) => rpc.save_groups({ expected: "[]", groups: next });
  await assert.rejects(save('[{"name":""}]'));
  const [a, b] = await Promise.all([save(groups), save("[]")]);
  assert.deepEqual(a, { conflict: false, groups });
  assert.deepEqual(b, { conflict: true, groups });
  assert.deepEqual(await save("[]"), b);
  assert.deepEqual(writes, [{ groups }]);
  assert.equal(values.inactive, false);
});

test("Область принадлежит окну и корню, пропавший источник не означает Home", async () => {
  const { parseHTML } = await import("linkedom");
  const { listRoot, readScope } = await import("./scope.ts");
  const first = parseHTML("<aside><section></section></aside>").document;
  const second = parseHTML("<aside></aside>").document;
  const a = first.querySelector("aside");
  const b = second.querySelector("aside");
  const key = Symbol.for("bb.sidebar.threadScope.v1");
  const registry = new WeakMap();
  first.defaultView[key] = registry;
  assert.equal(listRoot(a), null);
  a.setAttribute("data-sidebar-thread-scope", "1:2");
  b.setAttribute("data-sidebar-thread-scope", "1:2");
  const snapshot = { revision: 2, state: "ready", threadIds: ["b"] };
  registry.set(a, snapshot);
  registry.set(b, snapshot);
  // linkedom shares the global object across windows. Use distinct owner views.
  const other = { ownerDocument: { defaultView: { [key]: new WeakMap() } }, getAttribute: () => "1:2" };
  registry.set(other, snapshot);
  assert.equal(readScope(other), null);
  assert.equal(listRoot(a.firstElementChild), a);
  const scope = readScope(a);
  assert.deepEqual([...scope.ids], ["b"]);
  assert.equal(readScope(a), scope);
  registry.delete(a);
  assert.equal(readScope(a), null);
  a.removeAttribute("data-sidebar-thread-scope");
  assert.equal(listRoot(a.firstElementChild), a);
  assert.equal(readScope(a), null);
  for (const [marker, data] of [
    ["1:1", { ...snapshot, revision: 1 }],
    ["2:3", { ...snapshot, revision: 3 }],
    ["1:4", { ...snapshot, revision: 5 }],
    ["1:6", { ...snapshot, revision: 6, threadIds: ["b", null] }],
    ["1:7", { revision: 7, state: "home", threadIds: [] }],
    [
      "1:8",
      {
        get revision() {
          throw Error();
        },
      },
    ],
  ]) {
    a.setAttribute("data-sidebar-thread-scope", marker);
    registry.set(a, data);
    assert.equal(readScope(a), null);
  }
  assert.ok(readScope(b).ids.has("b"));
});

test("Область ограничивает все группы до подсчёта и сохраняет проекты и приоритет", async () => {
  const { groupThreads } = await import("./groups.ts");
  const rows = [
    tagged,
    { ...old, isPinned: false },
    { ...old, id: "r", projectId: "q", title: "Match" },
    { ...old, id: "excluded" },
  ];
  const rules = [
    { name: "first", match: { projectId: "q" } },
    { name: "second", match: { titleContains: "Match" } },
  ];
  for (const inactive of [true, false]) {
    const { rpc } = harness(rows, { b: { sessionGroup: "tag" } }, rules, inactive);
    const { groups } = await rpc.list_groups(target);
    const projects = groupThreads(rows, groups, new Set(["r", "b", "root", "unknown", "b"]));
    assert.deepEqual(
      projects.get("q").map((g) => g.key),
      ["named:first"],
    );
    assert.deepEqual(
      projects.get("p").map((g) => g.threads.map((t) => t.id)),
      inactive ? [["b"], ["root"]] : [["b"]],
    );
    assert.equal(groupThreads(rows, groups, new Set()).size, 0);
    assert.equal(
      groupThreads(
        rows.map((t) => ({ ...t, isHidden: t.id === "b", isArchived: t.id === "r" })),
        groups,
        new Set(["r", "b"]),
      ).size,
      0,
    );
  }
});

test("Предпросмотр ограничен ID после проверки проекта и всех связей", async () => {
  const { rpcContract } = await import("./server.ts");
  const rows = [
    { ...old, title: "Исключённая", parentThreadId: "a" },
    { ...old, id: "a", projectId: "A" },
    { ...old, id: "travel", title: "Поездка" },
    { ...old, id: "other", projectId: "A" },
  ];
  const { rpc, calls } = harness(rows);
  const threadIds = ["travel", "travel", "other", "unknown"];
  assert.deepEqual((await rpc.preview_archive({ ...target, threadIds })).threads, [
    { id: "travel", title: "Поездка" },
  ]);
  assert.deepEqual((await rpc.preview_archive({ ...target, threadIds: [] })).threads, []);
  assert.equal((await rpc.preview_archive(target)).threads.length, 2);
  assert.throws(() => rpcContract.preview_archive.input.parse({ ...target, threadIds: [""] }));
  assert.throws(() => rpcContract.preview_archive.input.parse({ ...target, threadIds: "travel" }));
  const parent = { ...target, projectId: "A", threadIds: ["a"] };
  assert.deepEqual((await rpc.preview_archive(parent)).threads, []);
  await rpc.archive_inactive(parent);
  await rpc.archive_inactive({ ...target, threadIds });
  assert.deepEqual(calls, ["travel"]);
});

test("Новая активность и скрытый потомок за пределами списка защищают следующие ID", async () => {
  const rows = [old, { ...old, id: "active" }, { ...old, id: "parent" }];
  const { rpc, threads } = harness(rows);
  const threadIds = rows.map((t) => t.id);
  const calls = [];
  threads.archive = async ({ threadId }) => {
    calls.push(threadId);
    rows[1].hasPendingInteraction = true;
    rows.push(
      { ...old, id: "middle", parentThreadId: "parent", archivedAt: 4 },
      { ...old, id: "child", projectId: "other", visibility: "hidden", parentThreadId: "middle" },
    );
    return { archivedThreadIds: [threadId] };
  };
  assert.deepEqual(await rpc.archive_inactive({ ...target, threadIds }), {
    archived: 1,
    skipped: 2,
    failed: 0,
  });
  assert.deepEqual(calls, ["root"]);
});
