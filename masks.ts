const hiddenClass = "bb-session-groups-source-hidden";
const nativeLink = "a[data-sidebar-thread-id]:not([data-session-group] a)";
type Rows = readonly { id: string }[];

export function syncMasks(
  document: Document,
  mounts: readonly { projectId: string; body: HTMLElement }[],
  projects: ReadonlyMap<string, readonly { key: string; threads: Rows }[]>,
  masks: Set<HTMLElement>,
) {
  const hidden = new Set<string>();
  for (const { body, projectId } of mounts) {
    const groups = projects.get(projectId);
    if (!groups || !body.isConnected) continue;
    const rendered = new Set(
      [...body.querySelectorAll<HTMLElement>(":scope > [data-session-group]")].map(
        (el) => el.dataset.sessionGroup,
      ),
    );
    for (const group of groups) {
      if (!rendered.has(group.key)) continue;
      for (const row of group.threads) hidden.add(row.id);
    }
  }

  const next = new Set<HTMLElement>();
  if (hidden.size) {
    for (const link of document.querySelectorAll<HTMLElement>(nativeLink)) {
      if (!hidden.has(link.dataset.sidebarThreadId!)) continue;
      const row = link.closest<HTMLElement>("[data-sidebar-rename-row]");
      if (row) next.add(row);
    }
    for (const item of document.querySelectorAll<HTMLElement>("[data-sidebar-windowed-item]")) {
      if (item.querySelector("[data-session-group]")) continue;
      const ids = [...item.querySelectorAll<HTMLElement>(nativeLink)].map((a) => a.dataset.sidebarThreadId!);
      for (const nav of [item, ...item.querySelectorAll<HTMLElement>("[data-sidebar-windowed-nav]")]) {
        if (nav.dataset.sidebarWindowedNav) {
          ids.push(...nav.dataset.sidebarWindowedNav.split(" ").map((entry) => entry.split(":")[0]));
        }
      }
      if (ids.length && ids.every((id) => hidden.has(id))) next.add(item);
    }
  }
  for (const element of masks) {
    if (!next.has(element)) element.classList.remove(hiddenClass);
  }
  masks.clear();
  for (const element of next) {
    element.classList.add(hiddenClass);
    masks.add(element);
  }
}
