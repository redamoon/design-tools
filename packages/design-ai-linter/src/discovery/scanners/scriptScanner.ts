import ts from 'typescript';
import { Failure, TokenObservation, Unresolved } from '../../analysis/schema';
import { SourceFile } from '../collectFiles';
import { analyzeValue, categoryOfDefinition } from './cssValue';
import { createLocator } from './location';

export type ImportBinding = { module: string; imported: string; offset: number };
export type LocalComponent = {
    name: string;
    offset: number;
    props: Array<{ name: string; required: boolean | null }>;
    propsResolved: boolean;
};
export type RawUsage = {
    tag: string;
    offset: number;
    renderedBy: string | null;
    jsxParent: string | null;
    props: string[];
    hasSpread: boolean;
};
/** nameがnullの再exportは"export * from" */
export type ReExport = { name: string | null; module: string; imported: string };

export type ScriptScan = {
    file: SourceFile;
    locate: ReturnType<typeof createLocator>;
    tokens: TokenObservation[];
    unresolved: Unresolved[];
    failures: Failure[];
    imports: Map<string, ImportBinding>;
    components: LocalComponent[];
    /** 公開名 → ファイル内の名前 */
    exports: Map<string, string>;
    reExports: ReExport[];
    usages: RawUsage[];
};

const UNITLESS = new Set(['line-height', 'font-weight', 'opacity', 'z-index', 'flex', 'flex-grow', 'flex-shrink', 'order', 'zoom',
    'animation-iteration-count', 'aspect-ratio', 'column-count', 'columns', 'fill-opacity', 'stroke-opacity', 'grid-row', 'grid-column', 'scale']);
const CLASS_HELPERS = new Set(['clsx', 'cx', 'cn', 'classnames', 'classNames', 'twMerge']);
/** 値がそのまま描画に使われるSVGの属性 */
const SVG_STYLE_ATTRIBUTES = new Set(['fill', 'stroke', 'stopColor', 'floodColor', 'lightingColor']);
const CSS_IN_JS_MODULE = /^(?:styled-components|@emotion\/|@linaria\/|styled-jsx|@vanilla-extract\/|@stitches\/|@stylexjs\/)/;
const MUI_MODULE = /^(?:@mui|@material-ui)\//;
const MUI_STYLE_FUNCTIONS = new Set(['styled', 'css', 'keyframes', 'makeStyles', 'withStyles', 'createStyles', 'createTheme', 'createMuiTheme', 'extendTheme']);
const CSS_MODULE = /\.module\.(?:css|scss|sass|less)$/;

const kebab = (name: string) => name.startsWith('--') ? name : name.replace(/^ms(?=[A-Z])/, '-ms').replace(/[A-Z]/g, c => `-${c.toLowerCase()}`);
const isComponentName = (name: string) => /^[A-Z]/.test(name);

function scriptKind(path: string): ts.ScriptKind {
    if (path.endsWith('.tsx')) return ts.ScriptKind.TSX;
    if (/\.[mc]?ts$/.test(path)) return ts.ScriptKind.TS;
    return ts.ScriptKind.JSX;
}

/** 括弧・as・satisfies・!を取り除く */
function unwrap(node: ts.Expression): ts.Expression {
    let current = node;
    while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current)) {
        current = current.expression;
    }
    return current;
}

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) =>
    ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some(modifier => modifier.kind === kind) ?? false);

function containsJsx(node: ts.Node): boolean {
    let found = false;
    const visit = (child: ts.Node): void => {
        if (found) return;
        if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child)) found = true;
        else ts.forEachChild(child, visit);
    };
    visit(node);
    return found;
}

export function scanScript(file: SourceFile): ScriptScan {
    const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, scriptKind(file.path));
    const locate = createLocator(file.path, file.content);
    const result: ScriptScan = {
        file, locate, tokens: [], unresolved: [], failures: [], imports: new Map(), components: [], exports: new Map(), reExports: [], usages: []
    };

    const [syntaxError] = (source as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics ?? [];
    if (syntaxError) {
        const { line, column } = locate(syntaxError.start ?? 0);
        const reason = ts.flattenDiagnosticMessageText(syntaxError.messageText, ' ');
        result.failures.push({ path: file.path, code: 'parse-error', detail: `${line}:${column} ${reason}` });
        return result;
    }

    const report = (code: string, detail: string, node: ts.Node, property?: string) =>
        result.unresolved.push({ code, detail, ...(property && { property }), location: locate(node.getStart(source)) });

    // --- ファイル直下の宣言 ---

    const constants = new Map<string, ts.Expression>();
    const types = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
    const componentNodes = new Map<ts.Node, string>();

    /** 型から propsを読み取る。同じファイル内で解決できない場合はnull */
    function readPropsType(type: ts.TypeNode, seen = new Set<string>()): { props: LocalComponent['props']; resolved: boolean } {
        const merge = (parts: Array<{ props: LocalComponent['props']; resolved: boolean }>) => ({
            props: parts.flatMap(part => part.props), resolved: parts.every(part => part.resolved)
        });
        const members = (list: ts.NodeArray<ts.TypeElement>) => ({
            props: list.flatMap(member => member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))
                ? [{ name: member.name.text, required: !member.questionToken }] : []),
            resolved: !list.some(member => ts.isIndexSignatureDeclaration(member))
        });

        if (ts.isParenthesizedTypeNode(type)) return readPropsType(type.type, seen);
        if (ts.isTypeLiteralNode(type)) return members(type.members);
        if (ts.isIntersectionTypeNode(type)) return merge(type.types.map(part => readPropsType(part, seen)));
        if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
            const name = type.typeName.text;
            if (['PropsWithChildren', 'Readonly'].includes(name) && type.typeArguments?.length === 1) return readPropsType(type.typeArguments[0], seen);
            const declaration = types.get(name);
            if (!declaration || seen.has(name)) return { props: [], resolved: false };
            const next = new Set(seen).add(name);
            if (ts.isTypeAliasDeclaration(declaration)) return readPropsType(declaration.type, next);
            const parents = (declaration.heritageClauses ?? []).flatMap(clause => clause.types).map(parent =>
                ts.isIdentifier(parent.expression) && !parent.typeArguments
                    ? readPropsType(ts.factory.createTypeReferenceNode(parent.expression.text), next)
                    : { props: [], resolved: false });
            return merge([members(declaration.members), ...parents]);
        }
        return { props: [], resolved: false };
    }

    function addComponent(name: string, nameNode: ts.Node, body: ts.Node, propsType?: ts.TypeNode): void {
        const fn = ts.isFunctionLike(body) ? body as ts.FunctionLikeDeclaration : undefined;
        const parameter = fn?.parameters[0];
        const type = propsType ?? parameter?.type;
        const known = type ? readPropsType(type) : { props: [], resolved: fn !== undefined && !parameter };
        const props = new Map(known.props.map(prop => [prop.name, prop]));

        // 型を読み切れない場合は、分割代入で受け取っている名前を補う
        if (parameter && ts.isObjectBindingPattern(parameter.name)) {
            for (const element of parameter.name.elements) {
                if (element.dotDotDotToken) continue;
                const key = element.propertyName ?? element.name;
                if (ts.isIdentifier(key) && !props.has(key.text)) props.set(key.text, { name: key.text, required: null });
            }
        }
        componentNodes.set(body, name);
        result.components.push({ name, offset: nameNode.getStart(source), props: [...props.values()], propsResolved: known.resolved });
    }

    /** memo / forwardRefなどの包みを外して、コンポーネントの本体と型引数を返す */
    function componentBody(expression: ts.Expression): { body: ts.Node; propsType?: ts.TypeNode } | null {
        const node = unwrap(expression);
        if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && containsJsx(node)) return { body: node };
        if (ts.isCallExpression(node) && node.arguments.length > 0) {
            const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(source);
            if (callee !== 'memo' && callee !== 'forwardRef') return null;
            const inner = componentBody(node.arguments[0]);
            const propsType = callee === 'forwardRef' ? node.typeArguments?.[1] : node.typeArguments?.[0];
            return inner && { body: inner.body, propsType: inner.propsType ?? propsType };
        }
        return null;
    }

    for (const statement of source.statements) {
        if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) types.set(statement.name.text, statement);
    }

    const exportNames = (statement: ts.Statement, name: string) => {
        if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) return;
        result.exports.set(hasModifier(statement, ts.SyntaxKind.DefaultKeyword) ? 'default' : name, name);
    };

    for (const statement of source.statements) {
        if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
            const module = statement.moduleSpecifier.text;
            const clause = statement.importClause;
            const bind = (local: ts.Identifier, imported: string) =>
                result.imports.set(local.text, { module, imported, offset: statement.getStart(source) });
            if (clause?.name) bind(clause.name, 'default');
            if (clause?.namedBindings) {
                if (ts.isNamespaceImport(clause.namedBindings)) bind(clause.namedBindings.name, '*');
                else clause.namedBindings.elements.forEach(element => bind(element.name, (element.propertyName ?? element.name).text));
            }
        } else if (ts.isExportDeclaration(statement)) {
            const module = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : null;
            if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
                for (const element of statement.exportClause.elements) {
                    const imported = (element.propertyName ?? element.name).text;
                    if (module) result.reExports.push({ name: element.name.text, module, imported });
                    else result.exports.set(element.name.text, imported);
                }
            } else if (module && !statement.exportClause) {
                result.reExports.push({ name: null, module, imported: '*' });
            }
        } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
            const expression = unwrap(statement.expression);
            if (ts.isIdentifier(expression)) result.exports.set('default', expression.text);
            else {
                const component = componentBody(expression);
                if (component) {
                    addComponent('default', statement, component.body, component.propsType);
                    result.exports.set('default', 'default');
                } else if (ts.isCallExpression(expression)) {
                    // export default memo(Button) など、名前付きのコンポーネントを包むもの
                    const wrapped = expression.arguments.find(argument => ts.isIdentifier(argument));
                    if (wrapped && ts.isIdentifier(wrapped)) result.exports.set('default', wrapped.text);
                }
            }
        } else if (ts.isFunctionDeclaration(statement)) {
            const name = statement.name?.text ?? 'default';
            if ((isComponentName(name) || !statement.name) && containsJsx(statement)) addComponent(name, statement.name ?? statement, statement);
            exportNames(statement, name);
        } else if (ts.isClassDeclaration(statement)) {
            const name = statement.name?.text ?? 'default';
            const parent = statement.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
            if (parent && /^(?:React\.)?(?:Pure)?Component$/.test(parent.expression.getText(source))) {
                addComponent(name, statement.name ?? statement, statement, parent.typeArguments?.[0]);
            }
            exportNames(statement, name);
        } else if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
                if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
                const name = declaration.name.text;
                constants.set(name, declaration.initializer);
                exportNames(statement, name);
                if (!isComponentName(name)) continue;

                const component = componentBody(declaration.initializer);
                if (component) {
                    const type = declaration.type;
                    const typeName = type && ts.isTypeReferenceNode(type) ? type.typeName.getText(source) : '';
                    const annotated = type && ts.isTypeReferenceNode(type) && /^(?:React\.)?(?:FC|FunctionComponent|VFC)$/.test(typeName)
                        ? type.typeArguments?.[0] : undefined;
                    addComponent(name, declaration.name, component.body, component.propsType ?? annotated);
                } else {
                    bindWrappedComponent(name, unwrap(declaration.initializer));
                }
            }
        }
    }

    /** const X = lazy(() => import('./X')) と const X = memo(Y) を、参照先への別名として扱う */
    function bindWrappedComponent(name: string, initializer: ts.Expression): void {
        if (!ts.isCallExpression(initializer)) return;
        const callee = initializer.expression.getText(source).replace(/^React\./, '');
        const argument = initializer.arguments[0];
        if (callee === 'lazy' && argument && ts.isArrowFunction(argument) && !ts.isBlock(argument.body)) {
            const call = unwrap(argument.body);
            if (ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteralLike(call.arguments[0])) {
                result.imports.set(name, { module: call.arguments[0].text, imported: 'default', offset: initializer.getStart(source) });
            }
        }
    }

    // --- スタイルとJSX ---

    /** 静的に取り得る値を返す。解決できない枝はdynamicに入れる */
    function staticValues(expression: ts.Expression, dynamic: ts.Node[]): Array<{ text: string; numeric: boolean; offset: number; exact: boolean }> {
        const node = unwrap(expression);
        if (ts.isStringLiteralLike(node)) return [{ text: node.text, numeric: false, offset: node.getStart(source) + 1, exact: node.getText(source).slice(1, -1) === node.text }];
        if (ts.isNumericLiteral(node)) return [{ text: node.text, numeric: true, offset: node.getStart(source), exact: false }];
        if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) {
            return [{ text: `-${node.operand.text}`, numeric: true, offset: node.getStart(source), exact: false }];
        }
        if (ts.isConditionalExpression(node)) return [...staticValues(node.whenTrue, dynamic), ...staticValues(node.whenFalse, dynamic)];
        if (node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined')) return [];
        dynamic.push(node);
        return [];
    }

    function scanStyleObject(object: ts.ObjectLiteralExpression): void {
        for (const member of object.properties) {
            const key = member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) ? kebab(member.name.text) : null;
            if (!ts.isPropertyAssignment(member) || !key) {
                report('dynamic-style', key ? `${key}: 値を静的に解決できません` : 'styleの展開または動的なキーを解決できません', member, key ?? undefined);
                continue;
            }
            scanStyleValue(key, member.initializer, member);
        }
    }

    function scanStyleValue(key: string, expression: ts.Expression, owner: ts.Node): void {
        const dynamic: ts.Node[] = [];
        for (const value of staticValues(expression, dynamic)) {
            const text = value.numeric && !UNITLESS.has(key) && !key.startsWith('--') && Number(value.text) !== 0 ? `${value.text}px` : value.text;
            if (key.startsWith('--')) {
                result.tokens.push({
                    status: 'observed', kind: 'definition', category: categoryOfDefinition(key, text), property: null,
                    name: key, value: text, inFallback: false, location: locate(owner.getStart(source))
                });
            }
            const analysis = analyzeValue(key, text, 0);
            const at = (offset: number) => locate(value.exact ? value.offset + offset : value.offset);
            for (const { offset, ...item } of analysis.observations) result.tokens.push({ status: 'observed', ...item, location: at(offset) });
            for (const { offset, ...item } of analysis.unresolved) result.unresolved.push({ ...item, location: at(offset) });
        }
        for (const node of dynamic) report('dynamic-style', `${key}: 値を静的に解決できません`, node, key);
    }

    const scannedObjects = new Set<ts.Node>();
    function scanStyle(expression: ts.Expression): void {
        const node = unwrap(expression);
        let object: ts.Expression | undefined = node;
        if (ts.isIdentifier(node)) object = constants.get(node.text);
        else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
            const parent = constants.get(node.expression.text);
            const literal = parent && unwrap(parent);
            object = literal && ts.isObjectLiteralExpression(literal)
                ? literal.properties.filter(ts.isPropertyAssignment).find(member => member.name.getText(source) === node.name.text)?.initializer
                : undefined;
        }
        object = object && unwrap(object);
        if (!object || !ts.isObjectLiteralExpression(object)) {
            report('dynamic-style', 'styleの値を静的に解決できません', node);
        } else if (!scannedObjects.has(object)) {
            // 複数の要素で共有する定義は、定義箇所で1回だけ数える
            scannedObjects.add(object);
            scanStyleObject(object);
        }
    }

    function scanClassName(expression: ts.Expression): void {
        const node = unwrap(expression);
        if (ts.isStringLiteralLike(node)) {
            const utility = node.text.split(/\s+/).find(name => /\[[^\]]+\]/.test(name));
            if (utility) report('utility-class', `任意値のユーティリティクラスは解析していません: ${utility}`, node);
        } else if (ts.isConditionalExpression(node)) {
            scanClassName(node.whenTrue);
            scanClassName(node.whenFalse);
        } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
            scanClassName(node.right);
        } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && CLASS_HELPERS.has(node.expression.text)) {
            node.arguments.forEach(argument => scanClassName(argument as ts.Expression));
        } else if (ts.isArrayLiteralExpression(node)) {
            node.elements.forEach(scanClassName);
        } else if (ts.isObjectLiteralExpression(node) && node.properties.every(member => member.name && !ts.isComputedPropertyName(member.name))) {
            return;
        } else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && CSS_MODULE.test(result.imports.get(node.expression.text)?.module ?? '')) {
            return;
        } else if (node.kind !== ts.SyntaxKind.NullKeyword && node.kind !== ts.SyntaxKind.FalseKeyword && node.getText(source) !== 'undefined') {
            report('dynamic-class', 'クラス名を静的に解決できません', node);
        }
    }

    function scanElement(element: ts.JsxOpeningLikeElement, renderedBy: string | null, jsxParent: string | null): void {
        const tag = element.tagName.getText(source);
        const props: string[] = [];
        let hasSpread = false;
        if (tag === 'style') report('css-in-js', 'style要素の中は解析していません', element);
        for (const attribute of element.attributes.properties) {
            if (ts.isJsxSpreadAttribute(attribute)) {
                hasSpread = true;
                continue;
            }
            const name = attribute.name.getText(source);
            props.push(name);
            const initializer = attribute.initializer;
            const expression = initializer && (ts.isJsxExpression(initializer) ? initializer.expression : ts.isStringLiteral(initializer) ? initializer : undefined);
            if (!expression) continue;
            if (name === 'style') scanStyle(expression);
            else if (name === 'className' || name === 'class') scanClassName(expression);
            else if (name === 'sx' || (name === 'css' && !ts.isStringLiteral(expression))) report('css-in-js', `${name}属性のスタイルは解析していません`, attribute);
            else if (SVG_STYLE_ATTRIBUTES.has(name) && !isComponentName(tag)) scanStyleValue(kebab(name), expression, attribute);
        }
        if (isComponentName(tag) || tag.includes('.')) {
            result.usages.push({ tag, offset: element.getStart(source), renderedBy, jsxParent, props, hasSpread });
        }
    }

    const isStyledTag = (node: ts.Expression): boolean => {
        let root = node;
        while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root)) root = root.expression;
        const binding = ts.isIdentifier(root) ? result.imports.get(root.text) : undefined;
        if (!binding) return false;
        return CSS_IN_JS_MODULE.test(binding.module) || (MUI_MODULE.test(binding.module) && (MUI_STYLE_FUNCTIONS.has(binding.imported) || binding.module.endsWith('/styled')));
    };

    const visit = (node: ts.Node, renderedBy: string | null, jsxParent: string | null): void => {
        const component = componentNodes.get(node) ?? renderedBy;
        let parent = jsxParent;
        if (ts.isJsxElement(node)) {
            scanElement(node.openingElement, component, jsxParent);
            ts.forEachChild(node.openingElement, child => visit(child, component, null));
            const tag = node.openingElement.tagName.getText(source);
            if (isComponentName(tag) || tag.includes('.')) parent = tag;
            node.children.forEach(child => visit(child, component, parent));
            return;
        }
        if (ts.isJsxSelfClosingElement(node)) {
            scanElement(node, component, jsxParent);
            parent = null;
        } else if (ts.isTaggedTemplateExpression(node) && isStyledTag(node.tag)) {
            report('css-in-js', 'CSS-in-JSのテンプレートは解析していません', node);
        } else if (ts.isCallExpression(node) && isStyledTag(node.expression) && node.arguments.some(argument => ts.isObjectLiteralExpression(argument) || ts.isArrowFunction(argument) || ts.isFunctionExpression(argument))) {
            report('css-in-js', 'CSS-in-JSのオブジェクトは解析していません', node);
        }
        ts.forEachChild(node, child => visit(child, component, parent));
    };
    visit(source, null, null);
    return result;
}
