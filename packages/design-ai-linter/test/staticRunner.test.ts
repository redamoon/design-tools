import { describe, expect, it } from 'vitest';
import { runStaticRules } from '../src/engine/staticRunner';
import { Token } from '../src/types';

const tokens: Token[] = [
    { type: 'color', name: 'color.first', rawValue: '#111111' },
    { type: 'color', name: 'color.brand', rawValue: '#1A73E8' },
    { type: 'color', name: 'color.black', rawValue: 'rgb(0,0,0)' },
    { type: 'spacing', name: 'spacing.sm', rawValue: 8 },
    { type: 'spacing', name: 'spacing.md', rawValue: 16 }
];

function lint(content: string) {
    return runStaticRules(tokens, {
        'raw-color': { severity: 'warn', enabled: true },
        'raw-pixel': { severity: 'warn', enabled: true }
    }, [{ path: 'a.css', content, language: 'css' }]);
}

describe('静的ルールの基本動作', () => {
    it('トークンにない色と余白を、位置付きで検出する', () => {
        expect(lint('.a {\n  color: #222222;\n  padding: 15px;\n}')).toMatchObject([
            { ruleId: 'raw-color', line: 2, problem: 'raw color #222222' },
            { ruleId: 'raw-pixel', line: 3, problem: 'raw pixel 15px', suggestedToken: 'spacing.md' }
        ]);
    });

    it('enabled: falseのルールは実行しない', () => {
        expect(runStaticRules(tokens, { 'raw-color': { severity: 'warn', enabled: false } },
            [{ path: 'a.css', content: '.a { color: #222222; }', language: 'css' }])).toEqual([]);
    });
});

// 望ましい仕様ではなく、現状の記録。gap/discoverは引き継がないこと。
// lint側を意図して直すときは、docs/cli-baseline.md と一緒に更新する。
describe('既知の制約（現状の記録）', () => {
    it('トークンと同値の生の値は報告しない', () => {
        expect(lint('.a { color: #1a73e8; }')).toEqual([]);
        expect(lint('.a { padding: 16px; }')).toEqual([]);
    });

    it('用途を区別せず、font-sizeの値もspacingトークンと照合する', () => {
        expect(lint('.a { font-size: 16px; }')).toEqual([]);
        expect(lint('.a { font-size: 15px; }')).toMatchObject([{ suggestedToken: 'spacing.md' }]);
    });

    it('色の推奨は近さに関係なく先頭のトークンになる', () => {
        expect(lint('.a { color: #1a73e9; }')).toMatchObject([{ suggestedToken: 'color.first' }]);
    });

    it('IDセレクターと1行のブロックコメントを色として誤検出する', () => {
        expect(lint('#add { margin: 0; }')).toHaveLength(1);
        expect(lint('/* #abcabc */')).toHaveLength(1);
    });

    it('8桁hex・空白区切りrgb・var()と同じ行のpxを見逃す', () => {
        expect(lint('.a { color: #12345678; }')).toEqual([]);
        expect(lint('.a { color: rgb(9 9 9); }')).toEqual([]);
        expect(lint('.a { margin: var(--x) 13px; }')).toEqual([]);
    });

    it('rgbaの透明度を無視して同値とみなす', () => {
        expect(lint('.a { color: rgba(0, 0, 0, 0.1); }')).toEqual([]);
    });
});
