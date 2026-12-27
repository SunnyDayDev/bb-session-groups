export const scopeAttribute = "data-sidebar-thread-scope";
const registryKey = Symbol.for("bb.sidebar.threadScope.v1");

export interface ListScope {
  root: HTMLElement | null;
  revision: number;
  ids?: ReadonlySet<string>;
}

const standalone: ListScope = { root: null, revision: 0 };
const known = new WeakMap<HTMLElement, { revision: number; source?: object; scope?: ListScope }>();

// Removing a marker from a managed list must never turn it into an unrestricted list.
export function listRoot(element: HTMLElement) {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (known.has(node)) return node;
    if (node.hasAttribute(scopeAttribute)) {
      known.set(node, { revision: 0 });
      return node;
    }
  }
  return null;
}

export function readScope(root: HTMLElement | null): ListScope | null {
  if (!root) return standalone;
  const previous = known.get(root);
  const marker = root.getAttribute(scopeAttribute);
  const revision = Number(marker?.slice(2));
  if (
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    marker !== "1:" + revision ||
    (previous && revision < previous.revision)
  )
    return null;

  if (!previous || revision > previous.revision) known.set(root, { revision });
  try {
    const view = root.ownerDocument.defaultView;
    const registry = view && Reflect.get(view, registryKey);
    const source = registry instanceof WeakMap ? registry.get(root) : undefined;
    if (source && previous?.revision === revision && previous.source === source)
      return previous.scope ?? null;
    if (previous?.revision === revision || !source || source.revision !== revision) return null;
    const scope: ListScope = { root, revision };
    if (source.state === "ready") {
      const ids: unknown = source.threadIds;
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && id.length > 0)) return null;
      scope.ids = new Set(ids);
    } else if (source.state !== "home" || "threadIds" in source) return null;
    known.set(root, { revision, source, scope });
    return scope;
  } catch {
    return null;
  }
}
