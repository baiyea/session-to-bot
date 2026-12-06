import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { listImages } from './windows-desktop.js';

it.skipIf(process.platform !== 'win32')(
  'skips duplicate images only after verification and rejects conflicts',
  () => {
    const script = `
function Get-Process {
  foreach($path in $paths){ @{MainModule=@{FileName=$path}} }
}
function Inspect($candidate){
  $script:count++
  if ($script:count -eq 1) {throw 'unverified'}
  @{executable=$candidate.MainModule.FileName;identity='verified'}
}
$paths=@('a','a','a')
$count=0
& { ${listImages} }
$count
$paths+= 'b'
& { ${listImages} }
$paths=@('a')
$count=0
& { ${listImages} }
`;
    const lines = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { encoding: 'utf8', windowsHide: true },
    )
      .trim()
      .split(/\r?\n/);
    expect(JSON.parse(lines[0])).toMatchObject({ executable: 'a' });
    expect(lines.slice(1)).toEqual(['2', 'null', 'null']);
  },
);
