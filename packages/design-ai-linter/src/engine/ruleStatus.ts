/** 評価できなかった理由。APIのエラー文は、キーの一部や送信内容を含むことがあるため残さない */
export type UnevaluatedReason =
    | 'no-api-key' | 'no-candidates' | 'load-error'
    | 'quota' | 'auth' | 'model-unavailable' | 'invalid-response' | 'error';

/** 評価できなかった、または結果をすべては確認できなかったAIルール。「指摘0件」と区別するために使う */
export type UnevaluatedRule = {
    ruleId: string;
    /** skipped: 実行していない / failed: 実行に失敗した / partial: 形式が不正な応答から読み取れた分だけを使った */
    status: 'skipped' | 'failed' | 'partial';
    reason: UnevaluatedReason;
};

export const REASON_LABELS: Record<UnevaluatedReason, string> = {
    'no-api-key': 'APIキーがない',
    'no-candidates': '対象のトークンがない',
    'load-error': 'ルールを読み込めない',
    quota: '利用枠またはレート制限を超えた',
    auth: '認証に失敗した',
    'model-unavailable': 'モデルを利用できない',
    'invalid-response': '応答の形式が不正',
    error: '実行中にエラーが発生した'
};

export function classifyError(thrown: unknown): UnevaluatedReason {
    let error = thrown;
    while (error instanceof Error && error.cause !== undefined) error = error.cause;
    const { status, code, name, message } = (error ?? {}) as { status?: unknown; code?: unknown; name?: unknown; message?: unknown };
    const text = [status, code, message ?? error].filter(value => value !== undefined && value !== null).join(' ');
    if (error instanceof SyntaxError || name === 'ZodError' || /空のレスポンス|empty response/i.test(text)) return 'invalid-response';
    if (/\b429\b|quota|rate limit|RESOURCE_EXHAUSTED/i.test(text)) return 'quota';
    if (/\b40[13]\b|api.?key|PERMISSION_DENIED|UNAUTHENTICATED/i.test(text)) return 'auth';
    if (/\b404\b|not.found|not available|invalid_model/i.test(text)) return 'model-unavailable';
    return 'error';
}

/** 表示用の文。すべて評価できていればnull */
export function describeUnevaluated(rules: UnevaluatedRule[]): { hasFailure: boolean; lines: string[] } | null {
    if (rules.length === 0) return null;
    const heading = { failed: '評価不能', partial: '一部のみ確認', skipped: '未実行' };
    return {
        hasFailure: rules.some(({ status }) => status !== 'skipped'),
        lines: rules.map(({ ruleId, status, reason }) => `${ruleId}: ${heading[status]}（${REASON_LABELS[reason]}）`)
    };
}
