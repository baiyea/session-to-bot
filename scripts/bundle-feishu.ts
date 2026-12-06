import { build } from 'esbuild';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'dist/channels/feishu';
const { metafile } = await build({
  entryPoints: ['src/channels/feishu/sdk.ts'],
  outfile: join(dir, 'sdk.js'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  mainFields: ['module', 'main'],
  // The SDK reads __dirname for its user agent. CommonJS dependencies require Node built-ins.
  banner: {
    js: `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const __dirname = import.meta.dirname;`,
  },
  minify: true,
  metafile: true,
});

function notice(root: string) {
  const read = (name: string) => readFileSync(join(root, name), 'utf8').trim();
  const { name, version } = JSON.parse(read('package.json'));
  const files = readdirSync(root).filter(file => /^(licen[sc]e|copying|notice)(\.|$)/i.test(file));
  // agent-base and https-proxy-agent put their MIT text at the end of README.md.
  const license = files.length
    ? files.sort().map(read).join('\n\n')
    : read('README.md').match(/^\(The MIT License\)[\s\S]+?OTHER DEALINGS IN THE SOFTWARE\./m)?.[0];
  if (!license) throw new Error('缺少许可证 ' + name);
  return name + '@' + version + '\n\n' + license;
}

const packages = new Set<string>();
for (const input of Object.keys(Object.values(metafile.outputs)[0].inputs)) {
  const root = input.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
  if (root) packages.add(root);
}
writeFileSync(join(dir, 'LICENSES.txt'), [...packages].sort().map(notice).join('\n\n') + '\n');
