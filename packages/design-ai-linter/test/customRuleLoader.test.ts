import { describe, it, expect } from 'vitest';
import path from 'path';
import { loadCustomRules } from '../src/engine/customRuleLoader';

describe('loadCustomRules', () => {
    it('TypeScriptのスキーマファイルを読み込める', async () => {
        const exampleDir = path.resolve(__dirname, '../../../example');
        const rules = await loadCustomRules([{
            id: 'custom-color-accessibility',
            description: 'test',
            severity: 'warn',
            prompt: './prompts/color-accessibility.md',
            schema: './schemas/color-accessibility.ts'
        }], exampleDir);

        expect(rules).toHaveLength(1);
        expect(rules[0].schema.safeParse({ issues: [] }).success).toBe(true);
    });
});
