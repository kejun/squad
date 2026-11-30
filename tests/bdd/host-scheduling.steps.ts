import { After, Given, Then, When } from '@cucumber/cucumber';
import { DocumentAttempts, IdleRooms, WaitingTask } from '../host-scheduling-acceptance.js';
import type { SpecWorld } from './steps.js';

const idle = new WeakMap<SpecWorld, IdleRooms>(), waiting = new WeakMap<SpecWorld, WaitingTask>(), documents = new WeakMap<SpecWorld, DocumentAttempts>();
Given('已结束的房间和新提交的轻任务同时存在', async function(this: SpecWorld) { idle.set(this, await IdleRooms.create()); });
When('宿主处理就绪任务并再次检查下一轮工作', async function(this: SpecWorld) { await idle.get(this)!.advance(); });
Then('轻任务应取得执行权且空闲轮不装载历史正文', function(this: SpecWorld) { idle.get(this)!.assertProgress(); });
Given('任务正在等待「{word}」结算', async function(this: SpecWorld, kind: string) { waiting.set(this, await WaitingTask.create(kind)); });
When('等待期间宿主反复检查下一次执行时间', function(this: SpecWorld) { waiting.get(this)!.check(); });
Then('不应产生立即唤醒或重复写入且真实结算仍能推进', function(this: SpecWorld) { waiting.get(this)!.settle(); });
Given('只读文档命令只安装在测试宿主且已登记读取契约', async function(this: SpecWorld) { documents.set(this, await DocumentAttempts.create(true)); });
Given('工作有一个明确的待取证文档', async function(this: SpecWorld) { documents.set(this, await DocumentAttempts.create(false)); });
When('成员连续请求同一版本的完整文档', async function(this: SpecWorld) { await documents.get(this)!.read(); });
When('成员不断改变命令输出窗口却没有可验证的新覆盖范围', async function(this: SpecWorld) { await documents.get(this)!.read(); });
Then('应只启动一次宿主进程并以同一份证据有界完成', function(this: SpecWorld) { documents.get(this)!.assertResult(); });
Then('自动采集应有界收尾并保留已取得的回执和缺口', function(this: SpecWorld) { documents.get(this)!.assertResult(); });
After({ tags: '@BT_K10 or @BT_K11 or @BT_L130 or @BT_L131' }, async function(this: SpecWorld) {
  await idle.get(this)?.close(); await waiting.get(this)?.close(); await documents.get(this)?.close();
});
