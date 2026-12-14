import { useState } from "react";
import { Button } from "@base-ui/react/button";
import { ArrowDownToLine, ArrowUpRight, GitCompareArrows } from "lucide-react";
import type { Artifact } from "../../src/types";
import type { RoomSnapshot, WebTask } from "../../src/web/contracts";
import type { DetailTarget } from "./ResultLinks";
import { artifactDocument, isPublishedArtifact } from "./detail-document";
import { downloadDetailDocument } from "./DetailActions";
import { MessageText } from "./MessageText";

type Open = (target: DetailTarget) => void;

function Source({ value }: { value: string }) {
  return /^https?:\/\//i.test(value) && URL.canParse(value)
    ? <a href={value} target="_blank" rel="noopener noreferrer">{value} <ArrowUpRight size={14} /></a>
    : <code>{value}</code>;
}

export function ReportSources({ task, artifact, onOpen }: { task: WebTask; artifact: Artifact; onOpen: Open }) {
  if (!artifact.sourceItems?.length) return null;
  const documents = new Map<string, number>();
  return <details className="report-references">
    <summary>依据与来源（{artifact.sourceItems.length} 项）</summary>
    {artifact.sourceItems.map((item, index) => {
      // The report table assigns one D-number to each distinct receipt/document pair.
      const key = JSON.stringify([item.sourceEvidenceId, item.sourceDocId]);
      if (!documents.has(key)) documents.set(key, documents.size + 1);
      const file = task.artifacts.find(other => other.sourceEvidence?.sourceEvidenceId === item.sourceEvidenceId);
      return <div className="board-entry" key={index}>
        <strong>D{documents.get(key)} · {item.status}</strong>
        <p>{item.text}</p>
        <Source value={item.sourceDocId} />
        <p>依据编号 <code>{item.sourceEvidenceId}</code></p>
        {file && file.id !== artifact.id && <Button className="result-link"
          onClick={() => onOpen({ taskId: task.id, artifactId: file.id })}>查看依据 {file.name}</Button>}
      </div>;
    })}
  </details>;
}

const kindNames = { evidence: "依据", hypothesis: "假设", opinion: "意见", decision: "决定", deadEnd: "已排除" };

export function TaskSources({ snapshot, task, onAgent, onOpen }: {
  snapshot: RoomSnapshot; task: WebTask; onAgent: (id: string) => void; onOpen: Open;
}) {
  if (!task.board.length) return null;
  return <section className="report-references result-evidence" aria-label="依据">
    <details>
      <summary>依据与共享记录（{task.board.length}）</summary>
      {task.board.map(entry => <div className="board-entry" key={entry.id}>
        <strong>{snapshot.agents.find(agent => agent.id === entry.author)?.name ?? entry.author} · {kindNames[entry.kind]}</strong>
        <MessageText text={entry.text} agents={snapshot.agents} onAgent={onAgent} />
        {entry.sources.map((source, index) => {
          const file = task.artifacts.find(item => item.id === source);
          return file
            ? <Button className="result-link" key={index} onClick={() => onOpen({ taskId: task.id, artifactId: file.id })}>查看来源 {file.name}</Button>
            : <div key={index}><Source value={source} /></div>;
        })}
      </div>)}
    </details>
  </section>;
}

function precedingReport(snapshot: RoomSnapshot, task: WebTask, artifact: Artifact) {
  if (artifact.replacesArtifactId) {
    const previous = task.artifacts.find(item => item.id === artifact.replacesArtifactId);
    if (previous && previous.id !== artifact.id && (!artifact.documentId || artifact.documentId === (previous.documentId ?? previous.id)))
      return { previous, taskId: task.id };
    return;
  }
  const source = task.sourceArtifact;
  // A source used for extraction or multiple outputs does not identify a unique revision.
  if (!source || source.purpose === "extract" || task.currentArtifactIds?.length !== 1 || !isPublishedArtifact(task, artifact)) return;
  const previous = snapshot.tasks.find(other => other.id === source.sourceTaskId)?.artifacts.find(item => item.id === source.artifactId);
  if (previous && (previous.revision ?? 1) === source.revision && (previous.documentId ?? previous.id) === source.documentId)
    return { previous, taskId: source.sourceTaskId };
}

// Display one changed range. Skip only equal leading/trailing lines, including their original line endings.
function ChangedRange({ previous, current }: { previous: Artifact; current: Artifact }) {
  if (previous.content === current.content) return <p>两版正文相同</p>;
  const before = previous.content.split(/(?<=\n)/), after = current.content.split(/(?<=\n)/);
  let start = 0, end = 0;
  const shorter = Math.min(before.length, after.length);
  while (start < shorter && before[start] === after[start]) start++;
  while (start + end < shorter && before.at(-end - 1) === after.at(-end - 1)) end++;
  return <>
    {(start > 0 || end > 0) && <p>已省略首尾相同的行，变更从第 {start + 1} 行开始。</p>}
    <strong>旧版 · {previous.name}</strong>
    <pre aria-label="旧版变更范围" tabIndex={0}><del>{before.slice(start, before.length - end).join("") || "（无内容）"}</del></pre>
    <strong>新版 · {current.name}</strong>
    <pre aria-label="新版变更范围" tabIndex={0}><ins>{after.slice(start, after.length - end).join("") || "（无内容）"}</ins></pre>
  </>;
}

export function ReportComparison({ snapshot, task, artifact }: { snapshot: RoomSnapshot; task: WebTask; artifact: Artifact }) {
  const [expanded, setExpanded] = useState(false);
  const baseline = precedingReport(snapshot, task, artifact);
  if (!baseline) return null;
  return <section className="report-comparison">
    <Button className="result-link" aria-label="版本对照" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <GitCompareArrows size={15} /> 版本对照
    </Button>
    {expanded && <div>
      <ChangedRange previous={baseline.previous} current={artifact} />
      <Button className="result-link" aria-label={`下载旧版 ${baseline.previous.name}`}
        onClick={() => downloadDetailDocument(artifactDocument(baseline.previous, baseline.taskId))}>
        <ArrowDownToLine size={15} /> 下载旧版
      </Button>
    </div>}
  </section>;
}
