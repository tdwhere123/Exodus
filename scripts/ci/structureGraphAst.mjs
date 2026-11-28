import postcss from "postcss";
import ts from "typescript-legacy";

export const isDeclarationFile = (relPath) =>
  relPath.endsWith(".d.ts") || relPath.endsWith(".d.mts") || relPath.endsWith(".d.cts");

const scriptKindForPath = (filePath) => {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (filePath.endsWith(".js") || filePath.endsWith(".mjs") || filePath.endsWith(".cjs"))
    return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
};

export const createTsSourceFile = (filePath, sourceText) =>
  ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForPath(filePath),
  );

export const extractDependenciesFromSourceFile = (sourceFile) => {
  const edges = [];
  const record = (node, rawSpecifier, kind) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    edges.push({ rawSpecifier, kind, line: line + 1 });
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      record(
        node,
        node.moduleSpecifier.text,
        node.importClause?.isTypeOnly === true ? "type" : "runtime",
      );
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      record(node, node.moduleSpecifier.text, node.isTypeOnly === true ? "type" : "runtime");
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      record(node, node.moduleReference.expression.text, node.isTypeOnly ? "type" : "runtime");
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      record(node, node.argument.literal.text, "type");
    } else if (
      ts.isCallExpression(node) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")
      ) {
        record(node, node.arguments[0].text, "runtime");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return edges;
};

export const extractModuleDependencies = (filePath, sourceText) =>
  extractDependenciesFromSourceFile(createTsSourceFile(filePath, sourceText));

const isEffectFnCallee = (c) =>
  (ts.isPropertyAccessExpression(c) && (c.name.text === "fn" || c.name.text === "fnUntraced")) ||
  (ts.isIdentifier(c) && (c.text === "fn" || c.text === "fnUntraced"));

const getNamedBindingParent = (expr) => {
  const p = expr.parent;
  if (!p) return null;
  if (ts.isVariableDeclaration(p) && p.initializer === expr && ts.isIdentifier(p.name))
    return p.name.text;
  if (
    ts.isPropertyAssignment(p) &&
    p.initializer === expr &&
    (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name))
  )
    return p.name.text;
  return null;
};

const getNamedFunctionName = (node) => {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  ) {
    return node.name && (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name))
      ? node.name.text
      : null;
  }
  const direct = getNamedBindingParent(node);
  if (direct) return direct;
  const p = node.parent;
  if (!ts.isCallExpression(p) || p.arguments[0] !== node) return null;
  if (
    ts.isCallExpression(p.expression) &&
    isEffectFnCallee(p.expression.expression) &&
    p.expression.arguments[0] &&
    ts.isStringLiteralLike(p.expression.arguments[0])
  )
    return p.expression.arguments[0].text;
  return isEffectFnCallee(p.expression) ? getNamedBindingParent(p) : null;
};

export const extractFunctionLengthsFromSourceFile = (sourceFile) => {
  const lengths = new Map();
  const visit = (node) => {
    const isFn =
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node);
    if (isFn && node.body) {
      const name = getNamedFunctionName(node);
      if (name) {
        const startLine = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line;
        const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line;
        const lines = endLine - startLine + 1;
        lengths.set(name, Math.max(lengths.get(name) ?? 0, lines));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return lengths;
};

export const extractFunctionLengths = (filePath, sourceText) =>
  extractFunctionLengthsFromSourceFile(createTsSourceFile(filePath, sourceText));

const isCjsRequire = (n) =>
  (ts.isCallExpression(n) &&
    ts.isIdentifier(n.expression) &&
    n.expression.text === "require" &&
    n.arguments.length === 1 &&
    ts.isStringLiteralLike(n.arguments[0])) ||
  (ts.isPropertyAccessExpression(n) && isCjsRequire(n.expression));

const addBindingNames = (nameNode, out) => {
  if (ts.isIdentifier(nameNode)) out.add(nameNode.text);
  else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode))
    for (const el of nameNode.elements) if (el?.name) addBindingNames(el.name, out);
};

const isCjsExportsLhs = (n) => {
  if (!ts.isPropertyAccessExpression(n)) return false;
  const e = n.expression;
  if (ts.isIdentifier(e))
    return (e.text === "module" && n.name.text === "exports") || e.text === "exports";
  return (
    ts.isPropertyAccessExpression(e) &&
    ts.isIdentifier(e.expression) &&
    e.expression.text === "module" &&
    e.name.text === "exports"
  );
};

const isCjsReExportRhs = (n, bindings) => {
  if (isCjsRequire(n)) return true;
  if (ts.isIdentifier(n)) return bindings.has(n.text);
  if (ts.isPropertyAccessExpression(n)) return isCjsReExportRhs(n.expression, bindings);
  return (
    ts.isObjectLiteralExpression(n) &&
    n.properties.length > 0 &&
    n.properties.every((p) =>
      ts.isSpreadAssignment(p)
        ? isCjsReExportRhs(p.expression, bindings)
        : ts.isShorthandPropertyAssignment(p)
          ? bindings.has(p.name.text)
          : ts.isPropertyAssignment(p) && isCjsReExportRhs(p.initializer, bindings),
    )
  );
};

const isCjsExportsTarget = (n) =>
  (ts.isIdentifier(n) && n.text === "exports") ||
  (ts.isPropertyAccessExpression(n) &&
    ts.isIdentifier(n.expression) &&
    n.expression.text === "module" &&
    n.name.text === "exports");

const isCjsObjectAssignReExport = (n, bindings) =>
  ts.isCallExpression(n) &&
  ts.isPropertyAccessExpression(n.expression) &&
  ts.isIdentifier(n.expression.expression) &&
  n.expression.expression.text === "Object" &&
  n.expression.name.text === "assign" &&
  n.arguments.length >= 2 &&
  isCjsExportsTarget(n.arguments[0]) &&
  n.arguments.slice(1).every((arg) => isCjsReExportRhs(arg, bindings));

export const isPureReExportBarrelSourceFile = (sourceFile) => {
  if (sourceFile.statements.length === 0) return false;
  const bindings = new Set();
  let hasExport = false;
  for (const st of sourceFile.statements) {
    if (ts.isExportDeclaration(st)) hasExport = true;
    else if (
      (ts.isImportDeclaration(st) && Boolean(st.importClause)) ||
      (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression))
    )
      continue;
    else if (ts.isVariableStatement(st)) {
      if (
        !st.declarationList.declarations.every(
          (d) =>
            d.initializer &&
            isCjsRequire(d.initializer) &&
            (addBindingNames(d.name, bindings), true),
        )
      )
        return false;
    } else if (
      ts.isExpressionStatement(st) &&
      ((ts.isBinaryExpression(st.expression) &&
        st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        isCjsExportsLhs(st.expression.left) &&
        isCjsReExportRhs(st.expression.right, bindings)) ||
        isCjsObjectAssignReExport(st.expression, bindings))
    )
      hasExport = true;
    else return false;
  }
  return hasExport;
};

const importSpecifier = /^(?:"([^"]+)"|'([^']+)'|url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\))/i;
const cssValueToken =
  /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|url\(\s*(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|(?:\\[\s\S]|[^)\\])*)\s*\)|((?<![\w-])(?:rgba?|hsla?|oklch|oklab)\(|#(?:[a-f\d]{8}|[a-f\d]{6}|[a-f\d]{4}|[a-f\d]{3})(?![\w-]))/gi;

export function inspectStylesheet(path, text) {
  const dependencies = [];
  const colorLiterals = [];
  let sheet;
  try {
    sheet = postcss.parse(text, { from: path });
  } catch (error) {
    if (error.name !== "CssSyntaxError") throw error;
    return {
      dependencies,
      colorLiterals,
      syntaxError: { line: error.line, message: error.reason },
    };
  }

  sheet.walk((node) => {
    const line = node.source.start.line;
    if (node.type === "atrule" && node.name.toLowerCase() === "import") {
      const rawSpecifier = importSpecifier.exec(node.params)?.slice(1).find(Boolean);
      if (rawSpecifier) dependencies.push({ rawSpecifier, kind: "runtime", line });
    }
    const value = node.type === "decl" ? node.value : node.type === "atrule" ? node.params : "";
    for (const match of value.matchAll(cssValueToken)) {
      if (match[1]) colorLiterals.push({ literal: match[1], line });
    }
  });
  return { dependencies, colorLiterals };
}
