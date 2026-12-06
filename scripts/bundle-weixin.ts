import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve('node_modules/@tencent-weixin/openclaw-weixin');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const { name, version, ilink_appid } = JSON.parse(read('package.json'));

// The plugin's CLI owns stdin, logs QR links and reads other accounts.
// Export its two QR operations instead, so SessionToBot owns PINs and cancellation.
export async function bundleWeixin() {
  if (version !== '2.4.10' || ilink_appid !== 'bot') throw new Error('需要复核腾讯插件导出和身份');
  const { outputFiles } = await build({
    stdin: {
      contents: `export {fetchQRCode,pollQRStatus} from './auth/login-qr.js';
        export {getUpdates,sendMessage} from './api/api.js';`,
      resolveDir: join(root, 'dist/src'),
    },
    platform: 'node',
    target: 'node24',
    bundle: true,
    format: 'iife',
    globalName: 'sdk',
    minify: true,
    write: false,
    external: ['qrcode-terminal'],
    // Lexical fetch per request keeps cancellation and binding checks local to the caller.
    banner: {
      js: 'export function createTencent(fetch, hostAgent) { const require = process.getBuiltinModule;',
    },
    footer: { js: 'return sdk; }' },
    plugins: [
      {
        name: 'session-to-bot-host',
        setup(builder) {
          builder.onLoad({ filter: /[\\/]login-qr\.js$/ }, ({ path }) => ({
            contents: readFileSync(path, 'utf8') + '\nexport {fetchQRCode,pollQRStatus};',
          }));
          builder.onLoad({ filter: /[\\/]api\.js$/ }, ({ path }) => {
            const source = readFileSync(path, 'utf8');
            // Keep the plugin's actual metadata when its files move into the desktop bundle.
            const readPackage = 'const pkg = readPackageJson();';
            if (!source.includes(readPackage)) throw new Error('腾讯插件元数据入口已改变');
            return {
              contents: source.replace(
                readPackage,
                'const pkg = ' + JSON.stringify({ version, ilink_appid }) + ';',
              ),
            };
          });
          builder.onLoad({ filter: /[\\/]accounts\.js$/ }, () => ({
            contents: `
          export const listIndexedWeixinAccountIds = () => [], loadWeixinAccount = () => undefined;
          export const loadConfigBotAgent = () => hostAgent, loadConfigRouteTag = () => undefined;`,
          }));
          builder.onLoad({ filter: /[\\/]logger\.js$/ }, () => ({
            contents: `
          const noop=()=>{};
          export const logger={debug:noop, info:noop, warn:noop, error:noop};`,
          }));
        },
      },
    ],
  });
  return outputFiles[0].text;
}

if (import.meta.main) {
  const dir = process.argv[2] ?? 'dist/channels/weixin';
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'tencent.mjs'), await bundleWeixin());
  writeFileSync(join(dir, 'LICENSES.txt'), name + '@' + version + '\n\n' + read('LICENSE'));
}
