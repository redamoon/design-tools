import path from 'path';
import ts from 'typescript';
import type { ComponentObservation } from '../../design-ai-linter/src/analysis/schema';
import { Constraint, violatedConstraints } from './ontology';
import { Anchor, HoldError, Operation } from './patchIr';

type Element = ts.JsxElement | ts.JsxSelfClosingElement;
type Edit = { start: number; end: number; text: string };

/** 通信・データ・認証・権限に関わるファイルは変更しない */
const PROTECTED = /(^|\/)(api|server|db|database|prisma|auth|permissions?|middleware)(\/|\.|$)/i;

const parse = (file: string, content: string) => ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const openingOf = (element: Element) => ts.isJsxElement(element) ? element.openingElement : element;

function collect(root: ts.Node): Element[] {
    const elements: Element[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) elements.push(node);
        ts.forEachChild(node, visit);
    };
    visit(root);
    return elements;
}

/** 直下の文字だけを比べる。子の部品の文字は含めない */
const ownText = (element: Element) => ts.isJsxElement(element)
    ? element.children.filter(ts.isJsxText).map(child => child.text.trim()).filter(Boolean).join(' ') : '';

function find(source: ts.SourceFile, anchor: Anchor): Element {
    const found = collect(source).filter(element => openingOf(element).tagName.getText(source) === anchor.tag
        && (anchor.text === undefined || ownText(element) === anchor.text));
    const label = `<${anchor.tag}>${anchor.text === undefined ? '' : `「${anchor.text}」`}`;
    if (found.length === 0) throw new HoldError('anchor-not-found', `${label} が見つかりません`);
    if (found.length > 1) throw new HoldError('anchor-ambiguous', `${label} が${found.length}件あり、特定できません`);
    return found[0];
}

const isDirectChild = (element: Element) => ts.isJsxElement(element.parent) || ts.isJsxFragment(element.parent);
function enclosingFunction(node: ts.Node): ts.Node | undefined {
    let current = node.parent;
    while (current && !ts.isFunctionLike(current)) current = current.parent;
    return current;
}

function indentAt(content: string, offset: number): string {
    return /^[ \t]*/.exec(content.slice(content.lastIndexOf('\n', offset - 1) + 1))![0];
}

/** 要素だけの行であれば、行ごと取り除く */
function removalOf(content: string, start: number, end: number): Edit {
    const lineStart = content.lastIndexOf('\n', start - 1) + 1;
    const lineEnd = content.indexOf('\n', end);
    const isWholeLine = content.slice(lineStart, start).trim() === '' && lineEnd !== -1 && content.slice(end, lineEnd).trim() === '';
    return isWholeLine ? { start: lineStart, end: lineEnd + 1, text: '' } : { start, end, text: '' };
}

function insertionAt(content: string, anchor: Element, position: 'before' | 'after' | 'first-child' | 'last-child', code: string): Edit {
    const start = anchor.getStart();
    const indent = indentAt(content, start);
    const reindent = (target: string) => code.replace(/\n/g, `\n${target}`);
    if (position === 'before' || position === 'after') {
        if (!isDirectChild(anchor)) throw new HoldError('unsafe-position', '条件付きの表示や繰り返しの中など、前後に要素を追加できない位置です');
        return position === 'before'
            ? { start, end: start, text: `${reindent(indent)}\n${indent}` }
            : { start: anchor.end, end: anchor.end, text: `\n${indent}${reindent(indent)}` };
    }
    if (!ts.isJsxElement(anchor)) throw new HoldError('unsafe-position', '子要素を持てない位置です');
    const inner = `${indent}  `;
    const at = position === 'first-child' ? anchor.openingElement.end : anchor.closingElement.getStart();
    if (position === 'first-child') return { start: at, end: at, text: `\n${inner}${reindent(inner)}` };
    const lineStart = content.lastIndexOf('\n', at - 1) + 1;
    return content.slice(lineStart, at).trim() === ''
        ? { start: lineStart, end: lineStart, text: `${inner}${reindent(inner)}\n` }
        : { start: at, end: at, text: `\n${inner}${reindent(inner)}\n${indent}` };
}

function applyEdits(content: string, edits: Edit[]): string {
    return [...edits].sort((a, b) => b.start - a.start || b.end - a.end)
        .reduce((result, { start, end, text }) => result.slice(0, start) + text + result.slice(end), content);
}

function renderProps(props: Extract<Operation, { op: 'insert' }>['props']): string {
    return Object.entries(props).map(([name, value]) => {
        if ('ref' in value) return ` ${name}={${value.ref}}`;
        const isPlain = typeof value.literal === 'string' && !/["\\\n&{}<>]/.test(value.literal);
        return isPlain ? ` ${name}="${value.literal}"` : ` ${name}={${JSON.stringify(value.literal)}}`;
    }).join('');
}

/** 部品のimportを追加する。同じモジュールからのimportがあれば、そこに加える */
function importEdit(source: ts.SourceFile, file: string, name: string, modulePath: string): Edit | null {
    const target = modulePath.replace(/\.[jt]sx?$/, '').replace(/\/index$/, '');
    const relative = path.posix.relative(path.posix.dirname(file), target);
    const specifier = relative.startsWith('.') ? relative : `./${relative}`;
    const imports = source.statements.filter(ts.isImportDeclaration);
    for (const declaration of imports) {
        const from = (declaration.moduleSpecifier as ts.StringLiteral).text;
        const resolved = from.startsWith('.') ? path.posix.join(path.posix.dirname(file), from).replace(/\.[jt]sx?$/, '').replace(/\/index$/, '') : null;
        const bindings = declaration.importClause?.namedBindings;
        if (resolved !== target || !bindings || !ts.isNamedImports(bindings) || declaration.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
        if (bindings.elements.some(element => element.name.text === name && !element.propertyName)) return null;
        assertFree(source, name);
        const names = [...bindings.elements.map(element => element.getText(source)), name].sort((a, b) => a.localeCompare(b));
        return { start: bindings.getStart(source), end: bindings.end, text: `{ ${names.join(', ')} }` };
    }
    assertFree(source, name);
    const at = imports.at(-1)?.end ?? 0;
    const line = `import { ${name} } from '${specifier}';`;
    return { start: at, end: at, text: at === 0 ? `${line}\n` : `\n${line}` };
}

function assertFree(source: ts.SourceFile, name: string): void {
    let used = false;
    const visit = (node: ts.Node) => {
        if (ts.isIdentifier(node) && node.text === name) used = true;
        ts.forEachChild(node, visit);
    };
    visit(source);
    if (used) throw new HoldError('name-conflict', `${name} という名前が、別の意味で使われています`);
}

/** 画面の構造以外（importとJSX以外のコード、JSXの中の式）を取り出す。変更の前後で一致しなければならない */
function behaviorOf(file: string, content: string) {
    const source = parse(file, content);
    const expressions: string[] = [];
    const printer = ts.createPrinter({ removeComments: false });
    const visit = (node: ts.Node) => {
        if (ts.isJsxAttribute(node) || ts.isJsxSpreadAttribute(node)) expressions.push(node.getText(source));
        else if (ts.isJsxExpression(node)) expressions.push(node.getText(source).replace(/\s+/g, ' '));
        ts.forEachChild(node, visit);
    };
    visit(source);
    const withoutJsx = ts.transform(source, [context => root => {
        const replace = (node: ts.Node): ts.Node => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)
            ? ts.factory.createNull() : ts.visitEachChild(node, replace, context);
        return ts.visitNode(root, replace) as ts.SourceFile;
    }]).transformed[0];
    const logic = withoutJsx.statements.filter(statement => !ts.isImportDeclaration(statement)).map(statement => printer.printNode(ts.EmitHint.Unspecified, statement, source));
    return { logic, expressions };
}

/** 既存の処理とハンドラーが残っていることを確かめる。増えてよいのは、計画に書いた属性だけ */
export function assertPreserved(file: string, before: string, after: string, allowedAdditions: number): void {
    const [a, b] = [behaviorOf(file, before), behaviorOf(file, after)];
    if (JSON.stringify(a.logic) !== JSON.stringify(b.logic)) throw new HoldError('behavior-changed', '画面の構造以外のコードが変わります');
    const rest = [...b.expressions];
    for (const expression of a.expressions) {
        const index = rest.indexOf(expression);
        if (index === -1) throw new HoldError('behavior-changed', `既存の属性または式が失われます: ${expression.slice(0, 60)}`);
        rest.splice(index, 1);
    }
    if (rest.length > allowedAdditions) throw new HoldError('behavior-changed', '計画にない属性または式が増えます');
}

export function applyOperation(content: string, operation: Operation, components: ComponentObservation[], constraints: Constraint[]): string {
    const { file } = operation;
    if (PROTECTED.test(file)) throw new HoldError('protected-file', `保護対象のファイルは変更しません: ${file}`);
    const source = parse(file, content);

    if (operation.op === 'move') {
        const element = find(source, operation.source);
        const anchor = find(source, operation.anchor);
        if (!isDirectChild(element)) throw new HoldError('unsafe-position', '条件付きの表示や繰り返しの要素は、条件を失うため移動しません');
        if (anchor.getStart() >= element.getStart() && anchor.end <= element.end) throw new HoldError('unsafe-position', '要素を自分自身の中には移動できません');
        if (enclosingFunction(element) !== enclosingFunction(anchor)) throw new HoldError('unsafe-position', '別のコンポーネントや繰り返しの間では移動しません');
        const indent = indentAt(content, element.getStart());
        const code = element.getText(source).replaceAll(`\n${indent}`, '\n');
        const after = applyEdits(content, [removalOf(content, element.getStart(), element.end), insertionAt(content, anchor, operation.position, code)]);
        assertPreserved(file, content, after, 0);
        return after;
    }

    if (operation.componentId === null) throw new HoldError('unknown-component', '要求に合う既存の部品が決まっていません。新しい部品は自動生成しません');
    const component = components.find(({ id }) => id === operation.componentId);
    if (!component || !component.exports.includes(component.name)) {
        throw new HoldError('unknown-component', `公開されている部品が見つかりません: ${operation.componentId}`);
    }
    const [modulePath, name] = operation.componentId.split('#');

    let edits: Edit[];
    let propNames = Object.keys(operation.props);
    if (operation.op === 'insert') {
        edits = [insertionAt(content, find(source, operation.anchor), operation.position, `<${name}${renderProps(operation.props)} />`)];
    } else {
        const element = find(source, operation.source);
        const opening = openingOf(element);
        const existing = opening.attributes.properties.flatMap(attribute => ts.isJsxAttribute(attribute) ? [attribute.name.getText(source)] : []);
        const duplicated = propNames.filter(prop => existing.includes(prop));
        if (duplicated.length > 0) throw new HoldError('behavior-changed', `既存の属性は上書きしません: ${duplicated.join(', ')}`);
        propNames = [...existing, ...propNames, ...(ts.isJsxElement(element) ? ['children'] : [])];
        edits = [{ start: opening.tagName.getStart(source), end: opening.tagName.end, text: name }];
        const added = renderProps(operation.props);
        if (added) edits.push({ start: opening.attributes.end, end: opening.attributes.end, text: added });
        if (ts.isJsxElement(element)) edits.push({ start: element.closingElement.tagName.getStart(source), end: element.closingElement.tagName.end, text: name });
    }
    const violated = violatedConstraints(constraints, component.id, propNames);
    if (violated.length > 0) throw new HoldError('constraint', violated.map(({ reason }) => reason).join('、'));
    const missing = component.props.filter(prop => prop.required && !propNames.includes(prop.name));
    if (missing.length > 0) throw new HoldError('missing-prop', `必須のpropsが足りません: ${missing.map(prop => prop.name).join(', ')}`);

    const importing = importEdit(source, file, name, modulePath);
    const after = applyEdits(content, importing ? [...edits, importing] : edits);
    // 参照を渡す属性は、属性と式の2件として数えられる
    const additions = Object.values(operation.props).reduce((sum, value) => sum + ('ref' in value || !/^[^"\\\n&{}<>]*$/.test(String(value.literal)) || typeof value.literal !== 'string' ? 2 : 1), 0);
    assertPreserved(file, content, after, additions);
    return after;
}
