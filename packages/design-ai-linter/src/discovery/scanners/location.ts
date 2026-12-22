import { SourceLocation } from '../../analysis/schema';

/** 文字位置を1始まりの行・列に変換する関数を作る */
export function createLocator(path: string, content: string): (offset: number) => SourceLocation {
    const lineStarts = [0];
    for (let i = content.indexOf('\n'); i !== -1; i = content.indexOf('\n', i + 1)) lineStarts.push(i + 1);

    return offset => {
        let low = 0;
        let high = lineStarts.length - 1;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (lineStarts[middle] <= offset) low = middle;
            else high = middle - 1;
        }
        return { path, line: low + 1, column: offset - lineStarts[low] + 1 };
    };
}
