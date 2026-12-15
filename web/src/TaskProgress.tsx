import { CheckCircle2, CircleAlert, CircleDashed, Clock3, ListChecks } from 'lucide-react';
import type { WebAgent, WebPartition, WebPublicationReview, WebTask } from '../../src/web/contracts';
import { Button } from '@base-ui/react/button';
import { phaseLabel } from './ui';

export function compactGoal(goal: string) {
  if (goal.length <= 28 && !goal.includes('\n')) return goal;
  const first = goal.trim().split(/[。！？\n]/u, 1)[0] || goal.trim();
  const chars = Array.from(first);
  return chars.length > 28 ? chars.slice(0, 28).join('') + '…' : first;
}

export type RevisionPrompt = { taskId: string; open: () => void };

const outcomes = { complete: '交付', partial: '部分交付', failed: '未完成', stopped: '已停止' };
export function finalLabel(task: WebTask | undefined, messageId: string, isLatest: boolean) {
  const outcome = task?.finalOutcomes?.[messageId] ?? (isLatest && task?.phase === 'ended' ? task.outcome : null);
  return outcome ? outcomes[outcome] : '历史结果';
}

const partitionNames = {
  queued: '排队', running: '处理中', uncertain: '待核对', succeeded: '已完成',
  partial: '部分完成', failed: '失败', timeout: '超时', cancelled: '已取消',
};

function distribution(parts: WebPartition[]) {
  const counts = new Map<WebPartition['status'], number>();
  for (const part of parts) counts.set(part.status, (counts.get(part.status) ?? 0) + 1);
  const phases = ['running', 'queued', 'uncertain', 'partial', 'failed', 'timeout', 'cancelled'] as const;
  const done = counts.get('succeeded') ?? 0;
  const compact = `${done}/${parts.length} 已完成`;
  const summary = [compact,
    ...phases.filter(key => counts.has(key)).map(key => `${partitionNames[key]} ${counts.get(key)}`)].join(' · ');
  return { done, summary, compact };
}

function scores(review: WebPublicationReview) {
  return review.total && review.passed !== undefined ? `${review.passed}/${review.total} 项通过` : '';
}

const reviewStates = {
  checking: '正在核检', revising: '正在修订', approved: '核检通过', stopped: '自动纠错已停止', incomplete: '尚未通过核检',
};

// A draft under review may still carry the judgment of its predecessor.
function reviewSummary(review: WebPublicationReview) {
  const result = scores(review);
  if (!result) return '';
  return (review.status === 'revising' || review.reviewedRevision !== review.candidateRevision ? '上次核检 ' : '') + result;
}

export function outcomeTone(outcome: WebTask['outcome'] | undefined) {
  return outcome === 'complete' ? 'done' : outcome === 'failed' ? 'fault' : 'attention';
}

export function statusContent(task: WebTask, connected: boolean, executing: WebAgent[] = []) {
  if (!connected) return { label: '连接中断', summary: '等待重新连接', action: '任务详情', tone: 'attention' };
  const label = phaseLabel(task);
  const supervision = task.supervision;
  if (supervision?.status === 'faulted')
    return { label, summary: supervision.reason, action: '任务详情', tone: 'fault' };
  if (task.phase === 'waitingHuman' || supervision?.status === 'waitingHuman')
    return { label, summary: '', action: '任务详情', tone: 'attention' };
  if (task.modelNetwork || task.phase === 'stopping' ||
      (supervision && !['running', 'settled'].includes(supervision.status)))
    return { label, summary: supervision?.reason ?? '', action: '任务详情', tone: 'attention' };
  const review = task.publicationReview;
  if (review && review.status !== 'approved' && review.status !== 'incomplete') {
    const stopped = review.status === 'stopped';
    return { label: reviewStates[review.status], summary: reviewSummary(review),
      action: '查看核检', tone: stopped ? 'attention' : 'working' };
  }
  if (task.phase === 'ended') return { label, summary: compactGoal(task.goal),
    action: review ? '查看核检' : '查看结果', tone: outcomeTone(task.outcome) };
  if (task.partitions?.length && !review) {
    const { summary, compact } = distribution(task.partitions);
    return { label, summary, compact, action: '查看分工', tone: 'working' };
  }
  return { label, summary: task.stage?.name || (executing.length
    ? `${executing.map(agent => agent.name).join('、')}正在工作` : supervision?.reason || task.goal),
    action: '任务详情', tone: 'working' };
}

function fieldLabel(value: string) {
  return value === 'text' ? '正文' : value === 'summary' ? '摘要' : value;
}

function Publication({ review, onRevise }: { review: WebPublicationReview; onRevise?: (() => void) | undefined }) {
  const stopped = review.status === 'stopped';
  const previous = !!review.reviewedRevision && review.reviewedRevision !== review.candidateRevision;
  return <section className="progress-block" aria-label="发布核检" data-review={review.status}>
    <h3><ListChecks size={17} />{stopped ? '暂未通过发布核检' : reviewStates[review.status]}</h3>
    {scores(review) && <p>{reviewSummary(review)}</p>}
    {review.findings.map(item => <div className="progress-issue" key={item.criterionId}>
      <strong>{item.fields.map(fieldLabel).join('、') || '待核实项'}</strong>
      <p>{item.reason}</p>
    </div>)}
    {stopped && <p>自动纠错已停止{review.consecutiveFailures > 0 && ` · 连续同类失败 ${review.consecutiveFailures} 次`}</p>}
    {onRevise && <Button className="continue-button revise-report" onClick={onRevise}>补充要求并继续修订</Button>}
    <details>
      <summary>核检历史与版本</summary>
      {review.totalFailures > 0 && <p>本轮纠错累计失败 {review.totalFailures} 次
        {!stopped && `，连续同类失败 ${review.consecutiveFailures} 次`}
        {review.invalidFields.length > 0 && `（${review.invalidFields.map(fieldLabel).join('、')}）`}</p>}
      {previous && <p>上次核检稿 · {review.reviewedRevision}</p>}
      <p>当前稿 · {review.candidateRevision}</p>
    </details>
  </section>;
}

export function TaskProgress({ task, agents, revision }: {
  task: WebTask; agents: WebAgent[]; revision?: RevisionPrompt | undefined;
}) {
  const parts = task.partitions;
  const progress = parts?.length ? distribution(parts) : null;
  const review = task.publicationReview;
  return <>
    {review && <Publication review={review}
      onRevise={revision?.taskId === task.id && review.status === 'stopped' ? revision.open : undefined} />}
    {parts && progress && <section className="progress-block" aria-label="分工进度">
      <h3>分工进度</h3>
      <p>{progress.summary}</p>
      <progress aria-label="已完成的分工" max={parts.length} value={progress.done} />
      <ol>{parts.map(part => {
        const Icon = part.status === 'succeeded' ? CheckCircle2 : part.status === 'running' ? CircleDashed
          : part.status === 'queued' ? Clock3 : CircleAlert;
        return <li key={part.id} data-state={part.status}>
          <Icon size={16} aria-hidden="true" />
          <div>{part.objective}<span>{[partitionNames[part.status], part.reused && '沿用已有成果',
            agents.find(agent => agent.id === part.target)?.name ?? part.target].filter(Boolean).join(' · ')}</span></div>
        </li>;
      })}</ol>
    </section>}
  </>;
}
