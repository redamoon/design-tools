import { createHash } from 'crypto';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Nodes, RootContent } from 'mdast';
import { RuleSource } from './schema';

export type ParsedSkill = {
    name: string | null;
    version: string | null;
    hash: string;
    rules: RuleSource[];
    /** ルールとして読み取らなかった箇所 */
    skipped: { line: number; section: string; reason: 'not-list' | 'not-rule-section' }[];
};

const RULE_HEADING = /\b(rules?|principles?|guidelines?)\b|ルール|規則|規約|原則|禁止事項/i;

const hashOf = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

function textOf(node: Nodes): string {
    if ('value' in node) return node.value;
    return 'children' in node ? node.children.map(textOf).join('') : '';
}

/** 先頭のメタデータを読み、行番号がずれないように空行へ置き換える */
function splitFrontmatter(content: string) {
    const block = /^---\n[\s\S]*?\n---(?=\n|$)/.exec(content)?.[0] ?? '';
    const field = (key: string) =>
        new RegExp(`^${key}:[ \\t]*(["']?)([^\\s"'|>].*?)\\1[ \\t]*$`, 'm').exec(block)?.[2] ?? null;
    return {
        name: field('name'),
        version: field('version'),
        body: block.replace(/[^\n]/g, '') + content.slice(block.length)
    };
}

/** SKILL.mdから、ルールの見出しの下にある箇条書きを読み取る。文章の解釈や補完はしない */
export function parseSkill(raw: string): ParsedSkill {
    const content = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const { name, version, body } = splitFrontmatter(content);
    const rules: RuleSource[] = [];
    const skipped: ParsedSkill['skipped'] = [];
    let headings: { depth: number; text: string; isTitle: boolean }[] = [];
    let isFirstHeading = true;

    const visit = (node: RootContent) => {
        const line = node.position!.start.line;
        if (node.type === 'heading') {
            headings = headings.filter(heading => heading.depth < node.depth);
            // 文書の題名に"Rules"が含まれていても、全体をルールとはみなさない
            headings.push({ depth: node.depth, text: textOf(node).trim(), isTitle: isFirstHeading && node.depth === 1 });
            isFirstHeading = false;
            return;
        }
        if (['html', 'thematicBreak', 'definition'].includes(node.type)) return;

        const inRules = headings.some(heading => !heading.isTitle && RULE_HEADING.test(heading.text));
        const section = headings.map(heading => heading.text);
        if (node.type !== 'list' || !inRules) {
            if (inRules || node.type === 'list') {
                skipped.push({ line, section: section.at(-1) ?? '', reason: inRules ? 'not-list' : 'not-rule-section' });
            }
            return;
        }
        for (const item of node.children) {
            const { start, end } = item.position!;
            const text = body.slice(start.offset, end.offset)
                .replace(/^([-*+]|\d+[.)])\s*(\[[ xX]\]\s+)?/, '')
                .replace(/\s+/g, ' ')
                .trim();
            if (!text) continue;
            rules.push({ section, startLine: start.line, endLine: end.line, text, hash: hashOf(JSON.stringify([section, text])) });
        }
    };
    fromMarkdown(body).children.forEach(visit);

    return { name, version, hash: hashOf(content), rules, skipped };
}
