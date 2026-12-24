import OpenAI from 'openai';
import { GoogleGenAI } from '@google/genai';

export type ProviderName = 'openai' | 'gemini';
export type CompletionRequest = { model: string; system: string; prompt: string; json: boolean };
/** 文章を生成するモデルの共通の契約。空の応答と失敗は例外にする */
export type Provider = { name: ProviderName; complete(request: CompletionRequest): Promise<string> };

/** 提供状況は2026-12-25に公式ドキュメントで確認 */
export const DEFAULT_MODELS: Record<ProviderName, string> = {
    openai: 'gpt-6-luna',
    gemini: 'gemini-3.5-flash-lite'
};

const EMPTY_RESPONSE = '空のレスポンスが返されました';

function createOpenAIProvider(apiKey: string): Provider {
    const client = new OpenAI({ apiKey });
    return {
        name: 'openai',
        async complete({ model, system, prompt, json }) {
            const response = await client.chat.completions.create({
                model,
                messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
                ...(json && { response_format: { type: 'json_object' as const } })
            });
            const content = response.choices[0]?.message.content;
            if (!content) throw new Error(EMPTY_RESPONSE);
            return content;
        }
    };
}

function createGeminiProvider(apiKey: string): Provider {
    const client = new GoogleGenAI({ apiKey });
    return {
        name: 'gemini',
        async complete({ model, system, prompt, json }) {
            const response = await client.models.generateContent({
                model,
                contents: [json ? `${system} Do not use markdown code blocks.` : system, prompt]
            });
            // 指示しても、コードブロックで囲んで返すことがある
            const text = (response.text ?? '').replace(json ? /^```json\n/ : /^```\w*\n/, '').replace(/\n```$/, '');
            if (!text) throw new Error(EMPTY_RESPONSE);
            return text;
        }
    };
}

/** 使うサービスとモデルを決める。キーがなければnull */
export function resolveProvider({ apiKey, provider = 'openai', model }: { apiKey?: string; provider?: ProviderName; model?: string }): { provider: Provider; model: string } | null {
    const keys = apiKey ? { [provider]: apiKey } : { openai: process.env.OPENAI_API_KEY, gemini: process.env.GEMINI_API_KEY };
    // 両方のキーがある場合は、指定されたモデルを提供するサービスを使う
    const order: ProviderName[] = model?.startsWith('gemini-') ? ['gemini', 'openai'] : ['openai', 'gemini'];
    const name = order.find(candidate => keys[candidate]);
    if (!name) return null;
    const create = name === 'openai' ? createOpenAIProvider : createGeminiProvider;
    return { provider: create(keys[name]!), model: model ?? DEFAULT_MODELS[name] };
}
