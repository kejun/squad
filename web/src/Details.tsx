import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@base-ui/react/button";
import { Tabs } from "@base-ui/react/tabs";
import { Collapsible } from "@base-ui/react/collapsible";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Circle,
  CircleAlert,
  FileText,
  Layers,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Terminal,
} from "lucide-react";
import type { ArtifactReference, ArtifactSourceMetadata, Message } from "../../src/types";
import { coordinatorNotice, normalizeCoordinatorReportText } from "./coordinator-report-presentation";
import type {
  ExecutionEvent,
  RoomSnapshot,
  WebAgent,
  WebWork,
  WebTask,
} from "../../src/web/contracts";
import {
  AgentAvatar,
  agentStatus,
  phaseLabel,
  Scroll,
  time,
} from "./ui";
import { MessageText } from "./MessageText";
import type { DetailTarget } from "./ResultLinks";
import { artifactsForAgent, referenceAvailability, messageArtifacts, taskArtifacts } from "./ResultLinks";
import { DetailActions, FileDownload, TransferActions, TransferScope } from "./DetailActions";
import { artifactDocument, buildDetailDocument, isPublishedArtifact, latestFinal, publicationText, requestFees, type DetailDocument } from "./detail-document";
import { ReportComparison, ReportSources, TaskSources } from "./ReportReferences";
import { compactGoal, finalLabel, outcomeTone, statusContent, TaskProgress, type RevisionPrompt } from "./TaskProgress";
import { HostRetryButton } from './HostRetryButton';

const kindLabel: Record<WebWork["kind"], string> = {
  interpretation: "理解输入",
  owner: "执行任务",
  assistance: "协助成员",
  check: "检查交付",
  facilitator: "协调任务",
  discussionSummary: "汇总讨论",
  tool: "调用工具",
  cancel: "取消执行",
};
const statusLabel: Record<WebWork["status"], string> = {
  pending: "待执行",
  inflight: "执行中",
  done: "已结束",
  cancelled: "已取消",
  uncertain: "待核对",
};
const traceLabel: Record<string, string> = {
  CLAIM: "领取工作",
  CONSUME: "发起请求",
  HELP: "请求成员协助",
  RECORD_RESULT: "保存协助结果",
  HELP_RESULT: "接收协助结果",
  DELIVER: "提交交付",
  CHECK_RESULT: "检查交付",
  STOP: "停止任务",
  SETTLE: "结算执行",
  CONTINUE: "继续任务",
  WORK_FAILED: "执行失败",
  RECOVER: "恢复任务",
  USER_INPUT: "收到补充",
  BOUNDARY: "应用补充",
  HUMAN_DECISION: "收到用户决定",
  COORDINATE: "协调任务",
  REGENERATE_MODEL_OUTPUT: "重新生成模型输出",
  MODEL_OUTPUT_REPAIR: "修正模型输出格式",
  INTERPRETATION_RESULT: "保存输入理解",
  INPUT_INTERPRETED: "输入理解完成",
};
function EventIcon({ event }: { event: ExecutionEvent }) {
  return event.kind === "error" ? (
    <CircleAlert size={13} />
  ) : event.kind === "output" || event.kind === "tool-result" ? (
    <Check size={13} />
  ) : event.kind === "tool-start" ? (
    <Terminal size={13} />
  ) : (
    <Circle size={9} />
  );
}
function quotaUsage(used: number, limit: number) {
  return limit === Number.MAX_SAFE_INTEGER ? `已用 ${used} 次` : `${used} / ${limit}`;
}
function ModelFees({ task }: { task: WebTask }) {
  const { subtotal, summary, items, note } = requestFees(task);
  return <>
    <section className="model-fees" aria-label="模型费用">
      <div className="task-info"><h3>模型费用</h3><span>{summary}</span></div>
      <div className="task-info"><span>已知费用小计</span><strong>{subtotal}</strong></div>
      {items.length > 1 && <details>
        <summary>查看 {items.length} 次调用明细</summary>
        <ol>{items.map((item, index) => <li key={index}>{item}</li>)}</ol>
      </details>}
      <p>{note}</p>
    </section>
    <section className="model-quota" aria-label="额度使用">
      <h3>额度使用</h3>
      <div className="task-info"><span>执行额度</span><strong>{quotaUsage(task.usage.ordinary, task.limits.ordinary)}</strong></div>
      {task.deliveryReport !== "summary" && <div className="task-info">
        <span>核检额度</span><strong>{quotaUsage(task.usage.checks, task.limits.checks)}</strong>
      </div>}
    </section>
  </>;
}

interface DetailsProps {
  snapshot: RoomSnapshot | null;
  agent: WebAgent | null;
  onClose: () => void;
  connected: boolean;
  target?: DetailTarget | undefined;
  onAgent?: ((id: string) => void) | undefined;
  revision?: RevisionPrompt | undefined;
  onReference?: ((reference: ArtifactReference & { name: string }) => void) | undefined;
}

export function Details(props: DetailsProps) {
  return <TransferScope><DetailPanel {...props} /></TransferScope>;
}

function DetailPanel({
  snapshot,
  agent,
  onClose,
  connected,
  target,
  onAgent,
  onReference,
  revision,
}: DetailsProps) {
  const [tab, setTab] = useState("process");
  const [trail, setTrail] = useState<DetailTarget[]>([]);
  const focused = trail.at(-1) ?? target;
  const open = (item: DetailTarget) => setTrail(previous => [...previous, item]);
  const task =
    focused ? snapshot?.tasks.find((task) => task.id === focused.taskId)
      : snapshot?.tasks.find((task) => task.id === snapshot.activeTaskId) ?? snapshot?.tasks.at(-1);
  const works =
    snapshot?.works.filter(
      (work) => work.agentId === agent?.id && work.kind !== "cancel",
    ) ?? [];
  const artifacts = agent ? artifactsForAgent(snapshot, agent.id) : [];
  const otherGaps = task?.deliveryGaps?.filter(gap => !task.publicationReview?.findings
    .some(item => item.criterionId === gap.criterionId && item.reason === gap.reason));
  const detailDocument = useMemo(() => focused ? null : buildDetailDocument(snapshot, { agent, tab }),
    [snapshot, agent, tab, focused]);
  if (focused) return <ResultDetails snapshot={snapshot} target={focused} connected={connected} onClose={onClose} onAgent={onAgent} onReference={onReference} revision={revision}
    onOpen={open} onBack={() => setTrail(previous => previous.length ? previous.slice(0, -1) :
      [{ taskId: focused.taskId, ...(focused.messageId ? { messageId: focused.messageId } : {}) }])} />;
  return (
    <aside
      className="details"
      aria-label={agent ? `${agent.name}的执行过程` : "任务详情"}
    >
      <DetailActions document={detailDocument} subject={agent ? "成员记录" : undefined} onClose={onClose}>
        <span>
          <Layers size={15} /> {agent ? "成员详情" : "任务详情"}
        </span>
      </DetailActions>
      {agent ? (
        <>
          <div className="agent-profile">
            <AgentAvatar agent={agent} />
            <div>
              <h2>{agent.name}</h2>
              <span className="profile-id">{agent.id}</span>
            </div>
            <span
              className={`status-label ${agentStatus(agent.id, snapshot, connected) === "执行中" ? "active" : ""}`}
            >
              <i />
              {agent.retired
                ? "已移除"
                : agentStatus(agent.id, snapshot, connected)}
            </span>
          </div>
          <p className="agent-description">{agent.instructions}</p>
          <div className="agent-meta">
            <span>模型</span>
            <code>{agent.model ?? "未配置"}</code>
          </div>
          <Tabs.Root
            className="detail-tabs"
            value={tab}
            onValueChange={(value) => setTab(String(value))}
          >
            <Tabs.List className="tab-list">
              <Tabs.Tab value="process">
                执行过程 <span>{works.length}</span>
              </Tabs.Tab>
              <Tabs.Tab value="artifacts">
                产物 <span>{artifacts.length}</span>
              </Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel className="tab-panel" value="process">
              <Scroll>
                {works.length ? (
                  <div className="work-list">
                    {works.map((work, index) => {
                      const events =
                        snapshot?.events.filter(
                          (event) => event.workId === work.id,
                        ) ?? [];
                      return (
                        <section className="work" key={work.id}>
                          <div className="work-heading">
                            <span
                              className={`work-marker ${work.status}`}
                              aria-hidden="true"
                            >
                              {work.status === "inflight" ? (
                                <LoaderCircle size={13} className="spin" />
                              ) : work.status === "done" ? (
                                <Check size={12} />
                              ) : (
                                <Circle size={8} />
                              )}
                            </span>
                            <h3>{kindLabel[work.kind]}</h3>
                            <span className="work-count">
                              {String(index + 1).padStart(2, "0")}
                            </span>
                          </div>
                          <div className="work-body">
                            <p className="work-reason">{work.reason}</p>
                            <div className="work-status">
                              <span>
                                {connected
                                  ? statusLabel[work.status]
                                  : "连接中断，状态待同步"}
                              </span>
                              <span>
                                请求 {work.requestCount} 次
                                {work.attempt > 1
                                  ? ` · 第 ${work.attempt} 次尝试`
                                  : ""}
                              </span>
                            </div>
                            <div className="events">
                              {snapshot?.failedSandboxCommands?.filter(command => command.workId === work.id).map(command =>
                                <HostRetryButton key={`${snapshot.room.id}:${command.operationId}`} roomId={snapshot.room.id} command={command} connected={connected} />)}
                              {events.map((event) => (
                                <Collapsible.Root
                                  className={`execution-event ${event.kind}`}
                                  key={event.id}
                                >
                                  <Collapsible.Trigger className="event-trigger">
                                    <span className="event-icon">
                                      <EventIcon event={event} />
                                    </span>
                                    <span>{event.title}</span>
                                    <time>{time(event.at)}</time>
                                    <ChevronDown
                                      size={12}
                                      className="collapse-arrow"
                                    />
                                  </Collapsible.Trigger>
                                  <Collapsible.Panel className="event-panel">
                                    <pre>{event.detail || "没有附加内容"}</pre>
                                    <div className="source-reference">
                                      来源：
                                      {work.kind === "assistance"
                                        ? "成员协助请求"
                                        : "任务执行"}{" "}
                                      · 轮次 {work.epoch}
                                    </div>
                                  </Collapsible.Panel>
                                </Collapsible.Root>
                              ))}
                            </div>
                            {!events.length && (
                              <p className="no-record">
                                {work.status === "pending"
                                  ? "等待调度后显示执行记录"
                                  : "此操作暂无详细记录"}
                              </p>
                            )}
                          </div>
                        </section>
                      );
                    })}
                  </div>
                ) : (
                  <div className="detail-empty">
                    <Terminal size={26} strokeWidth={1.3} />
                    <h3>还没有执行记录</h3>
                  </div>
                )}
              </Scroll>
            </Tabs.Panel>
            <Tabs.Panel className="tab-panel" value="artifacts">
              <Scroll>
                <Artifacts artifacts={artifacts} onOpen={(artifact) => open({ taskId: artifact.taskId, artifactId: artifact.id })} />
              </Scroll>
            </Tabs.Panel>
          </Tabs.Root>
          {!connected && (
            <div className="detail-foot" role="status">
              连接中断，等待重新连接
            </div>
          )}
        </>
      ) : (
        <Scroll>
          <div className="task-details">
            <TaskHeading goal={task?.goal ?? "从一条消息开始"} />
            <span className="task-state" data-outcome={task?.outcome} data-tone={task && statusContent(task, connected).tone}>
              {connected ? phaseLabel(task) : "连接中断"}
            </span>
            {task && snapshot && detailDocument && (
              <>
                <TaskProgress task={task} agents={snapshot.agents} revision={revision} />
                <TaskResults snapshot={snapshot} task={task} onOpen={open} onAgent={onAgent ?? noAgentAction} />
                <RecordHeading document={detailDocument} />
                <div className="task-info">
                  <span>负责人</span>
                  <strong>
                    {snapshot?.agents.find((agent) => agent.id === task.owner)
                      ?.name ?? task.owner}
                  </strong>
                </div>
                <ModelFees task={task} />
                {task.stage && <section className="task-log" aria-label="阶段进度">
                  <h3 className="detail-section-heading">{task.stage.name}</h3>
                  {task.stage.queue && <p>在途 {task.stage.queue.active} · 排队 {task.stage.queue.queued} · 已结算 {task.stage.queue.settled}</p>}
                  {task.stage.reason && <p className="task-reason">{task.stage.reason}</p>}
                  {!!task.stage.results.length && <details>
                    <summary>阶段成果（{task.stage.results.length}）</summary>
                    {task.stage.results.map(result => <div className="board-entry" key={result.id}>
                      <span>{result.name}</span>
                      {result.reason ? <p>{result.reason}</p> : !result.usable && <p>需更新或补查</p>}
                      {!!result.artifactIds.length && <Artifacts
                        artifacts={task.artifacts.filter(artifact => result.artifactIds.includes(artifact.id))
                          .map(artifact => ({ ...artifact, taskId: task.id }))}
                        onOpen={artifact => open({ taskId: task.id, artifactId: artifact.id })} />}
                    </div>)}
                  </details>}
                </section>}
                {otherGaps?.length ? (
                  <Collapsible.Root className="task-log">
                    <Collapsible.Trigger>待补验收项 <ChevronDown size={14} /></Collapsible.Trigger>
                    <Collapsible.Panel>
                      <p className="task-reason">{task.reason}</p>
                      {otherGaps.map((gap, index) => (
                        <div className="board-entry" key={`${gap.candidateRevision}:${index}`}>
                          <p>{gap.reason}</p>
                          <small>候选 {gap.candidateRevision}</small>
                        </div>
                      ))}
                    </Collapsible.Panel>
                  </Collapsible.Root>
                ) : task.reason && <p className="task-reason">{task.reason}</p>}
                {!!task.inputAnalyses?.length && (
                  <Collapsible.Root className="task-log">
                    <Collapsible.Trigger>输入理解 <ChevronDown size={14} /></Collapsible.Trigger>
                    <Collapsible.Panel>
                      {task.inputAnalyses.map(input => (
                        <div className="board-entry" key={input.id}>
                          <span>{{ pending: "等待理解", inflight: "正在理解", resolved: "已理解", clarification: "等待澄清", failed: "理解失败", cancelled: "已取消" }[input.status]}</span>
                          <MessageText agents={snapshot?.agents ?? []} onAgent={onAgent ?? noAgentAction} text={input.spec?.objective ?? input.rawText} />
                          {input.spec && <MessageText agents={snapshot?.agents ?? []} onAgent={onAgent ?? noAgentAction} text={[
                            ...input.spec.constraints.map(item => `- 约束：${item}`),
                            ...input.spec.expectedOutputs.map(item => `- 交付：${item}`),
                            ...input.spec.acceptanceCriteria.map(item => `- 验收：${item}`),
                            ...(input.spec.clarification ? [input.spec.clarification] : []),
                          ].join("\n")} />}
                        </div>
                      ))}
                    </Collapsible.Panel>
                  </Collapsible.Root>
                )}
                <TaskEvents snapshot={snapshot} task={task} />
                <Collapsible.Root className="task-log">
                  <Collapsible.Trigger>
                    调度记录 <ChevronDown size={14} />
                  </Collapsible.Trigger>
                  <Collapsible.Panel>
                    {task.trace.map((trace, index) => (
                      <div className="trace-row" key={index}>
                        <span>{traceLabel[trace.event] ?? trace.event}</span>
                        <time>{time(trace.at)}</time>
                      </div>
                    ))}
                  </Collapsible.Panel>
                </Collapsible.Root>
              </>
            )}
          </div>
        </Scroll>
      )}
    </aside>
  );
}
function Artifacts({
  artifacts,
  onOpen,
  published,
  reportId,
}: {
  published?: boolean;
  reportId?: string | undefined;
  artifacts: { id: string; name: string; content: string; taskId: string }[];
  onOpen: (artifact: { id: string; taskId: string }) => void;
}) {
  if (!artifacts.length)
    return (
      <div className="artifact-empty">
        <FileText size={24} strokeWidth={1.3} />
        <p>暂无产物</p>
      </div>
    );
  return (
    <div className="artifact-list">
      {artifacts.map((artifact, index) => (
        <div className="artifact-item" key={`${artifact.taskId}:${artifact.id}`}>
          <FileText size={18} />
          <Button className="artifact-name" aria-label={`查看 ${artifact.name}`} onClick={() => onOpen(artifact)}>{artifact.name}</Button>
          {published ? <TransferActions document={artifactDocument(artifact, artifact.taskId)} subject="成稿"
            qualifier={artifacts.length > 1 ? ` ${index + 1} · ${artifact.name}` : ""} />
          : artifact.id !== reportId && <FileDownload document={artifactDocument(artifact, artifact.taskId)}
            subject="原件" qualifier={` ${artifact.name}`} />}
        </div>
      ))}
    </div>
  );
}

function SourceArtifactLink({ source, onOpen }: {
  source: ArtifactSourceMetadata | undefined;
  onOpen: (target: DetailTarget) => void;
}) {
  if (!source) return null;
  return <Button className="result-link" aria-label={`来源 ${source.name}`}
    onClick={() => onOpen({ taskId: source.sourceTaskId, artifactId: source.artifactId })}>
    来源 {source.name} · 第 {source.revision} 版
  </Button>;
}

function RecordHeading({ document, message = false }: { document: DetailDocument; message?: boolean }) {
  const subject = message ? "消息记录" : "任务记录";
  return <div className="task-record-heading">
    <h3>{subject}</h3>
    <p>包含内部过程和调度记录</p>
    <TransferActions document={document} subject={subject} />
  </div>;
}

function TaskEvents({ snapshot, task }: { snapshot: RoomSnapshot; task: WebTask }) {
  const events = snapshot.events.filter(event => event.taskId === task.id);
  if (!events.length) return null;
  return <details className="result-events" aria-label="执行记录">
    <summary>执行记录（{events.length}）</summary>
    {events.map(event => <details className={`result-event ${event.kind}`} key={event.id}>
      <summary><EventIcon event={event} /><span>{event.title}</span><time>{time(event.at)}</time></summary>
      <pre>{event.detail || "没有附加内容"}</pre>
    </details>)}
  </details>;
}

function TaskResults({ snapshot, task, message, historical, onOpen, onAgent }: {
  snapshot: RoomSnapshot;
  task: WebTask;
  message?: Message | undefined;
  historical?: boolean;
  onOpen: (target: DetailTarget) => void;
  onAgent: (id: string) => void;
}) {
  const delivery = taskArtifacts(task);
  const files = message ? messageArtifacts(snapshot, message).map(item => ({ ...item, taskId: task.id })) : delivery.current;
  const published = historical || message && message.kind !== "final" ? [] : files.filter(item => isPublishedArtifact(task, item));
  const other = files.filter(file => !published.includes(file));
  const manuscript = publicationText(snapshot, task, message);
  const open = (item: { id: string }) => onOpen({ taskId: task.id, ...(message && { messageId: message.id }), artifactId: item.id });
  return <>
    {!historical && <FrozenDelivery task={task} />}
    {message && !manuscript && <MessageText text={normalizeCoordinatorReportText(message.detailText ?? coordinatorNotice(message, snapshot.agents),
      message.author === 'facilitator' && message.kind === 'final')} agents={snapshot.agents} onAgent={onAgent} />}
    {(published.length > 0 || manuscript) && <section className="publication" aria-label="成稿">
      <h3>成稿</h3>
      {manuscript && <>
        <TransferActions document={manuscript} subject="成稿" />
        <MessageText text={manuscript.content} agents={snapshot.agents} onAgent={onAgent} />
      </>}
      {published.length > 0 && <Artifacts artifacts={published} published onOpen={open} />}
    </section>}
    {!message && !manuscript && !task.artifacts.length && !task.partitions?.length && <Artifacts artifacts={[]} onOpen={open} />}
    {other.length > 0 && <>
      <h3 className="detail-section-heading">{message ? "消息附件" : task.delivery?.status === "incomplete" ? "部分交付 · 核验记录与原始文件" : "任务文件"}</h3>
      <Artifacts artifacts={other} reportId={historical ? undefined : task.delivery?.reportArtifactId} onOpen={open} />
    </>}
    <SourceArtifactLink source={task.sourceArtifact} onOpen={onOpen} />
    <TaskSources snapshot={snapshot} task={task} onAgent={onAgent} onOpen={onOpen} />
    {!message && !!delivery.history.length && <details className="report-history">
      <summary>{task.publicationReview && task.publicationReview.status !== "approved" ? "未核准稿件与历史产物" : "历史产物"}（{delivery.history.length}）</summary>
      <Artifacts artifacts={delivery.history} reportId={historical ? undefined : task.delivery?.reportArtifactId} onOpen={open} />
    </details>}
  </>;
}

function TaskHeading({ goal }: { goal: string }) {
  const title = compactGoal(goal);
  return title === goal ? <h2>{goal}</h2> : <details className="task-goal">
    <summary><h2>{title}</h2><span>完整要求</span></summary>
    <p>{goal}</p>
  </details>;
}

function FrozenDelivery({ task }: { task: WebTask }) {
  const delivery = task.delivery;
  if (!delivery) return null;
  const report = task.artifacts.find(artifact => artifact.id === delivery.reportArtifactId);
  return <section className="delivery-notes" aria-label="冻结交付说明">
    <p>{delivery.status === 'complete' ? '已核验完整交付' : '部分交付，仍有缺失或未核验内容'}</p>
    <details>
      <summary>交付版本与核验范围</summary>
      <p>目标版本 {delivery.goalVersion} · 执行轮次 {delivery.epoch} · 交付版本 {delivery.revision}</p>
      <p>核验报告包含核验结论、失败、跳过与未决清理项。原件与历史另行保留。</p>
    </details>
    {report && <FileDownload document={artifactDocument(report, task.id)} subject="核验报告"
      qualifier={delivery.status === 'incomplete' ? '（部分交付）' : ''} />}
  </section>;
}

const noAgentAction = () => {};

function ReportNavigation({ onBack, available }: { onBack: () => void; available: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const navigation = useRef<HTMLDivElement>(null);
  const readingPosition = useRef(0);
  const viewport = () => navigation.current?.closest(".details")?.querySelector<HTMLElement>(".scroll-viewport");
  function toggle() {
    const area = viewport();
    // A report that fits entirely in the expanded pane has no new position to save.
    if (area && area.scrollHeight > area.clientHeight) {
      readingPosition.current = area.scrollTop / (area.scrollHeight - area.clientHeight);
    }
    setExpanded(!expanded);
  }
  // Reflow changes how far the reader can scroll. Keep their place in the same report.
  useLayoutEffect(() => {
    const area = viewport();
    if (area) area.scrollTop = readingPosition.current * (area.scrollHeight - area.clientHeight);
  }, [expanded]);

  return <div ref={navigation} className="report-navigation" data-expanded={expanded && available}>
    <Button autoFocus className="result-back" onClick={onBack}><ArrowLeft size={15} /> 返回详情</Button>
    {available && <Button className="report-expand result-link" onClick={toggle}>
      {expanded ? <><Minimize2 size={15} /> 还原布局</> : <><Maximize2 size={15} /> 展开阅读</>}
    </Button>}
  </div>;
}

function ResultDetails({ snapshot, target, onClose, onOpen, onBack, connected, onAgent, onReference, revision }: {
  snapshot: RoomSnapshot | null;
  target: DetailTarget;
  onClose: () => void;
  onOpen: (target: DetailTarget) => void;
  onBack: () => void;
  connected: boolean;
  onAgent?: ((id: string) => void) | undefined;
  revision?: RevisionPrompt | undefined;
  onReference?: ((reference: ArtifactReference & { name: string }) => void) | undefined;
}) {
  const task = snapshot?.tasks.find((item) => item.id === target.taskId);
  const message = target.messageId ? snapshot?.messages.find((item) => item.taskId === target.taskId && item.id === target.messageId) : undefined;
  const artifact = target.artifactId ? task?.artifacts.find((item) => item.id === target.artifactId) : undefined;
  const available = !!task && (!target.messageId || !!message) && (!target.artifactId || !!artifact);
  const historical = message?.kind === "final" && !!task && !!snapshot
    && (task.phase !== "ended" || latestFinal(snapshot, task)?.id !== message.id);
  const resultOutcome = historical && message ? task?.finalOutcomes?.[message.id] : task?.outcome;
  const reference = artifact && referenceAvailability(task, artifact);
  const author = artifact?.author ?? message?.author;
  const agent = snapshot?.agents.find((item) => item.id === author);
  const detailDocument = useMemo(() => buildDetailDocument(snapshot, { target }),
    [snapshot, target.taskId, target.messageId, target.artifactId]);
  const fileScope = !available || !artifact || !task ? undefined
    : !historical && isPublishedArtifact(task, artifact) ? "成稿"
    : artifact.id === task.delivery?.reportArtifactId ? "核验报告" : "原件";
  return (
    <aside className="details" aria-label={artifact ? "报告预览" : "结果详情"}>
      <DetailActions document={detailDocument} subject={fileScope} onClose={onClose}>
        <span><FileText size={15} /> {artifact ? "报告" : message ? "消息详情" : "任务详情"}</span>
      </DetailActions>
      {target.artifactId && <ReportNavigation key={target.artifactId} onBack={onBack} available={available} />}
      <Scroll>
        <div className="task-details result-details">
          {!available || !task || !snapshot || !detailDocument ? <p className="no-record">内容已不可用</p> : artifact ? <>
            <div className="report-heading"><h2>{artifact.name}</h2></div>
            {task.delivery && <p>
              {fileScope === "原件" ? "原始产物或历史资料，核验结论以核验报告为准" : fileScope}
              {fileScope === "核验报告" && task.delivery.status === "incomplete" && "（部分交付）"} · 目标版本 {artifact.goalVersion}
            </p>}
            {author && <p className="report-author">{agent?.name ?? author}</p>}
            {fileScope === "原件" && !task.delivery && <p className="report-original">原始文件{artifact.revision && ` · 第 ${artifact.revision} 版`}</p>}
            <div className="report-actions">
              <SourceArtifactLink source={task.sourceArtifact} onOpen={onOpen} />
              {onReference && reference === "available" && <Button className="result-link" aria-label="引用到新任务"
                onClick={() => onReference({ sourceTaskId: task.id, artifactId: artifact.id, name: artifact.name })}>
                引用到新任务
              </Button>}
              {reference === "tooLarge" && <p className="reference-limit">正文超过 32 KiB，无法引用到新任务。仍可下载原件。</p>}
            </div>
            <ReportComparison key={artifact.id} snapshot={snapshot} task={task} artifact={artifact} />
            <ReportSources task={task} artifact={artifact} onOpen={onOpen} />
            {/\.(?:md|markdown)$/i.test(artifact.name)
              ? <MessageText text={artifact.content} agents={onAgent ? snapshot?.agents ?? [] : []} onAgent={onAgent ?? noAgentAction} />
              : <pre className="report-plain"><code>{artifact.content}</code></pre>}
          </> : <>
            <TaskHeading goal={task.goal} />
            <span className="task-state" data-outcome={resultOutcome} data-tone={historical
              ? outcomeTone(resultOutcome)
              : statusContent(task, connected).tone}>{message?.kind === "final" ? finalLabel(task, message.id, !historical)
              : connected ? phaseLabel(task) : "连接中断"}</span>
            {!historical && <TaskProgress task={task} agents={snapshot.agents} revision={revision} />}
            <TaskResults snapshot={snapshot} task={task} message={message} historical={historical} onOpen={onOpen} onAgent={onAgent ?? noAgentAction} />
            <RecordHeading document={detailDocument} message={!!message} />
            {!historical && <ModelFees task={task} />}
            {!message && task.reason && <p className="task-reason">{task.reason}</p>}
            <TaskEvents snapshot={snapshot} task={task} />
            {!!task.trace.length && <details className="result-trace"><summary>调度记录</summary>
              {task.trace.map((trace, index) => <div className="trace-row" key={index}><span>{traceLabel[trace.event] ?? trace.event}</span><time>{time(trace.at)}</time></div>)}
            </details>}
          </>}
        </div>
      </Scroll>
      {!connected && <div className="detail-foot" role="status">连接中断，等待重新连接</div>}
    </aside>
  );
}
