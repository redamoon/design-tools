import valueParser from 'postcss-value-parser';
import { TokenObservation } from '../../analysis/schema';

export type Category = TokenObservation['category'];

/** ファイル内の位置をoffsetで持つ、解析途中の観測値 */
export type RawObservation = Omit<TokenObservation, 'status' | 'location'> & { offset: number };
export type RawUnresolved = { code: string; detail: string; property: string; offset: number };
export type ValueAnalysis = { observations: RawObservation[]; unresolved: RawUnresolved[] };

const NAMED_COLORS = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown ' +
    'burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
    'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue ' +
    'darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite ' +
    'forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory ' +
    'khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen ' +
    'lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime ' +
    'limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue ' +
    'mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive ' +
    'olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum ' +
    'powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
    'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke ' +
    'yellow yellowgreen').split(' '));

const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'light-dark']);
/** 引数をそのまま調べてよいCSS標準の関数 */
const TRANSPARENT_FUNCTIONS = new Set(['', 'calc', 'min', 'max', 'clamp', 'env', 'linear-gradient', 'radial-gradient', 'conic-gradient',
    'repeating-linear-gradient', 'repeating-radial-gradient', 'repeating-conic-gradient', 'image-set', 'drop-shadow']);

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const DIMENSION = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:[a-z]+|%)$/i;
const SASS_VARIABLE = /^[+-]?(?:[\w-]+\.)?(\$[\w-]+)$/;
const KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer', 'normal', 'none']);

export function categoryOf(property: string): Category {
    const name = property.toLowerCase().replace(/^-(?:webkit|moz|ms|o)-/, '');
    if (/^border(?:-[a-z]+)*-radius$/.test(name)) return 'radius';
    if (name === 'box-shadow' || name === 'text-shadow') return 'shadow';
    if (/^(?:font|font-size|font-family|font-weight|line-height|letter-spacing)$/.test(name)) return 'typography';
    if (/^(?:scroll-)?(?:margin|padding)(?:-[a-z-]+)?$|^(?:grid-)?(?:row-|column-)?gap$/.test(name)) return 'spacing';
    if (/(?:^|-)color$|^(?:background|background-image|border|border-(?:top|right|bottom|left|block|inline)(?:-start|-end)?|outline|fill|stroke|text-decoration|column-rule)$/.test(name)) {
        return 'color';
    }
    return 'other';
}

function isColor(node: valueParser.Node): boolean {
    if (node.type === 'word') return HEX.test(node.value) || NAMED_COLORS.has(node.value.toLowerCase());
    return node.type === 'function' && COLOR_FUNCTIONS.has(node.value.toLowerCase());
}

/** 変数の定義を、値と名前から分類する */
export function categoryOfDefinition(name: string, value: string): Category {
    const nodes = valueParser(value).nodes.filter(node => node.type !== 'space' && node.type !== 'comment');
    if (nodes.length === 1 && isColor(nodes[0])) return 'color';
    const words = name.toLowerCase();
    if (/radius|rounded/.test(words)) return 'radius';
    if (/shadow|elevation/.test(words)) return 'shadow';
    if (/font|line-?height|leading|letter-?spacing|tracking|typography|text-(?:xs|sm|md|base|lg|xl|\d)/.test(words)) return 'typography';
    if (/spac(?:e|ing)|gap|margin|padding|gutter/.test(words)) return 'spacing';
    if (/colou?r/.test(words)) return 'color';
    return 'other';
}

const isIgnorable = (node: valueParser.Node) => node.type === 'space' || node.type === 'comment' || node.type === 'div';
const isReference = (node: valueParser.Node) =>
    (node.type === 'function' && node.value.toLowerCase() === 'var') || (node.type === 'word' && SASS_VARIABLE.test(node.value));

function containsReference(nodes: valueParser.Node[]): boolean {
    let found = false;
    valueParser.walk(nodes, node => {
        if (isReference(node)) found = true;
    });
    return found;
}

/**
 * 1つの宣言の値から、生の値と変数参照を取り出す。
 * 影と文字は複数の値で1つの意味になるため、値全体を1件として扱う。
 */
export function analyzeValue(property: string, value: string, baseOffset: number): ValueAnalysis {
    const isDefinition = property.startsWith('--') || property.startsWith('$');
    const category = isDefinition ? 'other' : categoryOf(property);
    const isWhole = category === 'shadow' || category === 'typography';
    const observations: RawObservation[] = [];
    const unresolved: RawUnresolved[] = [];
    const { nodes } = valueParser(value);

    const literal = (literalCategory: Category, text: string, index: number, inFallback: boolean) => {
        // 定義の中の値はdefinitionとして記録するため、重ねて数えない
        if (isDefinition) return;
        observations.push({ kind: 'literal', category: literalCategory, property, name: null, value: text, inFallback, offset: baseOffset + index });
    };
    const reference = (name: string, index: number, inFallback: boolean) => {
        observations.push({
            kind: 'reference',
            category: isDefinition ? categoryOfDefinition(name, '') : category,
            property, name, value: null, inFallback, offset: baseOffset + index
        });
    };

    const visit = (node: valueParser.Node, inFallback: boolean): void => {
        if (node.type === 'function') {
            const name = node.value.toLowerCase();
            if (name === 'url') return;
            if (name === 'var') {
                const [first, ...rest] = node.nodes.filter(child => child.type !== 'space' && child.type !== 'comment');
                if (first?.type === 'word' && first.value.startsWith('--')) reference(first.value, node.sourceIndex, inFallback);
                else unresolved.push({ code: 'dynamic-value', detail: `${property}: 変数名を解決できません`, property, offset: baseOffset + node.sourceIndex });

                const fallback = rest.slice(1);
                if (isWhole && fallback.length > 0 && !containsReference(fallback)) {
                    const start = node.nodes.indexOf(fallback[0]);
                    literal(category, valueParser.stringify(node.nodes.slice(start)).trim(), fallback[0].sourceIndex, true);
                } else {
                    fallback.forEach(child => visit(child, true));
                }
                return;
            }
            if (COLOR_FUNCTIONS.has(name) && !containsReference(node.nodes)) {
                if (!isWhole) literal('color', valueParser.stringify(node), node.sourceIndex, inFallback);
                return;
            }
            if (!TRANSPARENT_FUNCTIONS.has(name) && !COLOR_FUNCTIONS.has(name) && category !== 'other') {
                unresolved.push({ code: 'unsupported-function', detail: `${property}: ${node.value}()`, property, offset: baseOffset + node.sourceIndex });
            }
            node.nodes.forEach(child => visit(child, inFallback));
            return;
        }
        if (node.type !== 'word') return;

        const sassVariable = SASS_VARIABLE.exec(node.value);
        if (sassVariable) reference(sassVariable[1], node.sourceIndex, inFallback);
        else if (node.value.includes('#{')) {
            unresolved.push({ code: 'dynamic-value', detail: `${property}: Sassの補間を解決できません`, property, offset: baseOffset + node.sourceIndex });
        } else if (isWhole) return;
        else if (HEX.test(node.value) || (category === 'color' && NAMED_COLORS.has(node.value.toLowerCase()))) {
            literal('color', node.value, node.sourceIndex, inFallback);
        } else if ((category === 'spacing' || category === 'radius') && DIMENSION.test(node.value) && parseFloat(node.value) !== 0) {
            literal(category, node.value, node.sourceIndex, inFallback);
        }
    };
    nodes.forEach(node => visit(node, false));

    if (isWhole) {
        const significant = nodes.filter(node => !isIgnorable(node));
        const isKeyword = significant.length === 1 && KEYWORDS.has(significant[0].value.toLowerCase());
        // 影とfontは一部が変数でも、残りが生の値なら全体を生の値として残す
        const allowsMixed = category === 'shadow' || property === 'font';
        const hasLiteral = allowsMixed ? significant.some(node => !isReference(node)) : !containsReference(nodes);
        if (significant.length > 0 && !isKeyword && hasLiteral && !value.includes('#{')) {
            literal(category, value.trim(), significant[0].sourceIndex, false);
        }
    }
    return { observations, unresolved };
}
