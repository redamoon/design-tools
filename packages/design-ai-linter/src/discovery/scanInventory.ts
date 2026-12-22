import { AnalysisResult, Inventory, SourceLocation, TokenObservation, Unresolved } from '../analysis/schema';
import { SourceFile } from './collectFiles';
import { buildComponentGraph, findSimilarComponents } from './scanners/componentGraph';
import { scanStylesheet } from './scanners/cssScanner';
import { createResolver, PathConfig } from './scanners/moduleResolver';
import { scanScript, ScriptScan } from './scanners/scriptScanner';

export type InventoryScan = {
    inventory: { [Key in keyof Inventory]: NonNullable<Inventory[Key]> };
    unresolved: Unresolved[];
    failures: AnalysisResult['failures'];
};

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byLocation = (a: { location: SourceLocation }, b: { location: SourceLocation }) =>
    compareText(a.location.path, b.location.path) || a.location.line - b.location.line || a.location.column - b.location.column;

export function scanInventory(files: SourceFile[], pathConfigs: PathConfig[]): InventoryScan {
    const tokens: TokenObservation[] = [];
    const unresolved: Unresolved[] = [];
    const failures: AnalysisResult['failures'] = [];
    const scripts: ScriptScan[] = [];

    for (const file of files) {
        if (file.language === 'other') {
            unresolved.push({ code: 'unsupported-language', detail: 'この形式の解析には対応していません', location: { path: file.path, line: 1, column: 1 } });
            continue;
        }
        const isScript = file.language === 'typescript' || file.language === 'javascript';
        const scan = isScript ? scanScript(file) : scanStylesheet(file);
        tokens.push(...scan.tokens);
        unresolved.push(...scan.unresolved);
        failures.push(...scan.failures);
        if (isScript && scan.failures.length === 0) scripts.push(scan as ScriptScan);
    }

    // 定義が解析範囲にない変数は、値を確認できない
    const defined = new Set(tokens.filter(token => token.kind === 'definition').map(token => token.name));
    for (const token of tokens) {
        if (token.kind === 'reference' && !defined.has(token.name)) {
            unresolved.push({ code: 'undefined-variable', detail: `${token.name} の定義が解析範囲に見つかりません`, location: token.location });
        }
    }

    const graph = buildComponentGraph(scripts, createResolver(files.map(file => file.path), pathConfigs));
    unresolved.push(...graph.unresolved);

    const components = graph.components.sort(byLocation);
    return {
        inventory: {
            tokens: tokens.sort(byLocation),
            components,
            externalComponents: graph.externalComponents.sort((a, b) => compareText(a.module, b.module) || compareText(a.name, b.name)),
            similarComponents: findSimilarComponents(components)
        },
        unresolved: unresolved.sort(byLocation),
        failures
    };
}
