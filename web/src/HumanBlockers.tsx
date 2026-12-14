import { useEffect, useRef, useState, type RefObject } from 'react';
import { Button } from '@base-ui/react/button';
import { Dialog } from '@base-ui/react/dialog';
import { ChevronRight, CircleAlert, Ellipsis, MessageCircleQuestion, X } from 'lucide-react';
import type { WebBlocker, WebBlockerAction, WebOperationReview, WebTask } from '../../src/web/contracts';
import { api } from './api';

/** Only a current, unexpired interpretation question can use the chat reply path. */
export function inlineClarificationFor(blockers: readonly WebBlocker[] | undefined, task: WebTask | undefined, serverTime: number | undefined) {
  const deadline = task?.supervision?.hardDeadlineAt;
  if (task?.phase !== 'waitingHuman' || deadline == null || serverTime === undefined || deadline <= serverTime) return;
  const pending = blockers?.filter(item => item.status === 'open' && item.taskId === task.id && item.scope === 'task' && !item.source);
  const request = pending?.[0];
  if (pending?.length === 1 && request?.kind === 'clarification' && request.requiredHuman && !request.operation && !request.code
    && request.actions.some(action => action.id === 'reply' && action.requiresText && !action.allowsExtraOrdinary && !action.allowsNewWindowMs)) return request;
}

function OperationReviewPanel({ roomId, blocker, connected }: { roomId: string; blocker: WebBlocker; connected: boolean }) {
  const [review, setReview] = useState<WebOperationReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const mounted = useRef(true);
  const identities = useRef(new Map<string, string>());
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const read = async () => {
    if (!blocker.operation || busy || !connected) return;
    setBusy(true); setError(''); setSaved(false);
    const query = new URLSearchParams({ taskId: blocker.taskId, ...blocker.operation });
    try {
      const result = await api<WebOperationReview>(`/rooms/${encodeURIComponent(roomId)}/operation-review?${query}`);
      if (mounted.current) setReview(result);
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : '无法取得核对资料。'); }
    finally { if (mounted.current) setBusy(false); }
  };
  const confirm = async () => {
    if (!review || review.processState !== 'exited' || !blocker.operation || busy || !connected) return;
    setBusy(true); setError('');
    const id = identities.current.get(review.reviewDigest) ?? crypto.randomUUID(); identities.current.set(review.reviewDigest, id);
    try {
      await api(`/rooms/${encodeURIComponent(roomId)}/operation-reconcile`, { id, taskId: blocker.taskId,
        ...blocker.operation, reviewDigest: review.reviewDigest });
      if (mounted.current) setSaved(true);
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : '核对未确认，请重新读取。'); }
    finally { if (mounted.current) setBusy(false); }
  };
  return <section className="question-review" aria-label="执行效果核对">
    <Button disabled={busy || !connected} onClick={() => { void read(); }}>{review ? '重新读取执行记录' : '核对执行'}</Button>
    {review && <>
      <p>进程状态：{review.processState === 'exited' ? '已退出，可核对实际影响' : '尚未确认退出，暂不能结算'}</p>
      <pre aria-label="原执行回执和文件清单">{JSON.stringify({ receipt: review.receipt, files: review.files, filesTruncated: review.filesTruncated }, null, 2)}</pre>
      <Button className="primary" disabled={busy || !connected || review.processState !== 'exited' || saved} onClick={() => { void confirm(); }}>确认已核对执行效果</Button>
    </>}
    {saved && <p role="status">核对已保存，等待任务状态同步。</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

const confirmation = { reply: '回复已受理', skip: '已确认跳过', stop: '停止请求已受理', newWindow: '已授权新处理窗口' };

export function HumanBlockers({ roomId, blockers, connected, expiredTaskIds = [], availableHostApprovalIds = [],
  inlineClarification, onClarificationReply, composerRef, dismissed }: {
  roomId: string; blockers: WebBlocker[]; connected: boolean; expiredTaskIds?: readonly string[]; availableHostApprovalIds?: readonly string[];
  inlineClarification?: WebBlocker | undefined; onClarificationReply?: () => void;
  composerRef?: RefObject<HTMLTextAreaElement | null>; dismissed?: Set<string>;
}) {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [extra, setExtra] = useState('');
  const [minutes, setMinutes] = useState('180');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const closed = useRef(new Set<string>());
  const draftKey = useRef('');
  const replyInput = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const triggers = useRef(new Map<string, HTMLElement>());
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const identities = useRef(new Map<string, string>());
  const key = (request: WebBlocker) => JSON.stringify([roomId, request.source?.roomId, request.taskId, request.id, request.version]);
  const inlineKey = inlineClarification && onClarificationReply ? key(inlineClarification) : undefined;
  const pending = blockers.filter(request => request.status === 'open' && !acknowledged.includes(key(request)));
  const skipped = blockers.filter(request => request.status === 'skipped');
  const active = pending.find(request => key(request) === activeKey);
  const next = !availableHostApprovalIds.length && pending.find(request =>
    key(request) !== inlineKey && !closed.current.has(key(request)) && !dismissed?.has(key(request)));
  const show = (request: WebBlocker) => {
    const id = key(request);
    opener.current = triggers.current.get(id) ?? null;
    if (draftKey.current !== id) {
      draftKey.current = id;
      setText(''); setExtra(''); setMinutes('180'); setError('');
    }
    setActiveKey(id);
  };
  const close = () => {
    if (!active || !activeKey) return;
    closed.current.add(activeKey);
    if (active.kind === 'decision') dismissed?.add(activeKey);
    setActiveKey(null);
  };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (active) return;
    if (next) show(next);
    else setActiveKey(null);
  }, [activeKey, !!active, next && key(next)]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const decide = async (request: WebBlocker, action: WebBlockerAction) => {
    if (inFlight.current || !connected) return;
    if (action.requiresText && !text.trim()) { setError('请填写明确回复。'); return; }
    const extraOrdinary = extra ? Number(extra) : undefined;
    const newWindowMs = action.allowsNewWindowMs ? Number(minutes) * 60_000 : undefined;
    if (action.allowsExtraOrdinary && extraOrdinary !== undefined && (!Number.isSafeInteger(extraOrdinary) || extraOrdinary <= 0)) { setError('追加额度应为正整数。'); return; }
    if (action.allowsNewWindowMs && (!Number.isSafeInteger(newWindowMs) || newWindowMs! <= 0)) { setError('请填写有效的新处理时长。'); return; }
    const payload = { taskId: request.taskId, blockerId: request.id, blockerVersion: request.version, actionId: action.id,
      ...(action.requiresText ? { text: text.trim() } : {}), ...(action.allowsExtraOrdinary && extraOrdinary !== undefined ? { extraOrdinary } : {}),
      ...(newWindowMs !== undefined ? { newWindowMs } : {}) };
    const serialized = JSON.stringify(payload);
    const id = identities.current.get(serialized) ?? crypto.randomUUID(); identities.current.set(serialized, id);
    inFlight.current = true; setBusy(true); setError('');
    try {
      await api(`/rooms/${encodeURIComponent(roomId)}/blocker-decision`, { id, ...payload });
      if (mounted.current) {
        setAcknowledged(previous => [...previous, key(request)]);
        setActiveKey(current => current === key(request) ? null : current);
        setNotice(confirmation[action.id]);
      }
    } catch (cause) {
      if (mounted.current && draftKey.current === key(request)) setError(cause instanceof Error ? cause.message : '回复未确认，请重试。');
    }
    finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  };
  if (!pending.length && !skipped.length && !notice) return null;
  const isInline = inlineKey === activeKey;
  const actions = active?.actions ?? [];
  const reply = actions.find(action => action.id === 'reply');
  const skipContent = reply && actions.find(action => action.id === 'skip');
  const renew = actions.find(action => action.id === 'newWindow');
  const expired = (request: WebBlocker) => request.scope !== 'cleanup' && expiredTaskIds.includes(request.taskId);
  const button = (action: WebBlockerAction, primary = false) => active && <Button key={action.id}
    disabled={busy || !connected || (action.requiresText && !text.trim())}
    aria-describedby={action === skipContent ? 'skip-question-effect' : undefined}
    className={primary ? 'primary' : action.id === 'stop' ? 'danger' : ''}
    onClick={() => { void decide(active, action); }}>{action === skipContent ? '跳过此项' : action.label}</Button>;
  const response = <label>明确回复<textarea ref={replyInput} aria-label="决定回复" maxLength={32000} value={text}
    onChange={event => setText(event.target.value)} disabled={busy} /></label>;
  const duration = <label>新处理时长（分钟）<input aria-label="新处理时长（分钟）" type="number" min="1" value={minutes}
    onChange={event => setMinutes(event.target.value)} disabled={busy} /></label>;
  return <div className="human-blockers" role="region" aria-label="待处理请求">
    {notice && <p className="question-confirmed" role="status">{notice}</p>}
    {!active && pending.some(request => request.requiredHuman && expired(request))
      && <p role="status">自动处理窗口已耗尽，仍等待你的明确回复。</p>}
    {skipped.map(request => <p key={key(request)} role="status">已按你的明确授权跳过内容：{request.question}。
      {pending.some(item => item.scope === 'cleanup') && '未决执行效果仍需单独核对。'}</p>)}
    {pending.map(request => {
      const id = key(request);
      const inline = id === inlineKey;
      const approval = request.operation?.approvalId && availableHostApprovalIds.includes(request.operation.approvalId);
      const replyable = request.actions.some(action => action.id === 'reply');
      const label = approval ? '其他命令操作' : request.title;
      return <div key={id} className="question-entry" role={replyable ? 'status' : undefined}>
        {inline && <Button className="question-reply" onClick={onClarificationReply} disabled={!connected}>
          <MessageCircleQuestion size={17} aria-hidden="true" />回复问题</Button>}
        {(!inline || request.actions.some(action => action.id !== 'reply')) && <Button
          ref={element => { if (element) triggers.current.set(id, element); else triggers.current.delete(id); }}
          className={inline ? 'question-more' : replyable ? 'question-reply' : undefined}
          aria-haspopup="dialog" aria-expanded={activeKey === id} onClick={() => show(request)}
          aria-label={inline ? '其他处理方式' : `${request.title}：${request.question}`}>
          {!inline && (replyable ? <MessageCircleQuestion size={17} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />)}
          {inline ? <><Ellipsis size={18} aria-hidden="true" /><span>其他处理方式</span></> : label}
          {request.source && <span>{request.source.roomTitle}</span>}
          {replyable && !inline && <ChevronRight size={14} aria-hidden="true" />}
        </Button>}
      </div>;
    })}
    <Dialog.Root open={!!active} onOpenChange={open => { if (!open) close(); }}>
      <Dialog.Portal><Dialog.Backdrop className="host-approval-backdrop" />
        <Dialog.Popup className="host-approval-dialog question-dialog" aria-busy={busy}
          initialFocus={type => type === 'touch' || isInline ? true : replyInput.current ?? true}
          finalFocus={() => opener.current?.isConnected ? opener.current : composerRef?.current ?? true}>
          <div className="host-approval-heading"><Dialog.Title>{isInline ? '其他处理方式' : active?.title}</Dialog.Title>
            <Dialog.Close aria-label="暂时关闭处理提示"><X size={18} /></Dialog.Close></div>
          {active && <div className="question-body" key={key(active)}>
            <Dialog.Description className="question-text">{active.question}</Dialog.Description>
            {active.code && <p role="status">失败码 <code>{active.code}</code></p>}
            {active.source && <p>来源会话：{active.source.roomTitle}</p>}
            {expired(active) && <p role="status">自动处理窗口已耗尽，仍等待你的明确回复。</p>}
            {active.scope === 'cleanup' && <p>关闭提示不会释放资源，也不会批准新命令。</p>}
            {active.operation && !active.operation.approvalId
              ? <OperationReviewPanel roomId={active.source?.roomId ?? roomId} blocker={active} connected={connected} />
              : active.scope === 'cleanup' ? <p>执行资源仍被占用，实际执行结算后会自动继续等待的命令。</p> : <>
              {active.operation?.approvalId ? <>
                <p>请在宿主授权卡片核对完整命令并明确批准或拒绝。已过期的授权不能继续执行。</p>
                {availableHostApprovalIds.includes(active.operation.approvalId)
                  ? <Button disabled={busy} onClick={close}>查看宿主授权卡片</Button>
                  : <p>原授权当前不可用。你可以跳过此命令或停止任务。</p>}
              </> : <>
                {!isInline && actions.some(action => action.requiresText) && response}
                {actions.some(action => action.allowsExtraOrdinary) && <label>追加执行额度<input aria-label="追加执行额度" type="number"
                  min="1" step="1" value={extra} onChange={event => setExtra(event.target.value)} disabled={busy} /></label>}
                {renew && (reply ? <details className="question-window">
                  <summary>调整处理时长</summary>
                  {isInline && response}{duration}
                  {button(renew)}
                </details> : duration)}
              </>}
              {error && <p role="alert">{error}</p>}
              {busy && <p role="status">正在提交…</p>}
              {skipContent && <p id="skip-question-effect" className="question-skip-effect">
                跳过此项将授权团队省略相关内容。稍后处理会保留待办。
              </p>}
              <div className="question-actions">
                {reply && <Dialog.Close disabled={busy}>稍后处理</Dialog.Close>}
                {actions.filter(action => action.id !== 'reply' && action.id !== 'newWindow').map(action => button(action))}
                {reply ? !isInline && button(reply, true) : renew && button(renew, true)}
              </div>
            </>}
          </div>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  </div>;
}
