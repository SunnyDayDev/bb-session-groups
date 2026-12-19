import test from "node:test";
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as reactDom from "react-dom";

test("Обе группы в собранном интерфейсе, фоновый запуск и возврат строк", async (t) => {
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
  const preferences = { organizationMode: "project", threadLifecycles: ["active"] };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, result: { preferences } }) });
  let offline = false,
    inactive = true;
  const rpc = {
    call: async () => {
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
      experimental_useSidebarThreads: () => ({ threads }),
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
  let Component;
  const hooks = registerHooks({
    load(url, context, next) {
      return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: register } = process.env.TEST_BUNDLE
    ? await import("./dist/app.js")
    : await import("./app.tsx");
  register({ slots: { experimental_appOverlay: ({ component }) => (Component = component) } });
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
  assert.ok(document.querySelector(".bb-session-groups-archive"));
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
});
