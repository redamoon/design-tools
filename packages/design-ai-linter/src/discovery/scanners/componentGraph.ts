import { ComponentObservation, ComponentUsage, ExternalComponent, SimilarComponents, Unresolved } from '../../analysis/schema';
import { createResolver } from './moduleResolver';
import { ScriptScan } from './scriptScanner';

type Target =
    | { type: 'component'; id: string }
    | { type: 'external'; module: string; name: string }
    | { type: 'unresolved'; code: 'unresolved-import' | 'dynamic-component'; detail: string; offset?: number };

const REACT_BUILTINS = new Set(['Fragment', 'Suspense', 'StrictMode', 'Profiler']);

export type ComponentGraph = {
    components: ComponentObservation[];
    externalComponents: ExternalComponent[];
    unresolved: Unresolved[];
};

export function buildComponentGraph(scans: ScriptScan[], resolve: ReturnType<typeof createResolver>): ComponentGraph {
    const byPath = new Map(scans.map(scan => [scan.file.path, scan]));
    const toId = (path: string, name: string) => `${path}#${name}`;

    const components = new Map<string, ComponentObservation>();
    for (const { file, components: found, exports, locate } of scans) {
        for (const component of found) {
            const id = toId(file.path, component.name);
            components.set(id, {
                id,
                name: component.name,
                exports: [...exports].filter(([, local]) => local === component.name).map(([name]) => name).sort(),
                props: component.props,
                propsResolved: component.propsResolved,
                location: locate(component.offset),
                dependencies: [],
                usages: []
            });
        }
    }

    const dynamic = (tag: string): Target => ({ type: 'unresolved', code: 'dynamic-component', detail: `<${tag}> の定義を静的に解決できません` });

    function resolveImport(from: string, module: string, imported: string, seen: Set<string>): Target {
        const resolution = resolve(from, module);
        if (resolution.type === 'external') return { type: 'external', module, name: imported };
        if (resolution.type === 'unresolved') return { type: 'unresolved', code: 'unresolved-import', detail: `"${module}" を解決できません` };
        return resolveExport(resolution.path, imported, seen) ?? { type: 'unresolved', code: 'unresolved-import', detail: `"${module}" の ${imported} を解決できません` };
    }

    /** バレルファイル（index.tsなど）の再exportをたどる */
    function resolveExport(path: string, name: string, seen: Set<string>): Target | null {
        const key = toId(path, name);
        const scan = byPath.get(path);
        if (!scan || seen.has(key)) return null;
        seen.add(key);

        const local = scan.exports.get(name);
        if (local !== undefined) return resolveLocal(scan, local, seen);
        const named = scan.reExports.find(item => item.name === name);
        if (named) return resolveImport(path, named.module, named.imported, seen);
        if (name === 'default') return null;
        for (const item of scan.reExports.filter(entry => entry.name === null)) {
            const target = resolveImport(path, item.module, name, seen);
            if (target.type === 'component') return target;
        }
        return null;
    }

    function resolveLocal(scan: ScriptScan, name: string, seen: Set<string>): Target | null {
        const id = toId(scan.file.path, name);
        if (components.has(id)) return { type: 'component', id };
        const binding = scan.imports.get(name);
        return binding ? resolveImport(scan.file.path, binding.module, binding.imported, seen) : null;
    }

    function resolveTag(scan: ScriptScan, tag: string): Target {
        const [root, ...members] = tag.split('.');
        const binding = scan.imports.get(root);
        if (members.length === 0) {
            const target = resolveLocal(scan, root, new Set()) ?? dynamic(tag);
            return target.type === 'unresolved' && binding ? { ...target, offset: binding.offset } : target;
        }
        if (!binding) return dynamic(tag);
        const resolution = resolve(scan.file.path, binding.module);
        if (resolution.type === 'external') return { type: 'external', module: binding.module, name: binding.imported === '*' ? members.join('.') : tag };
        if (binding.imported === '*' && members.length === 1) {
            const target = resolveImport(scan.file.path, binding.module, members[0], new Set());
            return target.type === 'unresolved' ? { ...target, offset: binding.offset } : target;
        }
        return dynamic(tag);
    }

    const externals = new Map<string, ExternalComponent>();
    const unresolved = new Map<string, Unresolved>();
    for (const scan of scans) {
        for (const usage of scan.usages) {
            const target = resolveTag(scan, usage.tag);
            const renderedBy = usage.renderedBy && toId(scan.file.path, usage.renderedBy);
            const observed: ComponentUsage = {
                location: scan.locate(usage.offset), renderedBy, jsxParent: usage.jsxParent, props: usage.props, hasSpread: usage.hasSpread
            };
            if (target.type === 'component') {
                components.get(target.id)!.usages.push(observed);
                const owner = renderedBy ? components.get(renderedBy) : undefined;
                if (owner && !owner.dependencies.includes(target.id)) owner.dependencies.push(target.id);
            } else if (target.type === 'external') {
                const name = target.name === 'default' ? usage.tag : target.name;
                if (target.module === 'react' && REACT_BUILTINS.has(name)) continue;
                const key = `${target.module}#${name}`;
                if (!externals.has(key)) externals.set(key, { name, module: target.module, usages: [] });
                externals.get(key)!.usages.push(observed);
            } else {
                // 同じimportの失敗は、使用箇所ごとではなくimport文の位置に1件だけ残す
                const location = scan.locate(target.offset ?? usage.offset);
                unresolved.set(`${location.path}:${location.line}:${location.column}:${target.detail}`, { code: target.code, detail: target.detail, location });
            }
        }
    }
    for (const component of components.values()) component.dependencies.sort();
    return { components: [...components.values()], externalComponents: [...externals.values()], unresolved: [...unresolved.values()] };
}

const words = (name: string) => name.match(/[A-Z]+(?![a-z])|[A-Z][a-z0-9]*|[a-z0-9]+/g)?.map(word => word.toLowerCase()) ?? [];

/**
 * 名前とpropsから、似ている可能性のあるコンポーネントを挙げる。判断と統合は人が行う。
 * 組ごとに出すと件数が2乗で増えるため、つながりのあるものを1つのグループにまとめる。
 */
export function findSimilarComponents(components: ComponentObservation[]): SimilarComponents[] {
    const groupOf = components.map((_, index) => index);
    const reasonsOf = components.map(() => new Set<SimilarComponents['reasons'][number]>());
    const rootOf = (index: number): number => {
        while (groupOf[index] !== index) {
            groupOf[index] = groupOf[groupOf[index]];
            index = groupOf[index];
        }
        return index;
    };
    const names = components.map(component => words(component.name));
    const publicNames = components.map(component => new Set([component.name, ...component.exports].filter(name => name !== 'default')));
    const props = components.map(component => new Set(component.props.map(prop => prop.name).filter(name => name !== 'children' && name !== 'className')));

    for (let i = 0; i < components.length; i += 1) {
        for (let j = i + 1; j < components.length; j += 1) {
            const shared = [...props[i]].filter(name => props[j].has(name)).length;
            const similarProps = shared >= 2 && shared / (props[i].size + props[j].size - shared) >= 0.6;
            const reasons: SimilarComponents['reasons'] = [];
            if ([...publicNames[i]].some(name => publicNames[j].has(name))) reasons.push('same-name');
            else if (names[i].at(-1) === names[j].at(-1) && components[i].name !== 'default') reasons.push('similar-name');
            if (similarProps) reasons.push('similar-props');
            // 語尾が同じだけでは根拠が弱いため、propsも似ている場合に限る
            if (!reasons.includes('same-name') && !similarProps) continue;
            const [first, second] = [rootOf(i), rootOf(j)].sort((x, y) => x - y);
            groupOf[second] = first;
            for (const reason of [...reasons, ...reasonsOf[second]]) reasonsOf[first].add(reason);
        }
    }

    const groups = new Map<number, string[]>();
    components.forEach((component, index) => {
        const root = rootOf(index);
        groups.set(root, [...(groups.get(root) ?? []), component.id]);
    });
    return [...groups].filter(([, ids]) => ids.length > 1)
        .map(([root, ids]) => ({ status: 'candidate', components: ids, reasons: [...reasonsOf[root]].sort() }));
}
