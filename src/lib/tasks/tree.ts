/**
 * Pure helpers for the single-parent task hierarchy.
 * The database rejects cycles; these helpers let the UI avoid offering them.
 */

export type TaskLike = { id: string; name: string; parent_id: string | null };

export type TaskNode<T extends TaskLike> = {
  task: T;
  depth: number;
  children: TaskNode<T>[];
};

const byName = <T extends TaskLike>(a: T, b: T) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/** Builds a forest sorted by name. Orphans (missing parent) become roots. */
export function buildTaskTree<T extends TaskLike>(tasks: readonly T[]): TaskNode<T>[] {
  const ids = new Set(tasks.map((t) => t.id));
  const childrenOf = new Map<string | null, T[]>();
  for (const task of tasks) {
    const parent = task.parent_id && ids.has(task.parent_id) ? task.parent_id : null;
    const list = childrenOf.get(parent) ?? [];
    list.push(task);
    childrenOf.set(parent, list);
  }
  const visited = new Set<string>();
  const build = (parent: string | null, depth: number): TaskNode<T>[] =>
    (childrenOf.get(parent) ?? [])
      .filter((t) => !visited.has(t.id))
      .sort(byName)
      .map((task) => {
        visited.add(task.id);
        return { task, depth, children: build(task.id, depth + 1) };
      });
  return build(null, 0);
}

/** Ids of all descendants (not including the task itself). */
export function descendantIds(tasks: readonly TaskLike[], taskId: string): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const t of tasks) {
    if (!t.parent_id) continue;
    const list = childrenOf.get(t.parent_id) ?? [];
    list.push(t.id);
    childrenOf.set(t.parent_id, list);
  }
  const result = new Set<string>();
  const stack = [...(childrenOf.get(taskId) ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (result.has(id) || id === taskId) continue;
    result.add(id);
    stack.push(...(childrenOf.get(id) ?? []));
  }
  return result;
}

/** Tasks that may become the parent of `taskId` (not itself, not a descendant). */
export function validParentOptions<T extends TaskLike>(tasks: readonly T[], taskId: string): T[] {
  const excluded = descendantIds(tasks, taskId);
  excluded.add(taskId);
  return tasks.filter((t) => !excluded.has(t.id));
}

/** Path of names from the root down to the task, e.g. ["Data", "ETL"]. */
export function ancestorPath(tasks: readonly TaskLike[], taskId: string): string[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const path: string[] = [];
  const seen = new Set<string>();
  let current = byId.get(taskId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current.name);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return path;
}

/**
 * Flattens the visible rows of the tree.
 * - Without a query: children of collapsed nodes are hidden.
 * - With a query: shows matches plus their ancestors (all expanded).
 */
export function visibleRows<T extends TaskLike>(
  forest: readonly TaskNode<T>[],
  expanded: ReadonlySet<string>,
  query = "",
): { node: TaskNode<T>; isMatch: boolean }[] {
  const q = query.trim().toLocaleLowerCase();
  const rows: { node: TaskNode<T>; isMatch: boolean }[] = [];

  const subtreeMatches = (node: TaskNode<T>): boolean =>
    node.task.name.toLocaleLowerCase().includes(q) || node.children.some(subtreeMatches);

  const walk = (nodes: readonly TaskNode<T>[]) => {
    for (const node of nodes) {
      if (q) {
        if (!subtreeMatches(node)) continue;
        rows.push({ node, isMatch: node.task.name.toLocaleLowerCase().includes(q) });
        walk(node.children);
      } else {
        rows.push({ node, isMatch: false });
        if (expanded.has(node.task.id)) walk(node.children);
      }
    }
  };
  walk(forest);
  return rows;
}

/** Ids of every task that has children (for "expand all"). */
export function parentIds(tasks: readonly TaskLike[]): Set<string> {
  return new Set(tasks.map((t) => t.parent_id).filter((id): id is string => id !== null));
}
