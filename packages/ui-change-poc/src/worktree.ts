import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { ChangeResult } from './planChange';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/**
 * 承認された差分だけを、専用のブランチとworktreeに書き込む。元の作業ツリーは変更せず、コミットもしない。
 */
export function applyInWorktree(root: string, result: ChangeResult, approval: string, destination: string): { branch: string; diff: string } {
    if (result.status !== 'ready') throw new Error(`保留中の計画は適用できません: ${result.reason}`);
    if (approval !== result.approval) throw new Error('承認された差分と一致しません。差分を確認し直してください');
    const repository = git(root, 'rev-parse', '--show-toplevel');
    const prefix = git(root, 'rev-parse', '--show-prefix');
    for (const { path: file, before } of result.changes) {
        // worktreeはコミット済みの内容から作られるため、未コミットの変更があると差分が合わない
        const committed = execFileSync('git', ['show', `HEAD:${prefix}${file}`], { cwd: root, encoding: 'utf-8' });
        if (committed !== before) throw new Error(`コミットしていない変更があるため適用しません: ${file}`);
    }
    const branch = `ui-change/${result.plan.id}-${approval}`;
    git(repository, 'worktree', 'add', '-q', '-b', branch, path.resolve(destination), 'HEAD');
    const target = path.resolve(destination, prefix);
    for (const { path: file, after } of result.changes) fs.writeFileSync(path.join(target, file), after);
    return { branch, diff: git(path.resolve(destination), 'diff') };
}
