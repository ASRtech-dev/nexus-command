// Nexus Command — As-Is <-> To-Be lineage lookup (durable column first, legacy snapshot second)

export interface LineageProcess {
    id: string;
    status: string;
    source_process_id?: string | null;
    last_analysis?: Record<string, unknown> | null;
}

/** Original As-Is of a To-Be: source_process_id, then last_analysis.lineage.source_process_id. */
export function findAsIsFor<T extends LineageProcess>(process: T, all: T[]): T | null {
    const lineage = (process.last_analysis?.lineage ?? null) as { source_process_id?: string } | null;
    const sourceId = process.source_process_id || lineage?.source_process_id;
    if (!sourceId || sourceId === process.id) return null;
    return all.find(p => p.id === sourceId) ?? null;
}

/** A To-Be (status to_be_designed) derived from the given As-Is, if any. */
export function findLinkedToBe<T extends LineageProcess>(asIs: T, all: T[]): T | null {
    return all.find(p => p.status === 'to_be_designed' && findAsIsFor(p, all)?.id === asIs.id) ?? null;
}

export interface ProcessTreeRow<T extends LineageProcess> {
    process: T;
    isChild: boolean;
    parentName?: string;
}

/**
 * Orders visible processes so each To-Be sits directly under its parent As-Is
 * when both are visible (`isChild = true`). If a To-Be's parent is filtered out
 * (e.g. "To-Be only" filter), the To-Be renders at root level with `parentName`
 * populated when its As-Is exists in `allProcesses`.
 */
export function orderProcessesHierarchically<T extends LineageProcess & { name: string }>(
    visible: T[],
    allProcesses: T[]
): ProcessTreeRow<T>[] {
    const visibleById = new Map(visible.map(p => [p.id, p]));
    const childrenByParent = new Map<string, T[]>();
    const roots: T[] = [];

    for (const proc of visible) {
        const parent = findAsIsFor(proc, allProcesses);
        if (parent && visibleById.has(parent.id) && parent.id !== proc.id) {
            const list = childrenByParent.get(parent.id);
            if (list) list.push(proc);
            else childrenByParent.set(parent.id, [proc]);
        } else {
            roots.push(proc);
        }
    }

    const byName = (a: T, b: T) => a.name.localeCompare(b.name);
    roots.sort(byName);

    const rows: ProcessTreeRow<T>[] = [];
    for (const root of roots) {
        const parent = findAsIsFor(root, allProcesses);
        rows.push({
            process: root,
            isChild: false,
            parentName: parent && parent.id !== root.id ? parent.name : undefined,
        });
        const children = childrenByParent.get(root.id);
        if (children?.length) {
            children.sort(byName);
            for (const child of children) {
                rows.push({
                    process: child,
                    isChild: true,
                    parentName: root.name,
                });
            }
        }
    }
    return rows;
}
