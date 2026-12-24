import { Ontology, violatedConstraints } from './ontology';

export type Option = { id: string; description: string };
export type Question = { request: string; instruction: string; options: Option[] };
/** choiceがnullなら「該当なし」 */
export type Answer = { choice: string | null; confidence: number; model: string; usage: { input: number; output: number } };
/** 判定モデルの共通の契約。候補の中から1つ選ぶか、該当なしと答える。失敗は例外にする */
export type Judge = { name: string; decide(question: Question): Promise<Answer> };

export const NONE = 'none';
const NONE_DESCRIPTION = 'どの候補も要求に合わない。別の部品が必要';

export type Decision = {
    status: 'selected' | 'held';
    component: string | null;
    /** heldの理由 */
    reason: 'no-match' | 'low-confidence' | 'judge-error' | 'invalid-answer' | 'constraint' | null;
    detail: string;
    confidence: number | null;
    usage: Answer['usage'];
    latencyMs: number;
};

/** 送信する内容は、要求文と候補の名前・props・（指定時のみ）用途に限る。ソースコードやパスは含めない */
export function buildQuestion(request: string, ontology: Ontology, withOntology: boolean): { question: Question; idOf: Map<string, string> } {
    const purposeOf = new Map(ontology.purposes.map(({ id, label, description }) => [id, `${label}: ${description}`]));
    const idOf = new Map<string, string>();
    const options = ontology.components
        .filter(({ id }) => violatedConstraints(ontology.constraints, id).length === 0)
        .map(({ id, name, props, purposes }) => {
            let option = name;
            for (let n = 2; idOf.has(option) || option === NONE; n++) option = `${name} ${n}`;
            idOf.set(option, id);
            const parts = [`props: ${props.map(prop => prop.name).join(', ') || 'なし'}`];
            if (withOntology && purposes.length > 0) parts.unshift(`用途: ${purposes.map(purpose => purposeOf.get(purpose)).join(' / ')}`);
            return { id: option, description: parts.join('。') };
        });
    return {
        question: {
            request,
            instruction: '`request`の要求を満たすために使う、既存のUI部品を1つ選ぶ。合うものがなければnoneを選ぶ。',
            options: [...options, { id: NONE, description: NONE_DESCRIPTION }]
        },
        idOf
    };
}

/** 判定モデルに尋ね、答えをルール側で検証する。未知・低信頼・障害はすべて保留にする */
export async function selectComponent(judge: Judge, request: string, ontology: Ontology, options: { withOntology: boolean; minConfidence: number }): Promise<Decision> {
    const { question, idOf } = buildQuestion(request, ontology, options.withOntology);
    const start = performance.now();
    let answer: Answer;
    try {
        answer = await judge.decide(question);
    } catch (error) {
        return { status: 'held', component: null, reason: 'judge-error', detail: error instanceof Error ? error.message : String(error), confidence: null, usage: { input: 0, output: 0 }, latencyMs: performance.now() - start };
    }
    const base = { confidence: answer.confidence, usage: answer.usage, latencyMs: performance.now() - start };
    const hold = (reason: Decision['reason'], detail: string): Decision => ({ status: 'held', component: null, reason, detail, ...base });

    if (answer.choice === null) return hold('no-match', '該当する部品がない');
    const component = idOf.get(answer.choice);
    if (!component) return hold('invalid-answer', '候補にない答えが返された');
    if (!(answer.confidence >= options.minConfidence)) return hold('low-confidence', `確信度が${options.minConfidence}未満`);
    const violated = violatedConstraints(ontology.constraints, component);
    if (violated.length > 0) return hold('constraint', violated.map(({ reason }) => reason).join('、'));
    return { status: 'selected', component, reason: null, detail: '', ...base };
}
