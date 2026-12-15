import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { posix as path } from 'node:path';
import assert from 'node:assert/strict';
function allowed(file, id) {
  const [group, sub] = file.split('/');
  const target = path.join(path.dirname(file), id);
  if (group === 'core') {
    if (!file.startsWith('core/backend/')) return id === 'zod' || /^core\/[^/]+$/.test(target);
    return (
      id.startsWith('node:') ||
      id === 'zod' ||
      target.startsWith('core/') ||
      (file === 'core/backend/ipc/client.ts' && target === 'version.js') ||
      (file === 'core/backend/main.ts' &&
        ['channels/index.js', 'agents/index.js', 'web/server/launcher.js', 'version.js'].includes(
          target,
        ))
    );
  }
  if (/^core\/[^/]+$/.test(target)) return true;
  if (!id.startsWith('.')) return id !== '?' && !id.startsWith('/') && !id.startsWith('src/');
  if (['web', 'cli', 'tray'].includes(group)) {
    if (target.startsWith('core/backend/'))
      return (
        /^core\/backend\/ipc\/client\.(ts|js)$/.test(target) && !file.startsWith('web/client/')
      );
    if (group === 'cli' && target === 'tray/browser.js') return true;
    return (
      target === 'version.js' ||
      target.startsWith(group === 'web' ? 'web/' + sub + '/' : group + '/')
    );
  }
  return (
    (group === 'channels' && ['channels/qr.js', 'channels/protocol.js'].includes(target)) ||
    target === 'version.js' ||
    target.startsWith(
      group + '/' + (['channels', 'agents'].includes(group) && sub !== 'index.ts' ? sub + '/' : ''),
    )
  );
}
assert(allowed('core/backend/main.ts', '../../channels/index.js'));
assert(!allowed('core/backend/bridge.ts', '../../agents/index.js'));
assert(!allowed('channels/a/index.ts', '../b/auth.js'));
assert(!allowed('agents/demo/index.ts', '../../core/backend/main.js'));
const violations = [];
for (const name of readdirSync('src', { recursive: true })) {
  const file = name.replaceAll('\\', '/');
  if (!/\.(?:tsx?|cts|mts)$/.test(file) || file.includes('.test.')) continue;
  const group = file.split('/')[0];
  if (file === 'version.ts') continue;
  if (!['core', 'cli', 'web', 'tray', 'channels', 'agents'].includes(group))
    violations.push(file + ' unexpected module');
  if (
    group === 'core' &&
    !/^core\/(?:(?:models|ports|commands)|backend\/(?:main|robots|bind|bridge|ipc\/(?:client|server)|storage\/(?:messages|config)))\.ts$/.test(
      file,
    )
  )
    violations.push(file + ' outside contracts or backend');

  const tree = ts.createSourceFile(
    file,
    readFileSync('src/' + file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  if (
    ['core/models.ts', 'core/ports.ts'].includes(file) &&
    tree.statements.some(
      n =>
        !(
          ts.isInterfaceDeclaration(n) ||
          ts.isTypeAliasDeclaration(n) ||
          (ts.isImportDeclaration(n) && n.importClause?.isTypeOnly) ||
          (ts.isExportDeclaration(n) && n.isTypeOnly)
        ),
    )
  )
    violations.push(file + ' contains runtime statements');
  function visit(n) {
    let target = n.moduleSpecifier;
    if (
      ts.isCallExpression(n) &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword || n.expression.getText() === 'require')
    )
      target = n.arguments[0];
    if (ts.isImportTypeNode(n)) target = n.argument.literal;
    if (target) {
      const id = target.text ?? '?';
      const permitted = allowed(file, id);
      if (!permitted) violations.push(file + ' -> ' + id);
    }
    if (
      ['core', 'web', 'cli', 'tray'].includes(group) &&
      ts.isStringLiteralLike(n) &&
      /codex|claude|dingtalk|desktop-queue|钉钉|feishu|weixin|微信/i.test(n.text)
    )
      violations.push(file + ' platform literal');
    ts.forEachChild(n, visit);
  }
  visit(tree);
}
if (violations.length) {
  console.error([...new Set(violations)].join('\n'));
  process.exitCode = 1;
} else console.log('Dependency boundaries OK');
