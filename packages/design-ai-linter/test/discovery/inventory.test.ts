import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AnalysisResult, ComponentObservation } from '../../src/analysis/schema';
import { discover } from '../../src/discovery/discover';
import { findSimilarComponents } from '../../src/discovery/scanners/componentGraph';

let result: AnalysisResult;

beforeAll(async () => {
    result = await discover({ project: path.resolve(__dirname, '../fixtures/inventory-app'), toolVersion: 'test' });
});

/** "行 種類 分類 プロパティ 変数名 値" の形で、1ファイル分の観測を並べる */
const tokens = (file: string) => result.inventory.tokens!.filter(token => token.location.path === file)
    .map(({ location, kind, category, property, name, value, inFallback }) =>
        [location.line, kind, category, property, name, value, inFallback ? '(fallback)' : null].filter(part => part !== null).join(' '));
const unresolved = (file: string) => result.unresolved.filter(item => item.location.path === file)
    .map(item => `${item.location.line} ${item.code}`);
const component = (id: string) => result.inventory.components!.find(item => item.id === id)!;

describe('スタイルの抽出', () => {
    it('CSS変数の定義を分類する', () => {
        expect(tokens('src/tokens.css')).toEqual([
            '2 definition color --color-primary #1A73E8',
            '3 definition spacing --space-md 16px',
            '4 definition radius --radius-md 8px',
            '5 definition shadow --shadow-card 0 1px 2px rgb(0 0 0 / 20%)'
        ]);
    });

    it('用途・同値の生の値・変数参照を区別し、コメントや文字列を拾わない', () => {
        expect(tokens('src/page.css')).toEqual([
            '3 literal color color #1a73e8',
            '3 literal spacing padding 16px',
            '3 literal typography font-size 16px',
            '4 reference color color --color-primary',
            '4 reference spacing padding --space-md',
            '4 literal spacing padding 13px',
            '4 reference radius border-radius --radius-md',
            '5 literal color color rgb(9 9 9 / 50%)',
            '5 literal color background-color #12345678',
            '5 literal color border red',
            '6 reference color color --missing',
            '6 literal color color #ff0000 (fallback)',
            '7 reference shadow box-shadow --shadow-card',
            '7 literal shadow text-shadow 0 1px var(--color-primary)',
            '7 reference shadow text-shadow --color-primary',
            '11 literal spacing margin 4px',
            '12 literal spacing margin 6px'
        ]);
    });

    it('値そのものの行と列を指す', () => {
        const padding = result.inventory.tokens!.find(token => token.value === '13px')!;
        expect(padding.location).toEqual({ path: 'src/page.css', line: 4, column: 64 });
    });

    it('解析範囲に定義がない変数を未解決にする', () => {
        expect(result.unresolved.filter(item => item.code === 'undefined-variable').map(item => item.detail))
            .toEqual(['--missing の定義が解析範囲に見つかりません']);
    });

    it('SCSSの変数を扱い、計算やmixinは未解決に残す', () => {
        expect(tokens('src/theme.scss')).toEqual([
            '1 definition spacing $gap 24px',
            '4 reference spacing gap $gap',
            '6 reference spacing margin $gap',
            '7 literal typography font-size 18px',
            '9 literal color color tomato'
        ]);
        expect(unresolved('src/theme.scss')).toEqual([
            '5 dynamic-value', '6 unsupported-function', '8 sass-mixin', '11 dynamic-value'
        ]);
    });

    it('JSXのstyleを抽出し、動的な値を未解決に残す', () => {
        expect(tokens('src/ui/Card.tsx')).toEqual([
            '3 literal spacing padding 16px',
            '3 literal radius border-radius 8px',
            '3 literal typography line-height 1.5',
            '6 literal color color #1a73e8',
            '6 literal spacing margin-top -4px'
        ]);
        expect(tokens('src/App.tsx')).toEqual([
            '22 literal spacing padding 10px',
            '22 literal spacing padding 12px',
            '23 definition other --local 4px',
            '23 reference spacing gap --local'
        ]);
        expect(tokens('src/ui/Button.tsx')).toEqual([]);
    });

    it('構文エラーは失敗、未対応の形式は未解決として残す', () => {
        expect(result.failures.map(item => [item.path, item.code])).toEqual([
            ['src/Broken.tsx', 'parse-error'], ['src/broken.css', 'parse-error']
        ]);
        expect(unresolved('src/old.less')).toEqual(['1 unsupported-language']);
    });
});

describe('コンポーネントの抽出', () => {
    it('宣言・公開名・propsを読み取る', () => {
        expect(result.inventory.components!.map(item => [item.id, item.exports])).toEqual([
            ['src/App.tsx#App', ['default']],
            ['src/Settings.tsx#Settings', ['default']],
            ['src/legacy/Button.tsx#Button', ['Button']],
            ['src/ui/Button.tsx#ButtonImpl', ['Button']],
            ['src/ui/Button.tsx#Icon', ['Icon']],
            ['src/ui/Card.tsx#Card', ['default']]
        ]);
        expect(component('src/ui/Button.tsx#ButtonImpl')).toMatchObject({
            propsResolved: true,
            props: [
                { name: 'variant', required: true }, { name: 'label', required: true },
                { name: 'children', required: false }, { name: 'size', required: false }
            ]
        });
        expect(component('src/Settings.tsx#Settings').props).toEqual([{ name: 'tab', required: true }]);
    });

    it('型を解決できない場合は、受け取っているpropsと漏れの可能性を示す', () => {
        expect(component('src/ui/Card.tsx#Card')).toMatchObject({
            propsResolved: false,
            props: [{ name: 'title', required: null }, { name: 'children', required: null }]
        });
    });

    it('別名・バレル・名前空間・lazyをたどって使用箇所を結び付ける', () => {
        expect(component('src/App.tsx#App').dependencies).toEqual([
            'src/Settings.tsx#Settings', 'src/ui/Button.tsx#ButtonImpl', 'src/ui/Button.tsx#Icon', 'src/ui/Card.tsx#Card'
        ]);
        expect(component('src/ui/Button.tsx#ButtonImpl').usages).toEqual([{
            location: { path: 'src/App.tsx', line: 15, column: 9 },
            renderedBy: 'src/App.tsx#App', jsxParent: 'Card', props: ['variant', 'label'], hasSpread: true
        }]);
        expect(component('src/ui/Button.tsx#Icon').usages[0].jsxParent).toBe('Card');
        expect(component('src/legacy/Button.tsx#Button').usages).toEqual([]);
    });

    it('外部のコンポーネントを分け、Reactの組み込みは数えない', () => {
        expect(result.inventory.externalComponents!.map(item => [item.module, item.name, item.usages.length]))
            .toEqual([['@vendor/ui', 'Dialog.Title', 1]]);
    });

    it('動的なクラス・スタイル・タグと、解決できない別名を未解決に残す', () => {
        expect(unresolved('src/App.tsx')).toEqual([
            '5 unresolved-import', '21 dynamic-component',
            '22 dynamic-class', '22 dynamic-style', '22 dynamic-style', '24 utility-class'
        ]);
        expect(unresolved('src/ui/Button.tsx')).toEqual(['9 dynamic-class']);
    });

    it('似たコンポーネントは候補として示すだけで、統合しない', () => {
        expect(result.inventory.similarComponents).toEqual([{
            status: 'candidate',
            components: ['src/legacy/Button.tsx#Button', 'src/ui/Button.tsx#ButtonImpl'],
            reasons: ['same-name', 'similar-props']
        }]);
        expect(result.statistics.components).toBe(6);
    });

    it('似たコンポーネントが多くても、組ではなく1つのグループにまとめる', () => {
        const icons = Array.from({ length: 300 }, (_, i): ComponentObservation => ({
            id: `src/icons.tsx#Icon${i}`, name: `Icon${i}`, exports: [`Icon${i}`], propsResolved: true, dependencies: [], usages: [],
            props: [{ name: 'size', required: false }, { name: 'color', required: false }],
            location: { path: 'src/icons.tsx', line: i + 1, column: 1 }
        }));
        const groups = findSimilarComponents(icons);
        expect(groups).toHaveLength(1);
        expect(groups[0].components).toHaveLength(300);
    });

    it('CSS-in-JSとstyle要素を未解析として記録し、SVGの色を抽出する', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dslint-css-in-js-'));
        try {
            fs.writeFileSync(path.join(dir, 'a.tsx'), [
                "import { Box } from '@mui/material';",
                "import { styled, createTheme, useTheme } from '@mui/material/styles';",
                "import emotion from '@emotion/styled';",
                'const Root = styled("div")(({ theme }) => ({ padding: theme.spacing(8) }));',
                'const theme = createTheme({ palette: {} });',
                'const Title = emotion.h1`color: red;`;',
                'const list = [1].map(n => ({ n }));',
                'export const A = ({ c }) => <Box sx={{ p: 1 }}>',
                '<style>{`p { color: red }`}</style>',
                '<svg fill="none" stroke="#3f3d56"><path fill={c} /><stop stopColor="currentColor" /></svg>',
                '<Icon fill="#fff" /></Box>;'
            ].join('\n'));
            fs.writeFileSync(path.join(dir, 'a.css'), '@import "tailwindcss";');
            const result = await discover({ project: dir, toolVersion: '0' });
            expect(result.unresolved.filter(({ code }) => /style|css/.test(code)).map(({ code, location }) => `${location.line} ${code}`)).toEqual([
                '4 css-in-js', '5 css-in-js', '6 css-in-js', '8 css-in-js', '9 css-in-js', '10 dynamic-style'
            ]);
            expect(result.inventory.tokens!.map(({ property, value, location }) => [property, value, location.line, location.column])).toEqual([['stroke', '#3f3d56', 10, 26]]);
            expect(result.warnings.map(({ code }) => code)).toContain('tailwind-not-analyzed');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
