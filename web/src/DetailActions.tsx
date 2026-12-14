import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type SetStateAction, type ReactNode } from "react";
import { Button } from "@base-ui/react/button";
import { ArrowDownToLine, Copy, LoaderCircle, X } from "lucide-react";
import { IconButton } from "./ui";
import { safeDownloadName, type DetailDocument } from "./detail-document";

/** Only a user gesture invokes this browser-local transfer. */
export function downloadDetailDocument(value: DetailDocument): void {
  const revoke = URL.revokeObjectURL.bind(URL);
  let url: string | undefined;
  let anchor: HTMLAnchorElement | undefined;
  try {
    url = URL.createObjectURL(new Blob([value.content], { type: value.mimeType }));
    anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = safeDownloadName(value.name);
    anchor.hidden = true;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor?.remove();
    if (url) {
      const objectURL = url;
      // Let the browser consume the download before releasing its backing data.
      setTimeout(() => revoke(objectURL), 1000);
    }
  }
}

function sameDocument(left: DetailDocument | null, right: DetailDocument | null) {
  return left === right || !!left && !!right && left.id === right.id
    && left.name === right.name && left.content === right.content
    && left.mimeType === right.mimeType;
}

type Subject = "成稿" | "原件" | "旧版" | "核验报告" | "任务记录" | "消息记录" | "成员记录" | "详情";
interface View { document: DetailDocument | null; targetName: string }
interface Feedback { kind: "success" | "error"; text: string }
interface Request { view: View; feedback?: Feedback }
const Transfers = createContext<[Request | null, Dispatch<SetStateAction<Request | null>>] | null>(null);

// Each panel has one receipt, shared by file, record and comparison actions.
export function TransferScope({ children }: { children: ReactNode }) {
  const state = useState<Request | null>(null);
  const [latest, setLatest] = state;
  useEffect(() => {
    if (latest?.feedback?.kind !== "success") return;
    const timeout = setTimeout(() => setLatest(current => current === latest ? null : current), 2500);
    return () => clearTimeout(timeout);
  }, [latest]);
  return <Transfers.Provider value={state}>{children}</Transfers.Provider>;
}

function useDetailTransfer(value: DetailDocument | null, subject: Subject, qualifier = "") {
  const targetName = subject + qualifier;
  const verb = subject.endsWith("记录") || subject === "详情" ? "导出" : "下载";
  const [latest, setLatest] = useContext(Transfers)!;
  const mounted = useRef(false);
  const current = useRef<View>({ document: value, targetName });
  // Object-only snapshot polling preserves feedback. A changed document gets a
  // fresh identity, including when the user later returns to an earlier view.
  if (current.current.targetName !== targetName || !sameDocument(current.current.document, value))
    current.current = { document: value, targetName };
  const view = current.current;
  const pending = useRef<Request | null>(null);
  const [copying, setCopying] = useState<Request | null>(null);
  const visibleFeedback = latest?.view === view ? latest.feedback : null;
  const busy = copying?.view === view;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; pending.current = null; };
  }, []);
  // A later copy or download wins, even if the first clipboard operation resolves last.
  const finish = (request: Request, feedback: Feedback) =>
    setLatest(current => current === request ? { ...request, feedback } : current);

  const copy = async () => {
    const captured = view.document;
    if (!captured || pending.current?.view === view) return;
    const request = { view };
    pending.current = request;
    setCopying(request);
    setLatest(request);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(captured.content);
      if (mounted.current && current.current === view && pending.current === request) {
        finish(request, { kind: "success", text: `已复制${targetName}` });
      }
    } catch {
      if (mounted.current && current.current === view && pending.current === request) {
        finish(request, { kind: "error", text: `${targetName}复制失败，请重试或${verb}` });
      }
    } finally {
      if (pending.current === request) pending.current = null;
      if (mounted.current) setCopying((previous) => previous === request ? null : previous);
    }
  };
  const exportFile = () => {
    if (!view.document) return;
    const request = { view };
    setLatest(request);
    try {
      downloadDetailDocument(view.document);
      finish(request, { kind: "success", text: `已开始${verb}${targetName}` });
    } catch {
      finish(request, { kind: "error", text: `${targetName}${verb}失败，请重试` });
    }
  };

  const actions = <>
    <Button className={subject === "成稿" ? "result-link publication-copy" : "result-link"}
      aria-label={`复制${targetName}`} disabled={!value || busy} onClick={() => { void copy(); }}>
      {busy ? <LoaderCircle size={15} className="spin" /> : <Copy size={15} />}复制{subject}
    </Button>
    <Button className="result-link" aria-label={verb + targetName} disabled={!value} onClick={exportFile}>
      <ArrowDownToLine size={15} />{verb}{subject}
    </Button>
  </>;
  return { actions, exportFile, feedback: visibleFeedback &&
    <div className={`detail-action-feedback${visibleFeedback.kind === "error" ? " is-error" : ""}`}
      role={visibleFeedback.kind === "error" ? "alert" : "status"} aria-live={visibleFeedback.kind === "error" ? "assertive" : "polite"}>
      {visibleFeedback.text}
    </div> };
}

export function FileDownload({ document, subject, qualifier = "" }: {
  document: DetailDocument;
  subject: "原件" | "核验报告" | "旧版";
  qualifier?: string;
}) {
  const { exportFile, feedback } = useDetailTransfer(document, subject, qualifier);
  const iconOnly = subject === "原件";
  return <>
    <Button className={iconOnly ? "icon-button" : "result-link"}
      aria-label={`下载${subject}${qualifier}`} onClick={exportFile}>
      <ArrowDownToLine size={15} />
      {!iconOnly && `下载${subject}${subject === "核验报告" ? qualifier : ""}`}
    </Button>
    {feedback}
  </>;
}

export function TransferActions({ document, subject, qualifier }: {
  document: DetailDocument;
  subject: "成稿" | "任务记录" | "消息记录";
  qualifier?: string;
}) {
  const { actions, feedback } = useDetailTransfer(document, subject, qualifier);
  return <>{actions}{feedback}</>;
}

export function DetailActions({ document: value, subject, onClose, children }: {
  document: DetailDocument | null;
  subject?: "成稿" | "原件" | "核验报告" | "成员记录" | undefined;
  onClose: () => void;
  children: ReactNode;
}) {
  // Task and message records have their own section, away from the reader's copy.
  const { actions, feedback } = useDetailTransfer(subject ? value : null, subject ?? "详情");
  return <>
    <header className="details-header">
      {children}
      <div className="detail-header-actions">
        {(subject || !value) && actions}
        <IconButton label="关闭详情" onClick={onClose}><X size={17} /></IconButton>
      </div>
    </header>
    {feedback}
  </>;
}
