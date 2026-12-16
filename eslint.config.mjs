import parser from '@typescript-eslint/parser';

const boundary = [
  'src/tray/update/fs.ts',
  'src/tray/update/guard.ts',
  'src/tray/update/helper.ts',
  'src/tray/update/menu.ts',
  'src/tray/update/install.ts',
  'src/tray/update/install-platform.ts',
  'src/tray/update/install-windows.ts',
  'src/web/server/launcher.ts',
  'src/channels/dingtalk/name.ts',
  'src/channels/dingtalk/auth.ts',
  'src/agents/codex/windows-desktop.ts',
  'src/agents/claude/agent.ts',
  'src/agents/codex/agent.ts',
  'src/agents/codex/desktop-readiness.ts',
];
const storage = [
  'src/tray/update/fs.ts',
  'src/agents/claude/agent.ts',
  'src/channels/dingtalk/name.ts',
  'src/cli/channel/robot/index.ts',
  'src/core/backend/ipc/client.ts',
  'src/core/backend/ipc/server.ts',
  'src/agents/codex/index.ts',
  'src/core/backend/storage/config.ts',
  'src/core/backend/storage/messages.ts',
];
const pathAdapters = [
  ...storage,
  'src/tray/update/path-rules.ts',
  'src/tray/update/path.ts',
  'src/agents/codex/path.ts',
  'src/agents/claude/path.ts',
  'src/channels/dingtalk/path.ts',
  'src/agents/codex/path-rules.ts',
  'src/tray/browser.ts',
  'src/tray/launch.cts',
];

const pathBoundary = {
  create(context) {
    const services = context.sourceCode.parserServices;
    const file = context.filename.replaceAll('\\', '/');
    const inFiles = names => names.some(name => file.endsWith('/' + name));
    const report = (node, message) => context.report({ node, message });
    function checkImport(node, source) {
      if (typeof source !== 'string') return;
      if (/^(node:)?fs(\/|$)/.test(source) && !inFiles(storage)) {
        report(node, 'Keep IO at a module boundary.');
      }
      if (/^(node:)?path(\/|$)/.test(source) && !inFiles(pathAdapters)) {
        report(node, 'Use the explicit native or POSIX API in the local path module.');
      }
      if (
        /(^|\/)path-rules(\.[jt]s)?$/.test(source) &&
        !inFiles([
          'src/tray/update/path.ts',
          'src/agents/codex/path.ts',
          'src/agents/claude/path.ts',
          'src/channels/dingtalk/path.ts',
        ])
      ) {
        report(node, 'The untyped path rules are internal to the path module.');
      }
      if (/\/path(\.[jt]s)?$/.test(source) && !inFiles(boundary)) {
        if (
          !node.specifiers ||
          node.specifiers.some(
            s => !s.imported || ['nativePath', 'posixPath'].includes(s.imported.name),
          )
        ) {
          report(node, 'Construct paths only at input boundaries.');
        }
      }
    }
    function branded(type) {
      if (['NativePath', 'PosixPath'].includes(type.aliasSymbol?.name)) return true;
      return type.isUnionOrIntersection() && type.types.some(branded);
    }
    const isPath = node => branded(services.getTypeAtLocation(node));
    function checkAssertion(node) {
      if (
        !inFiles([
          'src/tray/update/path.ts',
          'src/agents/codex/path.ts',
          'src/agents/claude/path.ts',
          'src/channels/dingtalk/path.ts',
        ]) &&
        isPath(node)
      ) {
        report(node, 'Validate paths at the input boundary instead of asserting a brand.');
      }
    }
    return {
      ImportDeclaration: node => checkImport(node, node.source.value),
      ExportNamedDeclaration: node => checkImport(node, node.source?.value),
      ExportAllDeclaration: node => checkImport(node, node.source.value),
      ImportExpression: node => checkImport(node, node.source.value),
      TSExternalModuleReference: node => checkImport(node, node.expression.value),
      TSAsExpression: checkAssertion,
      TSTypeAssertion: checkAssertion,
      CallExpression(node) {
        const fn = node.callee;
        if (fn.name === 'require') checkImport(node, node.arguments[0]?.value);
        if (
          fn.type !== 'MemberExpression' ||
          (fn.property.name ?? fn.property.value) !== 'startsWith'
        )
          return;
        if (isPath(fn.object) || (node.arguments[0] && isPath(node.arguments[0]))) {
          report(node, 'Use a path containment check. Match prefixes only on individual names.');
        }
      },
    };
  },
};

export default [
  { ignores: ['**/*.test.*'] },
  {
    files: ['src/**/*.{ts,tsx,cts}'],
    languageOptions: {
      parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { local: { rules: { 'path-boundary': pathBoundary } } },
    rules: { 'local/path-boundary': 'error' },
  },
];
