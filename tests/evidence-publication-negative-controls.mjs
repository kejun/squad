import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const faultVariable = 'SQUAD_EVIDENCE_PUBLICATION_FAULT';
const loader = fileURLToPath(new URL('./evidence-publication-fault-loader.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('./evidence-publication-acceptance.ts', import.meta.url));
const env = { ...process.env, TSX_TSCONFIG_PATH: 'tests/bdd/tsconfig.json' };
delete env.MODEL_API_KEY;
delete env[faultVariable];

function run(name, fault, diagnostic) {
  const args = ['--import', 'tsx', ...(fault ? ['--import', loader] : []), fixture];
  const child = spawnSync(process.execPath, args, { env: fault ? { ...env, [faultVariable]: fault } : env,
    encoding: 'utf8', timeout: 45_000, maxBuffer: 1024 * 1024 });
  const log = `${child.stdout}${child.stderr}`;
  assert.ifError(child.error);
  assert.equal(child.signal, null, `${name} ${log}`);
  assert.equal(child.status, fault ? 1 : 0, `${name} ${log}`);
  if (diagnostic) {
    assert.match(log, diagnostic, `${name} 应由模型请求的业务断言检出`);
    assert.match(log, /at assertWorkspaceEvidenceRequest/);
    assert.match(log, /发布产物应逐页保留有效来源和原文引用，并明确列出缺口/);
  }
  console.log(`${name} ${fault ? '已检出' : '通过'}`);
}

run('正常模型请求及发布');
run('遗漏已读完的来源页', 'omit-completed-source-page', /AssertionError.*既未发送正文也未报告缺口：.*:local:1 /);
run('漏报正文缺口', 'omit-gap-notice', /AssertionError.*既未发送正文也未报告缺口：/);
run('恢复后的模型请求及发布');
