import assert from 'node:assert/strict';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { OpenAICompatibleAdapter, WorkRunner } from '../../src/index.js';
import { Harness } from '../helpers.js';
import { userMessages, type SchemaRequest } from '../model-request-schema-fixture.js';
import { answer, sourceUrl, webFixture, webModelConfig } from '../web-tools-fixture.js';
import type { SpecWorld } from './steps.js';

type EquivalentInput = '网页地址' | '起始偏移';

function webFetchReply(url: string, offset: '0' | '-0') {
  // Keep -0 in the raw tool JSON. JSON.stringify would replace it with 0.
  return `{"type":"web_fetch","url":${JSON.stringify(url)},"offset":${offset}}`;
}

const firstPage = webFetchReply(sourceUrl, '0');
const equivalentPage: Record<EquivalentInput, string> = {
  网页地址: webFetchReply('https://EVIDENCE.EXAMPLE:443/report', '0'),
  起始偏移: webFetchReply(sourceUrl, '-0'),
};

function prepareReading() {
  const config = webModelConfig();
  const host = new Harness(config);
  const remote = webFixture();
  const offers: string[] = [];
  const closeouts: unknown[] = [];
  let secondRequest!: () => void;
  const initialReadSettled = new Promise<void>(resolve => { secondRequest = resolve; });
  let resume!: (variant: EquivalentInput | null) => void;
  const variantSelected = new Promise<EquivalentInput | null>(resolve => { resume = resolve; });
  const model = new OpenAICompatibleAdapter(config, { clock: () => host.now, transport: async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as SchemaRequest;
    const closeout = userMessages(request).find(message => message.type === 'evidence_read_limit');
    const turn = offers.length;
    let content = JSON.stringify(answer);
    if (closeout) closeouts.push(closeout.reason);
    else if (turn === 0) content = firstPage;
    else if (turn < 7) {
      if (turn === 1) secondRequest();
      const variant = await variantSelected;
      if (variant) content = turn % 2 === 0 ? firstPage : equivalentPage[variant];
    }
    offers.push(content);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  } });
  const runner = new WorkRunner(host.engine, model, () => host.now, undefined, remote.tools);
  const running = runner.runOne(host.room, host.task);
  return { host, remote, offers, closeouts, resume, running, initialReadSettled };
}

const fixtures = new WeakMap<SpecWorld, ReturnType<typeof prepareReading>>();
function fixture(world: SpecWorld) {
  const active = fixtures.get(world);
  assert(active, 'Expected a prepared webpage read');
  return active;
}

After(async function (this: SpecWorld) {
  const active = fixtures.get(this);
  if (active) {
    active.resume(null);
    await active.running;
  }
});

Given('负责人已取得一个网页的回执', async function (this: SpecWorld) {
  const active = prepareReading();
  fixtures.set(this, active);
  await Promise.race([active.initialReadSettled, active.running.then(() => assert.fail('Work settled before the initial webpage receipt'))]);
  assert.deepEqual(active.remote.calls.map(call => call.url), [sourceUrl]);
  const acquisitions = active.host.context().intents.find(work => work.kind === 'owner')?.hostAcquisitions;
  assert.deepEqual(acquisitions?.map(receipt => receipt.status), ['acquired']);
});

When('模型反复仅改变「{word}」的等价写法并请求同一页', async function (this: SpecWorld, variant: EquivalentInput) {
  const active = fixture(this);
  active.resume(variant);
  assert(await active.running);
});

Then('宿主应把它们按同一只读动作处理并在重复边界后收尾', function (this: SpecWorld) {
  const { remote, host, closeouts, offers } = fixture(this);
  const work = host.context().intents.find(item => item.kind === 'owner');
  assert(work);
  assert.equal(work.toolLoop?.stopReason, 'toolCallRepeated');
  assert.deepEqual(remote.calls.map(call => call.url), [sourceUrl, sourceUrl, sourceUrl]);
  assert.deepEqual(closeouts, ['toolCallRepeated']);
  assert.deepEqual(work.hostAcquisitions?.map(receipt => JSON.parse(receipt.sourceSnapshot).input.url),
    offers.slice(0, 3).map(offer => JSON.parse(offer).url));
});
