import { joinNative, nativePath } from '../../lib/path.js';
import { runInstall } from './install.js';
import { showUpdateRecoveryError } from './notice.js';

if (import.meta.main) {
  const token = process.argv[2];
  if (/^[0-9a-f]{12}$/.test(token ?? '')) {
    const journal = joinNative(nativePath(import.meta.dirname), 'transaction.json');
    void runInstall(journal, process.argv[3] === '--begin', token).catch(error => {
      process.exitCode = 1;
      showUpdateRecoveryError(error instanceof Error ? error.message : '更新恢复失败');
    });
  }
}
