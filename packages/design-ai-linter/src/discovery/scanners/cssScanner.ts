import postcss, { CssSyntaxError, Declaration } from 'postcss';
import scss from 'postcss-scss';
import { Failure, TokenObservation, Unresolved } from '../../analysis/schema';
import { SourceFile } from '../collectFiles';
import { analyzeValue, categoryOfDefinition } from './cssValue';
import { createLocator } from './location';

export type StyleScan = { tokens: TokenObservation[]; unresolved: Unresolved[]; failures: Failure[] };

/** Sassの入れ子プロパティ（font: { size: 16px }）を"font-size"にする */
function propertyName(declaration: Declaration): string {
    const parent = declaration.parent as unknown as { type: string; prop?: string; selector?: string } | undefined;
    // 値を持たない入れ子は、postcss-scssでは"font:"というセレクターのルールになる
    const prefix = parent?.type === 'decl' ? parent.prop : /^([\w-]+):$/.exec(parent?.selector ?? '')?.[1];
    return prefix ? `${prefix}-${declaration.prop}` : declaration.prop;
}

export function scanStylesheet(file: SourceFile): StyleScan {
    const result: StyleScan = { tokens: [], unresolved: [], failures: [] };
    const locate = createLocator(file.path, file.content);

    if (file.language !== 'css' && file.language !== 'scss') {
        result.unresolved.push({
            code: 'unsupported-language',
            detail: `${file.language}の解析には対応していません`,
            location: { path: file.path, line: 1, column: 1 }
        });
        return result;
    }

    let root;
    try {
        root = file.language === 'scss' ? scss.parse(file.content) : postcss.parse(file.content);
    } catch (error) {
        // messageはソースの断片を含むことがあるため、理由と位置だけを使う
        const detail = error instanceof CssSyntaxError ? `${error.line}:${error.column} ${error.reason}` : '構文を解析できません';
        result.failures.push({ path: file.path, code: 'parse-error', detail });
        return result;
    }

    root.walkDecls(declaration => {
        const property = propertyName(declaration);
        const value = declaration.raws.value?.raw ?? declaration.value;
        const start = declaration.source?.start?.offset ?? 0;
        const valueStart = start + declaration.prop.length + (declaration.raws.between?.length ?? 0);

        if (/^--|^\$/.test(property)) {
            if (property.startsWith('$') && value.trim().startsWith('(')) {
                result.unresolved.push({ code: 'dynamic-value', detail: `${property}: Sassのマップは解析していません`, property, location: locate(start) });
                return;
            }
            result.tokens.push({
                status: 'observed', kind: 'definition', category: categoryOfDefinition(property, declaration.value),
                property: null, name: property, value: declaration.value.trim(), inFallback: false, location: locate(start)
            });
        }

        const analysis = analyzeValue(property, value, valueStart);
        for (const { offset, ...observation } of analysis.observations) {
            result.tokens.push({ status: 'observed', ...observation, location: locate(offset) });
        }
        for (const { offset, ...item } of analysis.unresolved) {
            result.unresolved.push({ ...item, location: locate(offset) });
        }
    });

    root.walkAtRules('include', rule => {
        result.unresolved.push({
            code: 'sass-mixin',
            detail: `@include ${rule.params.split('(')[0].trim()}`,
            location: locate(rule.source?.start?.offset ?? 0)
        });
    });
    return result;
}
