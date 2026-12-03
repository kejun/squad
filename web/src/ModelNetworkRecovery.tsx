import { useRef, useState } from 'react';
import { Button } from '@base-ui/react/button';
import type { WebModelNetwork } from '../../src/web/contracts';
import { ApiError, api } from './api';

const retryTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
type Decision = 'retry' | 'partial';

export function ModelNetworkRecovery({ roomId, taskId, network, serverTime, disabled }: {
  roomId: string; taskId: string; network: WebModelNetwork; serverTime: number; disabled: boolean;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const requestIds = useRef<Partial<Record<Decision, string>>>({});
  const inFlight = useRef(false);

  async function decide(decision: Decision) {
    if (disabled || inFlight.current || !network.actions?.[decision]) return;
    inFlight.current = true;
    setSubmitting(true);
    setError('');
    const id = requestIds.current[decision] ??= crypto.randomUUID();
    try {
      await api(`/rooms/${encodeURIComponent(roomId)}/model-network-decision`, {
        id, taskId, epoch: network.epoch, goalVersion: network.goalVersion, decision,
      });
      delete requestIds.current[decision];
    } catch (cause) {
      if (cause instanceof ApiError) delete requestIds.current[decision];
      setError(cause instanceof Error ? cause.message : '无法提交网络续办决定。');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  const wait = network.status === 'waiting';
  const next = wait && network.retryAt !== undefined && network.retryAt > serverTime ? new Date(network.retryAt) : undefined;
  return <section className="host-session model-network-recovery" aria-label="模型网络续办" aria-busy={submitting}>
    <span role="status">
      {network.reason}。
      {next ? <>最早可在 <time dateTime={next.toISOString()}>{retryTime.format(next)}</time> 重试。</>
        : wait ? '正在等待自动重试。' : '已保留当前进度。'}
    </span>
    {network.actions && <div className="model-network-actions">
      <Button disabled={disabled || submitting || !network.actions.retry} onClick={() => { void decide('retry'); }}>恢复重试</Button>
      <Button disabled={disabled || submitting || !network.actions.partial} onClick={() => { void decide('partial'); }}>交付已有成果</Button>
    </div>}
    {error && <p className="host-session-error" role="alert">{error}</p>}
  </section>;
}
