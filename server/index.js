import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.env.PORT || 3210);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT는 1~65535 정수여야 합니다.');
const workspace = await createApp({ root });
// Load the rewrite model on its own GPU now, so the first rewrite does not wait for loading.
workspace.rewriter.start().catch(error => console.error(`지시문 재작성 모델을 미리 띄우지 못했습니다: ${error.message}`));
const server = workspace.app.listen(port, '127.0.0.1', () => {
  console.log(`\n  Qwen Edit Studio\n  Local: http://127.0.0.1:${port}\n  Data:  ${path.join(root, 'data')}\n  종료: Ctrl+C\n`);
});
server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `${port} 포트가 사용 중입니다. 기존 서버를 종료하거나 PORT를 변경하세요.` : error); workspace.close(); process.exitCode = 1; });
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  workspace.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
