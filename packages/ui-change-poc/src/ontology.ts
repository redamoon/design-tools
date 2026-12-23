import { z } from 'zod';
import type { AnalysisResult } from '../../design-ai-linter/src/analysis/schema';

/**
 * UIの関係モデル。プロパティ付きの関係をJSONで表したもので、OWLのような論理推論はしない。
 * コードから観測した関係（observed）と、人が決めた内容（declared）を区別する。
 */
export const constraintSchema = z.discriminatedUnion('type', [
    z.strictObject({ id: z.string(), type: z.literal('forbidden-component'), component: z.string(), reason: z.string() }),
    z.strictObject({ id: z.string(), type: z.literal('required-prop'), component: z.string(), prop: z.string(), reason: z.string() })
]);

/** 人が決める部分。用途と制約はコードから推測しない */
export const declarationSchema = z.strictObject({
    purposes: z.array(z.strictObject({ id: z.string(), label: z.string(), description: z.string() })),
    components: z.record(z.string(), z.array(z.string())),
    constraints: z.array(constraintSchema)
});

export type Constraint = z.infer<typeof constraintSchema>;
export type Declaration = z.infer<typeof declarationSchema>;

export type Ontology = {
    purposes: Declaration['purposes'];
    components: { id: string; name: string; props: { name: string; required: boolean | null }[]; purposes: string[] }[];
    relations: { type: 'renders' | 'similar-to'; from: string; to: string; source: 'observed' }[];
    constraints: Constraint[];
};

export function buildOntology(discovery: AnalysisResult, declaration: Declaration): Ontology {
    const observed = discovery.inventory.components ?? [];
    const ids = new Set(observed.map(({ id }) => id));
    const purposes = new Set(declaration.purposes.map(({ id }) => id));
    const unknown = [
        ...[...Object.keys(declaration.components), ...declaration.constraints.map(({ component }) => component)].filter(id => !ids.has(id)),
        ...Object.values(declaration.components).flat().filter(id => !purposes.has(id))
    ];
    if (unknown.length > 0) throw new Error(`定義が見つかりません: ${[...new Set(unknown)].join(', ')}`);
    return {
        purposes: declaration.purposes,
        components: observed.map(({ id, name, props }) => ({ id, name, props, purposes: declaration.components[id] ?? [] })),
        relations: [
            ...observed.flatMap(({ id, dependencies }) => dependencies.filter(to => ids.has(to)).map(to => ({ type: 'renders' as const, from: id, to, source: 'observed' as const }))),
            ...(discovery.inventory.similarComponents ?? []).flatMap(({ components: [from, ...rest] }) => rest.map(to => ({ type: 'similar-to' as const, from, to, source: 'observed' as const })))
        ],
        constraints: declaration.constraints
    };
}

/** 決定的な制約の検査。判定モデルの答えでは解除できない */
export function violatedConstraints(constraints: Constraint[], component: string, props?: string[]): Constraint[] {
    return constraints.filter(constraint => constraint.component === component && (
        constraint.type === 'forbidden-component' || (props !== undefined && !props.includes(constraint.prop))
    ));
}
