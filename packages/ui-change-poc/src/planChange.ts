import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import type { AnalysisResult } from '../../design-ai-linter/src/analysis/schema';
import { applyOperation } from './applyPatch';
import type { Constraint } from './ontology';
import { HoldCode, HoldError, Plan } from './patchIr';

export type FileChange = { path: string; before: string; after: string };
export type ChangeResult =
    | { status: 'ready'; plan: Plan; changes: FileChange[]; approval: string }
    | { status: 'held'; plan: Plan; code: HoldCode; reason: string };

/** 変更後の内容をメモリ上で型チェックし、新しく増えたエラーを返す。ファイルには書き込まない */
function newTypeErrors(root: string, changes: FileChange[]): string[] {
    const { config, error } = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
    if (error) throw new Error('アプリのtsconfig.jsonを読み取れません');
    const { options, fileNames } = ts.parseJsonConfigFileContent(config, ts.sys, root);
    const check = (contents: Map<string, string>) => {
        const host = ts.createCompilerHost(options);
        const read = host.readFile.bind(host);
        host.readFile = file => contents.get(path.resolve(file)) ?? read(file);
        const getSourceFile = host.getSourceFile.bind(host);
        host.getSourceFile = (file, ...rest) => {
            const content = contents.get(path.resolve(file));
            return content === undefined ? getSourceFile(file, ...rest) : ts.createSourceFile(file, content, rest[0]);
        };
        return ts.getPreEmitDiagnostics(ts.createProgram(fileNames, options, host))
            .map(({ code, file, messageText }) => `${file ? path.relative(root, file.fileName) : ''} TS${code}: ${ts.flattenDiagnosticMessageText(messageText, ' ')}`);
    };
    const absolute = (key: 'before' | 'after') => new Map(changes.map(change => [path.resolve(root, change.path), change[key]]));
    const known = check(absolute('before'));
    return check(absolute('after')).filter(message => {
        const index = known.indexOf(message);
        if (index !== -1) known.splice(index, 1);
        return index === -1;
    });
}

/** 計画を検証し、変更後の内容を作る。アプリのファイルは変更しない */
export function planChange(root: string, plan: Plan, discovery: AnalysisResult, constraints: Constraint[]): ChangeResult {
    const contents = new Map<string, { before: string; after: string }>();
    const analyzed = new Set(discovery.scope.files.map(file => file.path));
    try {
        for (const operation of plan.operations) {
            if (!analyzed.has(operation.file)) throw new HoldError('file-not-found', `解析対象のファイルにありません: ${operation.file}`);
            const before = fs.readFileSync(path.join(root, operation.file), 'utf-8');
            const current = contents.get(operation.file) ?? { before, after: before };
            contents.set(operation.file, { ...current, after: applyOperation(current.after, operation, discovery.inventory.components ?? [], constraints) });
        }
        const changes = [...contents].map(([file, content]) => ({ path: file, ...content })).filter(({ before, after }) => before !== after);
        const errors = newTypeErrors(root, changes);
        if (errors.length > 0) throw new HoldError('type-error', errors.slice(0, 3).join(' / '));
        // 承認した内容と適用する内容が同じであることを、計画・変更前・変更後のハッシュで確認する
        const approval = createHash('sha256').update(JSON.stringify([plan, changes])).digest('hex').slice(0, 12);
        return { status: 'ready', plan, changes, approval };
    } catch (error) {
        if (error instanceof HoldError) return { status: 'held', plan, code: error.code, reason: error.message };
        throw error;
    }
}
