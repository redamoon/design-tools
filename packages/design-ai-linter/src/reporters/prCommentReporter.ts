import { describeUnevaluated, type UnevaluatedRule } from '../engine/ruleStatus';
import { Diagnostic } from '../types';

export function generatePRCommentReport(diagnostics: Diagnostic[], unevaluated: UnevaluatedRule[] = []): string {
    const notice = describeUnevaluated(unevaluated);
    const footer = notice
        ? `\n\n${notice.hasFailure ? '⚠️ **評価できなかったAIルールがあります。** 指摘がなくても、問題なしとは限りません。' : 'ℹ️ 実行していないAIルールがあります。'}\n\n${notice.lines.map(line => `- ${line}`).join('\n')}`
        : '';
    if (diagnostics.length === 0) {
        return `### 🎨 AI Design Lint 結果\n\n${notice?.hasFailure ? '評価できた範囲では、問題は見つかりませんでした。' : '✔ 問題は見つかりませんでした。'}${footer}`;
    }

    const errors = diagnostics.filter(d => d.severity === 'error');
    const warnings = diagnostics.filter(d => d.severity === 'warn');
    const info = diagnostics.filter(d => d.severity === 'info');

    let report = '### 🎨 AI Design Lint 結果\n\n';
    
    if (errors.length > 0) {
        report += `❌ **エラー**: ${errors.length}件\n`;
    }
    if (warnings.length > 0) {
        report += `⚠️ **警告**: ${warnings.length}件\n`;
    }
    if (info.length > 0) {
        report += `ℹ️ **情報**: ${info.length}件\n`;
    }
    
    report += '\n---\n\n';

    // Group by file
    const byFile = new Map<string, Diagnostic[]>();
    for (const diag of diagnostics) {
        const file = diag.file || 'Unknown';
        if (!byFile.has(file)) {
            byFile.set(file, []);
        }
        byFile.get(file)!.push(diag);
    }

    for (const [file, fileDiags] of byFile.entries()) {
        report += `#### 📄 ${file}\n\n`;
        
        for (const diag of fileDiags) {
            const severityIcon = diag.severity === 'error' ? '❌' : diag.severity === 'warn' ? '⚠️' : 'ℹ️';
            const lineInfo = diag.line !== null && diag.line !== undefined ? ` (line ${diag.line})` : '';
            
            report += `${severityIcon} **${diag.ruleId}**${lineInfo}\n\n`;
            
            if (diag.problem) {
                report += `- **問題**: ${diag.problem}\n`;
            }
            if (diag.reason) {
                report += `- **理由**: ${diag.reason}\n`;
            }
            if (diag.suggestedToken) {
                report += `- **推奨トークン**: \`${diag.suggestedToken}\`\n`;
            }
            if (diag.fixedCode) {
                report += `- **修正案**:\n`;
                report += `\`\`\`\n${diag.fixedCode}\n\`\`\`\n`;
            }
            if (diag.impact) {
                report += `- **影響度**: ${diag.impact}\n`;
            }
            if (diag.suggestion) {
                report += `- **提案**: ${diag.suggestion}\n`;
            }
            
            report += '\n';
        }
    }

    return footer ? report.trimEnd() + footer : report;
}

