import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('runs Tencent QR, updates and reply outside the checkout using only Node builtins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'weixin-bundle-'));
  try {
    execFileSync(process.execPath, ['scripts/bundle-weixin.ts', dir]);
    const output = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import { isBuiltin, registerHooks } from 'node:module';
      registerHooks({resolve(id,ctx,next){
        assert.ok(id==='./tencent.mjs'||isBuiltin(id));
        return next(id,ctx);
      }});
      globalThis.fetch=()=>{throw Error('offline')};
      const {createTencent}=await import('./tencent.mjs');
      const seen=[];
      const api=createTencent(async (url,init)=>{
        const op=new URL(url).pathname.split('/').pop();
        const headers=new Headers(init.headers);
        assert.equal(headers.get('iLink-App-Id'),'bot');
        assert.equal(headers.get('iLink-App-ClientVersion'),'132106');
        seen.push(op);
        if(op==='get_bot_qrcode') {
          assert.deepEqual(JSON.parse(init.body),{local_token_list:[]});
          return Response.json({qrcode:'opaque'});
        }
        if(op==='get_qrcode_status')return Response.json({status:'confirmed'});
        const {base_info}=JSON.parse(init.body);
        assert.equal(base_info.channel_version,'2.4.10');
        assert.equal(base_info.bot_agent,'SessionToBot/0.1.2');
        return new Response('{"message_id":18446744073709551615}');
      },'SessionToBot/0.1.2');
      const baseUrl='https://ilinkai.weixin.qq.com';
      assert.equal((await api.fetchQRCode(baseUrl,'3')).qrcode,'opaque');
      assert.equal((await api.pollQRStatus(baseUrl,'opaque')).status,'confirmed');
      await api.getUpdates({baseUrl,token:'mock'});
      assert.equal((await api.sendMessage({baseUrl,token:'mock',body:{}})).message_id,'18446744073709551615');
      assert.deepEqual(seen,['get_bot_qrcode','get_qrcode_status','getupdates','sendmessage']);
    `,
      ],
      { cwd: dir, encoding: 'utf8' },
    );
    expect(output).toBe('');
    expect(readFileSync(join(dir, 'tencent.mjs'), 'utf8')).not.toMatch(
      /plugin-sdk|process\.stdin|process\.stdout|qrcode-terminal/,
    );
    const notice = readFileSync(join(dir, 'LICENSES.txt'), 'utf8');
    expect(notice).toContain('@tencent-weixin/openclaw-weixin@2.4.10');
    expect(notice).toContain(
      readFileSync('node_modules/@tencent-weixin/openclaw-weixin/LICENSE', 'utf8').trim(),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
