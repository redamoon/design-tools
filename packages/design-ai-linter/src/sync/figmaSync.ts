import fs from 'fs/promises';

// --- Types ---

// Variables API (Enterprise)
type FigmaColor = { r: number; g: number; b: number; a?: number };
type FigmaVariableAlias = { type: 'VARIABLE_ALIAS'; id: string };
type FigmaVariableValue = string | number | boolean | FigmaColor;

type FigmaVariable = {
    id: string;
    name: string;
    key: string;
    variableCollectionId: string;
    resolvedType: 'COLOR' | 'FLOAT' | 'STRING' | 'BOOLEAN';
    valuesByMode: { [modeId: string]: FigmaVariableValue | FigmaVariableAlias };
};

type FigmaVariablesResponse = {
    status: number;
    error: boolean;
    meta: {
        variables: { [id: string]: FigmaVariable };
        variableCollections: { [id: string]: unknown };
    };
};

// Styles API (Standard/Pro)
type FigmaStyle = {
    key: string;
    file_key: string;
    node_id: string;
    style_type: 'FILL' | 'TEXT' | 'EFFECT' | 'GRID';
    thumbnail_url: string;
    name: string;
    description: string;
};

type FigmaStylesResponse = {
    status: number;
    error: boolean;
    meta: {
        styles: FigmaStyle[];
    };
};

// Nodes API
type FigmaNodeResponse = {
    nodes: {
        [nodeId: string]: {
            document: {
                id: string;
                name: string;
                type: string;
                fills?: { type: string; color?: { r: number; g: number; b: number; a: number }; opacity?: number }[];
                style?: {
                    fontFamily: string;
                    fontWeight: number;
                    fontSize: number;
                    lineHeightPx: number;
                };
                // Add other properties as needed
            };
        };
    };
};

// Output (tokens.json)
type TokenValue = FigmaVariableValue | { fontFamily: string; fontSize: number; fontWeight: number };
type TokenTree = { [key: string]: TokenTree | TokenValue };

// --- Main Sync Function ---

export async function syncFigmaTokens(fileKey: string, personalAccessToken: string, outputPath: string) {
    console.log(`🔄 Figmaファイルからトークンを同期中: ${fileKey}...`);

    let tokens: TokenTree;
    let source: string;

    try {
        // Attempt 1: Try Variables API (Enterprise)
        console.log('👉 ローカル変数（Enterprise機能）の取得を試行中...');
        tokens = await trySyncVariables(fileKey, personalAccessToken);
        source = 'Variables';
        console.log('✅ 変数の取得に成功しました。');
    } catch (error: unknown) {
        const message = errorMessage(error);
        // Check for 403 (Forbidden) or 404 (Not Found) which implies plan restriction or no variables
        if (message.includes('403') || message.includes('404')) {
            console.warn(`⚠️  変数APIが失敗しました（${message}）。スタイルAPIにフォールバックします...`);
            
            // Attempt 2: Fallback to Styles API (Pro/Standard)
            try {
                tokens = await syncStyles(fileKey, personalAccessToken);
                source = 'Styles';
                console.log('✅ スタイルの取得に成功しました。');
            } catch (styleError: unknown) {
                console.error('❌ スタイルの取得中にエラーが発生しました:', errorMessage(styleError));
                throw new Error('変数APIとスタイルAPIの両方からの同期に失敗しました。', { cause: styleError });
            }
        } else {
            // If it's another error (e.g. network), rethrow
            throw error;
        }
    }

    const outputContent = JSON.stringify(tokens, null, 2);
    await fs.writeFile(outputPath, outputContent);
    console.log(`💾 ${source}トークンを ${outputPath} に保存しました`);
}

// --- Strategies ---

async function trySyncVariables(fileKey: string, token: string): Promise<TokenTree> {
    const response = await fetch(`https://api.figma.com/v1/files/${fileKey}/variables/local`, {
        headers: { 'X-Figma-Token': token }
    });

    if (!response.ok) {
        throw new Error(`${response.status} ${response.statusText}`);
    }

    const data = await response.json() as FigmaVariablesResponse;
    if (data.error) throw new Error(JSON.stringify(data));

    const tokens: TokenTree = {};
    for (const v of Object.values(data.meta.variables)) {
        const name = v.name.replace(/\//g, '.');
        let value = resolveVariableValue(v, data.meta.variables);

        if (value === undefined) {
            console.warn(`⚠️  変数 ${v.name} の値を解決できないためスキップします。`);
            continue;
        }

        if (v.resolvedType === 'COLOR' && typeof value === 'object') {
            value = rgbaToHex(value.r, value.g, value.b, value.a ?? 1);
        }

        setDeep(tokens, name.split('.'), { value, type: v.resolvedType.toLowerCase() });
    }
    return tokens;
}

/**
 * 変数の先頭モードの値を返す。他の変数への参照（VARIABLE_ALIAS）は参照先までたどる。
 * 参照先が見つからない場合や循環している場合はundefinedを返す。
 */
function resolveVariableValue(variable: FigmaVariable, variables: { [id: string]: FigmaVariable }): FigmaVariableValue | undefined {
    const visited = new Set<string>();
    let current: FigmaVariable | undefined = variable;

    while (current) {
        const value: FigmaVariableValue | FigmaVariableAlias | undefined = Object.values(current.valuesByMode)[0];
        if (typeof value !== 'object' || value === null || !('type' in value)) return value ?? undefined;
        if (visited.has(value.id)) return undefined;
        visited.add(value.id);
        current = variables[value.id];
    }

    return undefined;
}

async function syncStyles(fileKey: string, token: string): Promise<TokenTree> {
    // 1. Get Styles list
    const stylesResp = await fetch(`https://api.figma.com/v1/files/${fileKey}/styles`, {
        headers: { 'X-Figma-Token': token }
    });

    if (!stylesResp.ok) throw new Error(`Styles API: ${stylesResp.status} ${stylesResp.statusText}`);
    
    const stylesData = await stylesResp.json() as FigmaStylesResponse;
    if (stylesData.error || !stylesData.meta?.styles) throw new Error('Invalid Styles response');

    const styles = stylesData.meta.styles;
    if (styles.length === 0) return {};

    console.log(`${styles.length}個のスタイルが見つかりました。詳細を取得中...`);

    // 2. Get Node details for each style to find the actual value
    // Figma allows up to ~100-200 ids per request, but let's chunk safely if needed. 
    // For now, assuming reasonable size.
    const nodeIds = styles.map(s => s.node_id).join(',');
    const nodesResp = await fetch(`https://api.figma.com/v1/files/${fileKey}/nodes?ids=${nodeIds}`, {
        headers: { 'X-Figma-Token': token }
    });

    if (!nodesResp.ok) throw new Error(`Nodes API: ${nodesResp.status} ${nodesResp.statusText}`);

    const nodesData = await nodesResp.json() as FigmaNodeResponse;
    const nodes = nodesData.nodes;

    const tokens: TokenTree = {};

    for (const style of styles) {
        const node = nodes[style.node_id]?.document;
        if (!node) continue;

        const name = style.name.replace(/\//g, '.');
        let value: TokenValue | null = null;
        let type = style.style_type.toLowerCase();

        if (style.style_type === 'FILL') {
            // Find the first solid color fill
            const fill = node.fills?.find(f => f.type === 'SOLID' && f.color);
            if (fill && fill.color) {
                value = rgbaToHex(fill.color.r, fill.color.g, fill.color.b, (fill.color.a ?? 1) * (fill.opacity ?? 1));
                type = 'color';
            }
        } else if (style.style_type === 'TEXT') {
            // Simplify text style to just font family/size for this demo
            if (node.style) {
                value = {
                    fontFamily: node.style.fontFamily,
                    fontSize: node.style.fontSize,
                    fontWeight: node.style.fontWeight
                };
                type = 'typography';
            }
        }

        if (value) {
            setDeep(tokens, name.split('.'), { value, type });
        }
    }

    return tokens;
}

// --- Helpers ---

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function setDeep(obj: TokenTree, path: string[], value: TokenTree) {
    let current = obj;
    for (let i = 0; i < path.length; i++) {
        const key = path[i];
        if (i === path.length - 1) {
            current[key] = value;
        } else {
            current[key] = current[key] || {};
            current = current[key] as TokenTree;
        }
    }
}

function rgbaToHex(r: number, g: number, b: number, a: number) {
    const toHex = (n: number) => Math.round(n * 255).toString(16).padStart(2, '0');
    const hex = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    return a < 1 ? `${hex}${Math.round(a * 255).toString(16).padStart(2, '0')}` : hex;
}
