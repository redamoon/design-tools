import fs from 'fs';
import path from 'path';
import { parseArgs } from 'util';
import { discover } from '../../design-ai-linter/src/discovery/discover';
import { declarationSchema } from './ontology';
import { planSchema } from './patchIr';
import { planChange } from './planChange';
import { renderPreview, renderStatic, unifiedDiff, writeVariants } from './preview';
import { applyInWorktree } from './worktree';

const PACKAGE = path.resolve(__dirname, '..');

async function main() {
    const { values } = parseArgs({
        options: { plan: { type: 'string' }, preview: { type: 'string' }, approve: { type: 'string' }, worktree: { type: 'string' } }
    });
    if (!values.plan) throw new Error('--planで計画のJSONを指定してください');
    const root = path.join(PACKAGE, 'fixtures/app');
    const plan = planSchema.parse(JSON.parse(fs.readFileSync(values.plan, 'utf-8')));
    const { constraints } = declarationSchema.parse(JSON.parse(fs.readFileSync(path.join(PACKAGE, 'fixtures/ontology.json'), 'utf-8')));
    const result = planChange(root, plan, await discover({ project: root, toolVersion: 'poc' }), constraints);
    if (result.status === 'held') {
        console.log(`⏸  保留（${result.code}）: ${result.reason}`);
        process.exitCode = 3;
        return;
    }

    if (values.approve !== undefined) {
        if (!values.worktree) throw new Error('--worktreeで、新しく作るworktreeの場所を指定してください');
        const { branch, diff } = applyInWorktree(root, result, values.approve, values.worktree);
        console.log(`${diff}\n\n✅ ${values.worktree}（ブランチ ${branch}）に書き込みました。コミットはしていません`);
        return;
    }
    // reactを解決できるように、パッケージ内の一時フォルダーで描画する
    const temporary = fs.mkdtempSync(path.join(PACKAGE, 'node_modules/.preview-'));
    try {
        const variants = writeVariants(root, result.changes, temporary);
        const diff = unifiedDiff(variants, result.changes);
        console.log(diff);
        if (values.preview) {
            fs.writeFileSync(values.preview, renderPreview(result, { before: renderStatic(variants.before), after: renderStatic(variants.after) }, diff), { flag: 'wx' });
            console.log(`🖼  プレビュー: ${values.preview}`);
        }
        console.log(`適用する場合: --approve ${result.approval} --worktree <新しいフォルダー>`);
    } finally {
        fs.rmSync(temporary, { recursive: true, force: true });
    }
}

main().catch((error: unknown) => {
    console.error('❌', error instanceof Error ? error.message : error);
    process.exitCode = 1;
});
