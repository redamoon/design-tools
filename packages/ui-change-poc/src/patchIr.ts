import { z } from 'zod';

/** 1つの要素を特定する条件。0件または2件以上に一致した場合は適用しない */
const anchorSchema = z.strictObject({ tag: z.string().min(1), text: z.string().optional() });

const file = z.string().min(1).refine(value => !value.startsWith('/') && !value.includes('\\') && !value.split('/').includes('..'), 'アプリ内の相対パスを指定してください');
const position = z.enum(['before', 'after', 'first-child', 'last-child']);
/** 値は固定の文字列か、既にある変数の参照だけ。新しい処理は書けない */
const propValue = z.union([
    z.strictObject({ literal: z.union([z.string(), z.number(), z.boolean()]) }),
    z.strictObject({ ref: z.string().regex(/^[A-Za-z_$][\w$]*$/, '変数名だけを指定してください') })
]);
const props = z.record(z.string().regex(/^[A-Za-z][\w-]*$/), propValue);
/** nullは、対応する既存の部品が決まっていないことを表す */
const componentId = z.string().regex(/^[^#]+#[A-Za-z_$][\w$]*$/).nullable();

export const operationSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('insert'), file, componentId, anchor: anchorSchema, position, props }),
    z.strictObject({ op: z.literal('move'), file, source: anchorSchema, anchor: anchorSchema, position }),
    /** 既存の属性と子要素は、そのまま引き継ぐ */
    z.strictObject({ op: z.literal('replace'), file, source: anchorSchema, componentId, props })
]);

export const planSchema = z.strictObject({
    id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    request: z.string().min(1),
    operations: z.array(operationSchema).min(1)
});

export type Anchor = z.infer<typeof anchorSchema>;
export type Operation = z.infer<typeof operationSchema>;
export type Plan = z.infer<typeof planSchema>;

export type HoldCode = 'unknown-component' | 'constraint' | 'missing-prop' | 'protected-file' | 'file-not-found' | 'anchor-not-found' | 'anchor-ambiguous'
    | 'unsafe-position' | 'name-conflict' | 'behavior-changed' | 'type-error';

/** 自動では適用できず、人の確認が必要であることを表す */
export class HoldError extends Error {
    constructor(readonly code: HoldCode, message: string) {
        super(message);
    }
}
