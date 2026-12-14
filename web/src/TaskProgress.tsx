import { CheckCircle2, CircleAlert, CircleDashed, Clock3, ListChecks } from 'lucide-react';
import type { WebAgent, WebPartition, WebPublicationReview, WebTask } from '../../src/web/contracts';
import { phaseLabel } from './ui';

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
  return [`${counts.get('succeeded') ?? 0}/${parts.length} 已完成`,
    ...phases.filter(key => counts.has(key)).map(key => `${partitionNames[key]} ${counts.get(key)}`)].join(' · ');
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

export function statusContent(task: WebTask, connected: boolean, executing: WebAgent[]) {
  if (!connected) return { label: '连接中断', summary: '等待重新连接', action: '任务详情', tone: 'attention' };
  const label = phaseLabel(task);
  const supervision = task.supervision;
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
  if (task.phase === 'ended') return { label, summary: task.goal,
    action: review ? '查看核检' : '查看结果', tone: task.outcome === 'complete' ? 'done' : 'attention' };
  if (task.partitions?.length && !review)
    return { label, summary: distribution(task.partitions), action: '查看分工', tone: 'working' };
  return { label, summary: task.stage?.name || (executing.length
    ? `${executing.map(agent => agent.name).join('、')}正在工作` : supervision?.reason || task.goal),
    action: '任务详情', tone: 'working' };
}

function fieldLabel(value: string) {
  return value === 'text' ? '正文' : value === 'summary' ? '摘要' : value;
}

function Publication({ review }: { review: WebPublicationReview }) {
  const previous = !!review.reviewedRevision && review.reviewedRevision !== review.candidateRevision;
  return <section className="progress-block" aria-label="发布核检" data-review={review.status}>
    <h3><ListChecks size={17} />{reviewStates[review.status]}</h3>
    {scores(review) && <p>{reviewSummary(review)}</p>}
    {review.findings.map(item => <div className="progress-issue" key={item.criterionId}>
      <strong>{item.fields.map(fieldLabel).join('、') || '待核实项'}</strong>
      <p>{item.reason}</p>
    </div>)}
    {review.totalFailures > 0 && <p>本轮纠错累计失败 {review.totalFailures} 次，连续同类失败 {review.consecutiveFailures} 次
      {review.invalidFields.length > 0 && `（${review.invalidFields.map(fieldLabel).join('、')}）`}</p>}
    <details>
      <summary>核检版本</summary>
      {previous && <p>上次核检稿 · {review.reviewedRevision}</p>}
      <p>当前稿 · {review.candidateRevision}</p>
    </details>
  </section>;
}

export function TaskProgress({ task, agents }: { task: WebTask; agents: WebAgent[] }) {
  const parts = task.partitions;
  return <>
    {task.publicationReview && <Publication review={task.publicationReview} />}
    {!!parts?.length && <section className="progress-block" aria-label="分工进度">
      <h3>分工进度</h3>
      <p>{distribution(parts)}</p>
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
