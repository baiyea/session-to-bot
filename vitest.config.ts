import { configDefaults, defineConfig } from 'vitest/config';
import { bundleWeixin } from './scripts/bundle-weixin.ts';

export default defineConfig({
  // Test the same Tencent module we ship, even before the first Node build.
  plugins: [
    {
      name: 'weixin',
      resolveId(id) {
        if (id === './tencent.mjs') return '\0weixin-sdk';
      },
      load(id) {
        if (id === '\0weixin-sdk') return bundleWeixin();
      },
    },
  ],
  test: { exclude: [...configDefaults.exclude, '**/.next/**', '**/release/**'] },
});
