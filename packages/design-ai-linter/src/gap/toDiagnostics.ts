import { Diagnostic } from '../types';
import { GapResult } from './schema';

/** 違反を、既存のlintレポートで扱える形式に変換する。違反以外は指摘として扱わない */
export function toDiagnostics(result: GapResult): Diagnostic[] {
    return result.findings.filter(({ verdict }) => verdict === 'fail').map(finding => ({
        ruleId: finding.ruleId,
        message: `${finding.property}: ${finding.actual} ${finding.detail}`,
        severity: finding.severity === 'warning' ? 'warn' : finding.severity ?? 'info',
        file: finding.location?.path,
        line: finding.location?.line,
        problem: `${finding.property}: ${finding.actual}`,
        reason: finding.expected,
        ...(finding.candidates.length > 0 && { suggestion: `同じ値の変数: ${finding.candidates.map(({ name }) => name).join(', ')}` })
    }));
}
