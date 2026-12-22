import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { syncFigmaTokens } from '../src/sync/figmaSync';

const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('syncFigmaTokens', () => {
    const fetchMock = vi.fn();
    let dir: string;
    let output: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dslint-sync-'));
        output = path.join(dir, 'tokens.json');
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('Variables APIの結果をtokens.jsonに保存する', async () => {
        fetchMock.mockResolvedValueOnce(respond({
            meta: {
                variables: {
                    b: { name: 'spacing/md', resolvedType: 'FLOAT', valuesByMode: { m: 16 } }
                }
            }
        }));
        await syncFigmaTokens('key', 'token', output);
        expect(JSON.parse(fs.readFileSync(output, 'utf-8'))).toEqual({
            spacing: { md: { value: 16, type: 'float' } }
        });
    });

    // 望ましい仕様ではなく既知の不具合。hexへ変換済みの文字列に `'r' in value` を実行している。
    it('既知の不具合: Variables APIが色を返すとTypeErrorで失敗する', async () => {
        fetchMock.mockResolvedValueOnce(respond({
            meta: {
                variables: {
                    a: { name: 'color/primary', resolvedType: 'COLOR', valuesByMode: { m: { r: 1, g: 0, b: 0, a: 1 } } }
                }
            }
        }));
        await expect(syncFigmaTokens('key', 'token', output)).rejects.toThrow(TypeError);
        expect(fs.existsSync(output)).toBe(false);
    });

    it('403ならStyles APIにフォールバックする', async () => {
        fetchMock
            .mockResolvedValueOnce(respond({}, 403))
            .mockResolvedValueOnce(respond({ meta: { styles: [{ node_id: '1:1', style_type: 'FILL', name: 'color/primary' }] } }))
            .mockResolvedValueOnce(respond({
                nodes: { '1:1': { document: { fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }] } } }
            }));
        await syncFigmaTokens('key', 'token', output);
        expect(JSON.parse(fs.readFileSync(output, 'utf-8'))).toEqual({
            color: { primary: { value: '#0000ff', type: 'color' } }
        });
    });

    it('それ以外の失敗ではエラーにし、ファイルを書かない', async () => {
        fetchMock.mockResolvedValueOnce(respond({}, 500));
        await expect(syncFigmaTokens('key', 'token', output)).rejects.toThrow('500');
        expect(fs.existsSync(output)).toBe(false);
    });
});
