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

    it('Variables APIの色を、透明度も含めてhexに変換する', async () => {
        fetchMock.mockResolvedValueOnce(respond({
            meta: {
                variables: {
                    a: { name: 'color/primary', resolvedType: 'COLOR', valuesByMode: { m: { r: 1, g: 0, b: 0, a: 1 } } },
                    b: { name: 'color/overlay', resolvedType: 'COLOR', valuesByMode: { m: { r: 0, g: 0, b: 0, a: 0.5 } } }
                }
            }
        }));
        await syncFigmaTokens('key', 'token', output);
        expect(JSON.parse(fs.readFileSync(output, 'utf-8'))).toEqual({
            color: {
                primary: { value: '#ff0000', type: 'color' },
                overlay: { value: '#00000080', type: 'color' }
            }
        });
    });

    it('エイリアスは参照先の値に解決し、解決できない変数はスキップする', async () => {
        const alias = (id: string) => ({ m: { type: 'VARIABLE_ALIAS', id } });
        fetchMock.mockResolvedValueOnce(respond({
            meta: {
                variables: {
                    base: { name: 'color/base', resolvedType: 'COLOR', valuesByMode: { m: { r: 0, g: 0, b: 1, a: 1 } } },
                    mid: { name: 'color/mid', resolvedType: 'COLOR', valuesByMode: alias('base') },
                    top: { name: 'color/top', resolvedType: 'COLOR', valuesByMode: alias('mid') },
                    remote: { name: 'color/remote', resolvedType: 'COLOR', valuesByMode: alias('missing') },
                    loopA: { name: 'color/loop-a', resolvedType: 'COLOR', valuesByMode: alias('loopB') },
                    loopB: { name: 'color/loop-b', resolvedType: 'COLOR', valuesByMode: alias('loopA') }
                }
            }
        }));
        await syncFigmaTokens('key', 'token', output);
        const blue = { value: '#0000ff', type: 'color' };
        expect(JSON.parse(fs.readFileSync(output, 'utf-8'))).toEqual({ color: { base: blue, mid: blue, top: blue } });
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
