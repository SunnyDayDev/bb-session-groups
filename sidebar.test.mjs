import test from "node:test";
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as reactDom from "react-dom";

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
  const b = { id: "b", originPluginId: "example", projectId: "p", updatedAt: 2 };
  let threads = [b, { ...b, id: "i", originPluginId: null }];
  const empty = () => null;
  let opened;
  globalThis.__bbPluginRuntime = {
    react,
    reactDom,
    jsxRuntime,
    sonner: {},
    pluginSdkApp: {
      definePluginApp: (f) => f,
      useRpc: () => rpc,
      useSettings: () => ({ values: { groups: raw, inactive } }),
      experimental_useSidebarThreads: () => ({ threads, projects: [], sections: [] }),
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
