import test from "node:test";
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as reactDom from "react-dom";
import * as zod from "zod";

test("Список сессий и редактор групп в интерфейсе bb", async (t) => {
  const { window } = parseHTML(`<html><body><main></main><section data-sidebar-project-id="p">
    <header data-sidebar-sticky-tier="label"></header><div class="mt-1">
    <div data-sidebar-rename-row><a data-sidebar-thread-id="b"></a></div>
    <div data-sidebar-rename-row><a data-sidebar-thread-id="i"></a></div></div></section></body></html>`);
  const { document } = window;
  Object.assign(globalThis, {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: setImmediate,
    cancelAnimationFrame: clearImmediate,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const createElement = document.createElement.bind(document);
  document.createElement = (tag, ...args) => {
    const node = createElement(tag, ...args);
    if (tag === "dialog") {
      node.showModal = () => (node.open = true);
      node.close = () => {
        node.open = false;
        node.dispatchEvent(new window.Event("close"));
      };
    }
    return node;
  };
  const preferences = { organizationMode: "project", threadLifecycles: ["active"] };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, result: { preferences } }) });
  let offline = false,
    inactive = true;
  let raw = '[{"name":"review","label":"Ревью","match":{"originPluginId":"sample"}},{"name":"notes"}]';
  const saves = [],
    archives = [];
  const rpc = {
    call: async (method, input) => {
      if (method === "archive_inactive") archives.push(input);
      if (method === "save_groups") {
        saves.push(input);
        if (offline) throw Error();
        if (input.expected !== raw) return { groups: raw, conflict: true };
        raw = input.groups;
        return { groups: raw, conflict: false };
      }
      if (method === "preview_archive") return { threads: [{ id: "i", title: "Old" }] };
      if (offline) throw Error("offline");
      return {
        groups: [
          { key: "named:review", label: "Review", collapsed: true, ids: ["b", "new"] },
          ...(inactive ? [{ key: "inactive", label: "Неактивные", collapsed: true, ids: ["i"] }] : []),
        ],
      };
    },
  };
  const b = {
    id: "b",
    originPluginId: "example",
    projectId: "p",
    updatedAt: 2,
    isPinned: false,
    pinnedAt: null,
  };
  let threads = [b, { ...b, id: "i", originPluginId: null }];
  let status = "ready";
  const empty = () => null;
  let opened;
  globalThis.__bbPluginRuntime = {
    react,
    reactDom,
    jsxRuntime,
    zod,
    sonner: {},
    pluginSdkApp: {
      definePluginApp: (f) => f,
      useRpc: () => rpc,
      useSettings: () => ({ values: { groups: raw, inactive } }),
      experimental_useSidebarThreads: () => ({ status, threads, projects: [], sections: [] }),
      experimental_useProviders: () => ({ providers: [] }),
      useBbContext: () => ({}),
      useSdk: empty,
      useBbNavigate: () => ({ toThread: (id) => (opened = id) }),
      useSidebarThreadRowStatus: empty,
      experimental_Icon: empty,
      experimental_ThreadActionsContextMenu: ({ children }) => children,
      experimental_ThreadStatusGlyph: empty,
      experimental_ThreadActionsMenu: empty,
      ThreadTitle: ({ threadId }) => threadId,
    },
  };
  let Component, Settings;
  const hooks = registerHooks({
    load(url, context, next) {
      return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: register } = process.env.TEST_BUNDLE
    ? await import("./dist/app.js")
    : await import("./app.tsx");
  register({
    slots: {
      settingsSection: ({ component }) => (Settings = component),
      experimental_appOverlay: ({ component }) => (Component = component),
    },
  });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.querySelector("main"));
  t.after(() => react.act(() => root.unmount()));
  const render = () => react.act(async () => root.render(react.createElement(Component)));
  const buttons = () => [...document.querySelectorAll("button[aria-expanded]")];
  const masked = () => document.querySelectorAll(".bb-session-groups-source-hidden").length;
  await render();
  await react.act(async () => {
    await new Promise(setImmediate);
  });
  assert.deepEqual(
    buttons().map((el) => el.textContent),
    ["Review (1)", "ZzНеактивные (1)"],
  );
  assert.equal(masked(), 2);
  assert.equal(document.querySelectorAll("[data-session-group] a").length, 0);
  await react.act(async () => buttons()[1].click());
  threads = [...threads, { ...b, id: "new" }, b];
  await render();
  assert.equal(buttons()[0].textContent, "Review (2)");
  assert.deepEqual(
    buttons().map((el) => el.getAttribute("aria-expanded")),
    ["false", "true"],
  );
  await react.act(async () => buttons()[0].click());
  assert.equal(document.querySelectorAll("[data-session-group] a").length, 3);
  await react.act(async () =>
    document.querySelector('[data-session-group] a[data-sidebar-thread-id="new"]').click(),
  );
  assert.equal(opened, "new");
  offline = true;
  const refresh = async () =>
    react.act(async () => {
      window.dispatchEvent(new window.Event("focus"));
      await new Promise(setImmediate);
    });
  await refresh();
  assert.equal(masked(), 0);
  assert.equal(buttons().length, 0);
  offline = false;
  await refresh();
  assert.equal(buttons().length, 2);
  const archive = document.querySelector(".bb-session-groups-archive");
  await react.act(async () => archive.click());
  assert.match(document.querySelector("dialog").textContent, /Old/);
  await react.act(async () => document.querySelector("dialog button").click());
  assert.equal(document.querySelector("dialog"), null);
  assert.deepEqual(archives, []);
  const body = document.querySelector(".mt-1");
  await react.act(async () => {
    body.dispatchEvent(new window.Event("scroll"));
    body.previousElementSibling.removeAttribute("data-sidebar-sticky-tier");
    body.append(document.createElement("span"));
    await new Promise(setImmediate);
  });
  assert.equal(masked(), 0);
  assert.equal(buttons().length, 0);
  await react.act(async () => {
    body.previousElementSibling.setAttribute("data-sidebar-sticky-tier", "label");
    body.lastElementChild.remove();
    await new Promise(setImmediate);
  });
  await react.act(async () => {
    await new Promise(setImmediate);
  });
  assert.equal(masked(), 2);
  assert.equal(buttons().length, 2);
  inactive = false;
  await refresh();
  await react.act(async () => {
    await new Promise(setImmediate);
  });
  assert.equal(masked(), 1);
  assert.equal(buttons().length, 1);
  assert.equal(buttons()[0].textContent, "Review (2)");
  assert.equal(document.querySelector(".bb-session-groups-archive"), null);
  preferences.organizationMode = "manual";
  await render();
  assert.equal(masked(), 0);
  assert.equal(buttons().length, 0);

  await react.act(async () => root.render(null));
  document.querySelector("section").remove();
  preferences.organizationMode = "project";
  threads = [
    { ...b, id: "a", projectId: "A", title: "Plan the launch" },
    { ...b, projectId: "B", parentThreadId: "a", title: "Draft illustrations" },
    { ...b, id: "c", projectId: "C", parentThreadId: "b", title: "Gather feedback" },
    { ...b, id: "travel", projectId: "B", title: "Travel plans" },
  ];
  const originalCall = rpc.call;
  const review = {
    key: "named:review",
    label: "Review",
    collapsed: false,
    ids: threads.filter((row) => row.title.includes("illustrations")).map((row) => row.id),
  };
  rpc.call = async () => ({ groups: [review] });
  const list = document.createElement("aside");
  document.body.append(list);
  const registry = new WeakMap();
  window[Symbol.for("bb.sidebar.threadScope.v1")] = registry;
  let revision = 0;
  function publish(element, threadIds, state = "ready") {
    registry.set(element, { revision: ++revision, state, ...(threadIds && { threadIds }) });
    element.setAttribute("data-sidebar-thread-scope", "1:" + revision);
  }
  const section = (project, ids) => `<section data-sidebar-project-id="${project}">
    <header data-sidebar-sticky-tier="label"></header><div class="mt-1">
    ${ids.map((id) => `<div data-sidebar-rename-row><a data-sidebar-thread-id="${id}"></a></div>`).join("")}</div></section>`;
  const tree = section("A", ["a", "b", "c"]);
  const separate = section("B", ["travel"]);
  const tick = async (change) => {
    await react.act(async () => {
      change?.();
      await new Promise(setImmediate);
    });
    await react.act(async () => {
      await new Promise(setImmediate);
    });
  };
  const views = [];
  for (const [html, ids] of [
    [tree, ["a", "b", "c"]],
    [separate, ["travel"]],
    [tree + separate, ["a", "b", "c", "travel"]],
  ]) {
    await tick(() => {
      publish(list, ids);
      list.innerHTML = html;
    });
    if (!views.length) await render();
    await tick();
    views.push(
      [...list.querySelectorAll('a[data-sidebar-thread-id="b"]')].filter(
        (a) => !a.closest(".bb-session-groups-source-hidden"),
      ).length,
    );
    if (ids.includes("travel")) assert.ok(list.querySelector('[data-sidebar-thread-id="travel"]'));
  }
  assert.deepEqual(views, [1, 0, 1]);
  assert.deepEqual(
    buttons().map((el) => el.textContent),
    ["Review (1)"],
  );
  assert.equal(masked(), 1);
  const second = document.createElement("aside");
  second.innerHTML = tree + separate;
  await tick(() => {
    publish(second, ["travel"]);
    document.body.append(second);
  });
  assert.equal(masked(), 1);
  assert.equal(second.querySelector("[data-session-group]"), null);
  const native = list.querySelector('[data-sidebar-thread-id="b"]');
  await tick(() => (native.dataset.sidebarThreadId = "other"));
  assert.equal(masked(), 0);
  await tick(() => (native.dataset.sidebarThreadId = "b"));
  assert.equal(masked(), 1);
  for (const change of [
    () => publish(list, ["travel"]),
    () => publish(list, []),
    () => publish(list, undefined, "loading"),
    () => publish(list, undefined, "error"),
    () => list.removeAttribute("data-sidebar-thread-scope"),
    () => {
      registry.delete(list);
      list.setAttribute("data-sidebar-thread-scope", "1:" + ++revision);
    },
  ]) {
    await tick(change);
    assert.equal(buttons().length, 0);
    assert.equal(masked(), 0);
    await tick(() => publish(list, ["a", "b", "c", "travel"]));
    assert.equal(buttons().length, 1);
    assert.equal(masked(), 1);
  }
  await tick(() => list.setAttribute("data-sidebar-thread-scope", "1:" + revision));
  assert.equal(masked(), 1);
  await tick(() => publish(second, undefined, "home"));
  assert.equal(buttons().length, 2);
  assert.equal(masked(), 2);
  await tick(() => second.remove());
  assert.equal(second.querySelector(".bb-session-groups-source-hidden"), null);
  assert.equal(masked(), 1);
  preferences.threadLifecycles = ["archived"];
  await render();
  assert.equal(buttons().length, 0);
  preferences.threadLifecycles = ["active"];
  await render();
  await tick();
  const deferred = Promise.withResolvers();
  const normalCall = rpc.call;
  rpc.call = () => deferred.promise;
  await tick(() => window.dispatchEvent(new window.Event("focus")));
  rpc.call = normalCall;
  await tick(() => publish(list, ["travel"]));
  assert.equal(buttons().length, 0);
  await tick(() => publish(list, ["a", "b", "c", "travel"]));
  await tick(() => deferred.resolve({ groups: [] }));
  assert.equal(buttons().length, 1);
  const replacement = document.createElement("aside");
  replacement.innerHTML = separate;
  await tick(() => {
    publish(replacement, ["travel"]);
    list.replaceWith(replacement);
  });
  assert.equal(buttons().length, 0);
  assert.equal(list.querySelector(".bb-session-groups-source-hidden"), null);
  await tick(() => replacement.replaceWith(list));
  assert.equal(masked(), 1);
  opened = undefined;
  await react.act(async () => list.querySelector("[data-session-group] a").click());
  assert.equal(opened, "b");
  inactive = true;
  const previews = [];
  let candidates = ["travel", "b"];
  let delayed;
  rpc.call = async (method, input) => {
    if (method === "list_groups")
      return {
        groups: inactive ? [{ key: "inactive", label: "Неактивные", collapsed: true, ids: candidates }] : [],
      };
    if (method === "preview_archive") {
      previews.push(input);
      return (
        delayed?.promise ?? {
          threads: [
            { id: "b", title: "Excluded" },
            { id: "travel", title: "Travel" },
          ],
        }
      );
    }
    if (method === "archive_inactive") {
      archives.push(input);
      return { archived: 1, skipped: 0, failed: 0 };
    }
  };
  const showArchive = () => tick(() => document.querySelector(".bb-session-groups-archive").click());
  const confirm = () => document.querySelectorAll("dialog button")[1].click();
  await tick(() => publish(list, ["travel"]));
  await showArchive();
  assert.deepEqual(previews.at(-1).threadIds, ["travel"]);
  assert.doesNotMatch(document.querySelector("dialog").textContent, /Excluded/);
  await tick(() => {
    publish(list, ["b"]);
    confirm();
  });
  assert.equal(document.querySelector("dialog"), null);
  await tick(() => publish(list, ["travel"]));
  delayed = Promise.withResolvers();
  await showArchive();
  await tick(() => publish(list, ["travel"]));
  await tick(() => delayed.resolve({ threads: [{ id: "b", title: "Excluded" }] }));
  delayed = undefined;
  assert.equal(document.querySelector("dialog"), null);
  await showArchive();
  await tick(() => {
    registry.delete(list);
    confirm();
  });
  await tick(() => publish(list, ["travel"]));
  await showArchive();
  inactive = false;
  await refresh();
  assert.equal(document.querySelector("dialog"), null);
  inactive = true;
  await tick(() => publish(list, ["travel", "b"]));
  await showArchive();
  candidates = ["travel"];
  await refresh();
  assert.equal(document.querySelector("dialog"), null);
  assert.deepEqual(archives, []);
  await showArchive();
  await tick(confirm);
  assert.deepEqual(
    archives.map((a) => [a.projectId, a.threadIds]),
    [["B", ["travel"]]],
  );
  await react.act(async () => root.render(null));
  assert.equal(masked(), 0);
  list.remove();

  await t.test("Закрепление последнего кандидата снимает маску и отменяет устаревший диалог", async () => {
    const sidebar = document.createElement("aside");
    sidebar.innerHTML =
      `<section data-sidebar-visibility-group="pinned">
      <header data-sidebar-sticky-tier="label"></header><div class="mt-1">
      <div data-sidebar-rename-row><a href="/projects/p/threads/a" data-sidebar-thread-id="a"></a></div>
      </div></section>` + section("p", ["b"]);
    document.body.append(sidebar);
    const pinned = sidebar.firstElementChild;
    const project = sidebar.lastElementChild;
    const row = project.querySelector("[data-sidebar-rename-row]");
    const a = { ...b, id: "a", isPinned: true, pinnedAt: 1 };
    threads = [a, b];
    candidates = ["b"];
    archives.length = 0;
    await render();
    await tick();
    const checkProject = () => {
      assert.equal(
        pinned.querySelectorAll(
          "[data-session-group], .bb-session-groups-archive, .bb-session-groups-source-hidden",
        ).length,
        0,
      );
      assert.equal(pinned.querySelector("a").getAttribute("href"), "/projects/p/threads/a");
      assert.equal(project.querySelector("button[aria-expanded]")?.textContent, "ZzНеактивные (1)");
      assert.equal(project.querySelectorAll(".bb-session-groups-archive").length, 1);
      assert.equal(masked(), 1);
    };
    checkProject();
    await tick(() => publish(sidebar, undefined, "home"));
    checkProject();
    await tick(() => publish(sidebar, ["a"]));
    assert.equal(buttons().length, 0);
    assert.equal(masked(), 0);
    await tick(() => publish(sidebar, ["a", "b"]));
    checkProject();
    await tick(() => buttons()[0].click());
    const groupIds = () =>
      [...sidebar.querySelectorAll("[data-session-group] a")].map((link) => link.dataset.sidebarThreadId);
    assert.deepEqual(groupIds(), ["b"]);

    for (const waitForPreview of [false, true]) {
      if (waitForPreview) delayed = Promise.withResolvers();
      await showArchive();
      assert.deepEqual(previews.at(-1).threadIds, ["b"]);
      const submit = document.querySelectorAll("dialog button")[1];
      assert.equal(submit.disabled, waitForPreview);
      const stale = Promise.withResolvers();
      const call = rpc.call;
      rpc.call = (method, input) => (method === "list_groups" ? stale.promise : call(method, input));
      await refresh();
      threads = [a, { ...b, isPinned: true, pinnedAt: 2 }];
      pinned.querySelector(".mt-1").append(row);
      await render();
      await tick(() => submit.click());
      assert.deepEqual(archives, []);
      assert.equal(document.querySelectorAll("dialog").length, 0);
      assert.equal(masked(), 0);
      assert.equal(buttons().length, 0);
      await tick(() => {
        delayed?.resolve({ threads: [{ id: "b", title: "B" }] });
        stale.resolve({
          groups: [{ key: "inactive", label: "Неактивные", collapsed: true, ids: ["a", "b"] }],
        });
      });
      delayed = undefined;
      rpc.call = call;
      await render();
      assert.equal(
        document.querySelectorAll("dialog, .bb-session-groups-archive, [data-session-group]").length,
        0,
      );
      assert.equal(masked(), 0);
      assert.deepEqual(archives, []);

      const afterUnpin = Promise.withResolvers();
      rpc.call = (method, input) => (method === "list_groups" ? afterUnpin.promise : call(method, input));
      threads = [a, b];
      project.querySelector(".mt-1").append(row);
      await render();
      assert.equal(buttons().length, 0);
      assert.equal(masked(), 0);
      rpc.call = call;
      await tick(() => afterUnpin.resolve(call("list_groups")));
      checkProject();
      assert.deepEqual(groupIds(), ["b"]);
    }

    await showArchive();
    status = "error";
    await render();
    assert.equal(document.querySelectorAll("dialog, [data-session-group]").length, 0);
    assert.equal(masked(), 0);
    status = "ready";
    await render();
    checkProject();

    // Simulate a project ID shared by Pinned and the ordinary section.
    await tick(() => (pinned.dataset.sidebarProjectId = "p"));
    checkProject();
    await tick(() => project.remove());
    assert.equal(masked(), 0);
    assert.equal(buttons().length, 0);
    await react.act(async () => root.render(null));
    sidebar.remove();
  });

  rpc.call = originalCall;
  assert.ok(Settings);
  const settings = () => react.act(async () => root.render(react.createElement(Settings)));
  await settings();
  const main = document.querySelector("main");
  const click = async (name) =>
    react.act(async () => {
      const button = [...main.querySelectorAll("button")].find(
        (el) => (el.getAttribute("aria-label") || el.textContent) === name,
      );
      assert.ok(button, name);
      assert.ok(!button.disabled);
      button.click();
    });
  assert.match(main.textContent, /Ревью.*sample.*notes/);
  await click("Поднять notes");
  assert.match(main.textContent, /notes.*Ревью/);
  assert.equal(saves.length, 0);
  await click("Отмена");
  assert.match(main.textContent, /Ревью.*notes/);
  await click("Добавить группу");
  assert.ok(main.querySelector("input"));
  await click("Сохранить");
  assert.match(main.querySelector('[role="alert"]').textContent, /имя/);
  assert.equal(saves.length, 0);
  await click("Добавить условие");
  assert.ok(main.querySelector("select"));
  await click("Отмена");
  await click("Поднять notes");
  offline = true;
  await click("Сохранить");
  assert.ok(main.querySelector('[role="alert"]'));
  assert.match(main.textContent, /notes.*Ревью/);
  offline = false;
  await click("Сохранить");
  assert.deepEqual(
    JSON.parse(raw).map((row) => row.name),
    ["notes", "review"],
  );
  await click("Поднять Ревью");
  raw = '[{"name":"external"}]';
  await click("Сохранить");
  assert.match(main.textContent, /Ревью.*notes/);
  assert.ok(main.querySelector('[role="alert"]'));
  await click("Отмена");
  assert.match(main.textContent, /external/);
  await click("review");
  await click("🔍");
  await click("Сохранить");
  assert.deepEqual(JSON.parse(raw)[1], { name: "review", icon: "🔍", collapsed: true });
  await react.act(async () => main.querySelectorAll("button[aria-expanded]")[1].click());
  await click("Удалить группу");
  await click("Сохранить");
  assert.equal(JSON.parse(raw).length, 1);
  offline = true;
  raw = '[{"name":"from-cli"}]';
  await settings();
  assert.match(main.textContent, /from-cli/);
  assert.doesNotMatch(main.textContent, /Настроить метку/);
  await click("Добавить группу");
  await click("Отмена");
  raw = "invalid";
  await settings();
  assert.ok(main.querySelector('[role="alert"]'));
  assert.equal(main.querySelector("button"), null);
});
