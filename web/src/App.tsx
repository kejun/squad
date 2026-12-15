import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Button } from "@base-ui/react/button";
import { Popover } from "@base-ui/react/popover";
import { Tooltip } from "@base-ui/react/tooltip";
import { Dialog } from '@base-ui/react/dialog';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Archive,
  ArchiveRestore,
  AtSign,
  Bug,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Hash,
  Layers,
  LoaderCircle,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Plus,
  Square,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import type { ArtifactReference, ArtifactSourceMetadata, Message } from "../../src/types";
import { parseArtifactRequest } from "../../src/artifact-request";
import { coordinatorNotice } from './coordinator-report-presentation';
import { compactMessage } from "../../src/presentation";
import type { WebAgent, WebAssistance } from "../../src/web/contracts";
import { AssistanceRetry, assistanceRetrySubmission } from "./AssistanceRetry";
import { ApiError, api, useWorkspace } from "./api";
import { ResultLinks, type DetailTarget } from "./ResultLinks";
import { PanelSeparator, usePanelLayout } from "./PanelLayout";
import { Logo } from "./Logo";
import { AgentAvatar, agentStatus, IconButton, time } from "./ui";
import { roomList } from './room-list';
import { useRoomReading } from './use-room-reading';
import { useWorkspaceDrafts } from './use-workspace-drafts';
import { HostApprovals } from './HostApprovals';
import { HostRetryButton } from './HostRetryButton';
import { RoomDeletion, RoomDeletionStatus } from './RoomDeletion';
import { compactGoal, finalLabel, statusContent } from './TaskProgress';
import { HumanBlockers, inlineClarificationFor } from './HumanBlockers';
import { ModelNetworkRecovery } from './ModelNetworkRecovery';

const MessageText = lazy(() =>
  import("./MessageText").then((module) => ({ default: module.MessageText })),
);
const Details = lazy(() => import("./Details").then((module) => ({ default: module.Details })));
const TaskDebug = lazy(() => import("./TaskDebug").then(module => ({ default: module.TaskDebug })));
const roomStatus = { partial: '部分交付', attention: '待我处理', fault: '异常', running: '进行中', complete: '已完成' };

export function App() {
  const workspace = useWorkspace();
  const [debugEnabled, setDebugEnabled] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api<{ enabled: boolean }>("/debug", undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setDebugEnabled(result.enabled); }).catch(() => {});
    return () => controller.abort();
  }, []);
  return <Workspace workspace={workspace} debugEnabled={debugEnabled} />;
}

export function Workspace({
  workspace,
  debugEnabled = false,
}: {
  workspace: ReturnType<typeof useWorkspace>;
  debugEnabled?: boolean;
}) {
  const {
    rooms,
    roomId,
    snapshot,
    connected,
    error,
    setError,
    chooseRoom,
    createRoom,
  } = workspace;
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);
  useEffect(() => {
    if (debugEnabled && new URLSearchParams(window.location.search).get("debug") === "1") setDebugOpen(true);
  }, [debugEnabled]);
  const panels = usePanelLayout(detailOpen);
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [candidatesByRoom, setCandidatesByRoom] = useState<Record<string, ArtifactSourceMetadata[]>>({});
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [sending, setSending] = useState(false);
  const [creating, setCreating] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [extraOrdinary, setExtraOrdinary] = useState('');
  const [continueTarget, setContinueTarget] = useState<string | null>(null);
  const [revisionRequest, setRevisionRequest] = useState('');
  const [continueMinutes, setContinueMinutes] = useState('180');
  const [roomFilter, setRoomFilter] = useState<'all' | 'attention' | 'archive'>('all');
  const showArchived = roomFilter === 'archive';
  const roomListInitialized = useRef(false);
  const [roomAction, setRoomAction] = useState<string | null>(null);
  const attentionRooms = roomList(rooms, false).filter(room => room.status === 'attention');
  const visibleRooms = roomFilter === 'attention' ? attentionRooms : roomList(rooms, showArchived);
  const archivedCount = roomList(rooms, true).length;
  const textarea = useRef<HTMLTextAreaElement>(null);
  const dismissedBlockers = useRef(new Set<string>());
  const navigationToggle = useRef<HTMLButtonElement>(null);
  const detailsToggle = useRef<HTMLButtonElement>(null);
  const focusAfterClose = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // On mobile the conversation stays inert until the detail overlay unmounts.
    if (detailOpen) return;
    focusAfterClose.current?.focus();
    focusAfterClose.current = null;
  }, [detailOpen]);
  const reading = useRoomReading(roomId, snapshot, workspace.deletedRooms);
  const sendIdentities = useRef<Record<string, {
    payload: string;
    id: string;
  }>>({});
  const clearedRooms = useRef(new Set<string>());
  useEffect(() => {
    const removed = (workspace.deletedRooms ?? []).map(room => room.roomId).filter(id => !clearedRooms.current.has(id));
    if (!removed.length) return;
    for (const id of removed) { clearedRooms.current.add(id); delete sendIdentities.current[id]; }
    const omit = <T,>(values: Record<string, T>) => Object.fromEntries(Object.entries(values).filter(([id]) => !clearedRooms.current.has(id)));
    setCandidatesByRoom(omit);
    if (roomId && removed.includes(roomId)) { setDetailOpen(false); setDetailTarget(null); setSelectedAgent(null); setDebugOpen(false); }
  }, [workspace.deletedRooms, roomId]);
  const draftKey = roomId ?? "new";
  const sourceCandidates = candidatesByRoom[draftKey] ?? [];
  const agents = snapshot?.agents ?? [];
  const task = snapshot?.tasks.find(
    (task) => task.id === snapshot.activeTaskId,
  );
  const deleting = !!snapshot?.room.deletion;
  const latestTask = task ?? snapshot?.tasks.at(-1);
  const taskBlocker = task?.phase === "waitingHuman" ? snapshot?.blockers?.find(blocker =>
    blocker.taskId === task.id && blocker.scope === 'task' && blocker.requiredHuman && blocker.status === 'open' && !blocker.source) : undefined;
  const drafts = useWorkspaceDrafts(draftKey, task, taskBlocker, workspace.deletedRooms);
  const { newTask, draft: { text, mentions, source: sourceArtifact } } = drafts;
  const artifactRequest = parseArtifactRequest(text.trim());
  const isRevision = !!sourceArtifact || !!artifactRequest;
  // A plain filename can fall back to the active task if no published file matches.
  const changedTarget = drafts.changed && !!snapshot && !sourceArtifact && !artifactRequest?.explicit;
  const showTarget = newTask || (task && !isRevision && !drafts.question);
  const draftSwitch = newTask ? '返回原草稿' : drafts.hasNewDraft ? '打开独立草稿' : '另写新委托';
  const loadingRoom = !!roomId && !snapshot;
  const selected = agents.find((agent) => agent.id === selectedAgent) ?? null;
  const activeAgents = agents.filter((agent) => !agent.retired);
  const query = /@([\w-]*)$/.exec(text)?.[1]?.toLowerCase() ?? "";
  const mentionCandidates = activeAgents.filter((agent) =>
    `${agent.id} ${agent.name}`.toLowerCase().includes(query),
  );
  const setText = (value: string, ids = mentions) => {
    drafts.update({ text: value, mentions: ids });
    setCandidatesByRoom((previous) => ({ ...previous, [draftKey]: [] }));
  };
  const switchDraft = (independent: boolean) => {
    if (sending) return;
    drafts.setMode(independent);
    setMentionOpen(false);
    setCandidatesByRoom(previous => ({ ...previous, [draftKey]: [] }));
    setError('');
    textarea.current?.focus();
  };
  const focusCurrentReply = () => switchDraft(false);
  const selectSource = (source: ArtifactReference & { name: string }) => {
    if (sending) return;
    drafts.update({ source });
    setCandidatesByRoom(previous => ({ ...previous, [draftKey]: [] }));
    delete sendIdentities.current[draftKey];
    setError("");
  };
  const removeSource = () => {
    if (sending) return;
    drafts.update({ source: undefined });
    setCandidatesByRoom(previous => ({ ...previous, [draftKey]: [] }));
    delete sendIdentities.current[draftKey];
    textarea.current?.focus();
  };

  useEffect(() => {
    setMentionOpen(false);
    setSidebarOpen(false);
    setSelectedAgent(null);
    setDetailOpen(false);
    setDetailTarget(null);
    setDebugOpen(false);
    setContinueTarget(null);
    setRevisionRequest('');
    setContinueMinutes('180');
    setExtraOrdinary('');
  }, [roomId]);
  useEffect(() => {
    if (roomListInitialized.current || !rooms.length) return;
    roomListInitialized.current = true;
    setRoomFilter(rooms.find(room => room.id === roomId)?.archived ? 'archive' : 'all');
  }, [rooms, roomId]);
  useEffect(() => {
    if (textarea.current) {
      textarea.current.style.height = "auto";
      textarea.current.style.height = `${Math.min(textarea.current.scrollHeight, 180)}px`;
    }
  }, [text]);
  const openAgent = useCallback((id: string) => {
    setSelectedAgent(id);
    setDetailTarget(null);
    setDetailOpen(true);
    setSidebarOpen(false);
  }, []);
  const openResult = useCallback((target: DetailTarget) => {
    setSelectedAgent(null);
    setDetailTarget(target);
    setDetailOpen(true);
    setSidebarOpen(false);
  }, []);
  const closeNavigation = () => {
    setSidebarOpen(false);
    navigationToggle.current?.focus();
  };
  const dismissDetails = (target: HTMLElement | null) => {
    focusAfterClose.current = target;
    setDetailOpen(false);
  };
  const closeDetails = () => dismissDetails(detailsToggle.current);
  const addMention = (agent: WebAgent) => {
    const withoutQuery = text.replace(/@[\w-]*$/, "");
    setText(
      `${withoutQuery}${withoutQuery && !/\s$/.test(withoutQuery) ? " " : ""}@${agent.id} `,
      [...new Set([...mentions, agent.id])],
    );
    setMentionOpen(false);
    textarea.current?.focus();
  };
  const newRoom = async () => {
    if (creating) return;
    setCreating(true);
    try {
      await createRoom();
      setRoomFilter('all');
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setCreating(false);
    }
  };
  const organizeRoom = async (id: string, archived: boolean) => {
    if (roomAction || !connected) return;
    setRoomAction(id); setError('');
    try {
      await workspace.setRoomArchived(id, archived);
      if (clearedRooms.current.has(id)) return;
      setRoomFilter('all');
    } catch (cause) { if (!clearedRooms.current.has(id)) setError(cause instanceof Error ? cause.message : '群聊操作失败，请重试。'); }
    finally { setRoomAction(null); }
  };
  useEffect(() => {
    const onShortcut = (event: globalThis.KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "n" &&
        connected
      ) {
        event.preventDefault();
        void createRoom().then(() => setRoomFilter('all')).catch((error) => setError((error as Error).message));
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [connected, createRoom, setError]);
  const retryAssistance = async (help: WebAssistance) => {
    if (sending || !connected || !roomId || !help.retryable) return;
    setSending(true);
    setError("");
    try {
      await api(`/rooms/${roomId}/messages`, assistanceRetrySubmission(help, crypto.randomUUID()));
    } catch (error) {
      setError(error instanceof Error ? error.message : "重试失败，请稍后再试。");
    } finally {
      setSending(false);
    }
  };
  const send = async (continueTask = false, addedOrdinary?: number, newWindowMs?: number) => {
    if (sending || deleting || loadingRoom || !connected || (!continueTask && (!text.trim() || changedTarget))) return;
    if (continueTask && addedOrdinary === undefined && (continueTarget !== latestTask?.id || !!task)) return;
    setSending(true);
    setError("");
    let submittedRoom = roomId;
    try {
      const targetRoom = roomId ?? (await createRoom());
      submittedRoom = targetRoom;
      const content = continueTask
        ? (addedOrdinary === undefined && revisionRequest.trim()) || "继续执行当前任务"
        : text.trim();
      if (!roomId && !continueTask) drafts.moveToRoom(targetRoom);
      const clarificationGateId = taskBlocker?.kind === 'clarification' && taskBlocker.actions.some(action => action.id === 'reply') ? taskBlocker.id : undefined;
      const payload = {
        text: content,
        mentions: continueTask ? [] : mentions.filter((id) =>
          content.split(/\s+/).includes(`@${id}`),
        ),
        ...(!continueTask && sourceArtifact ? { sourceArtifact: { sourceTaskId: sourceArtifact.sourceTaskId, artifactId: sourceArtifact.artifactId } } : {}),
        ...(continueTask
          ? { intent: "continue", replyToTaskId: latestTask?.id, ...(addedOrdinary !== undefined ? { extraOrdinary: addedOrdinary } : {}),
            ...(newWindowMs !== undefined ? { newWindowMs } : {}) }
          : newTask
            ? { intent: "new" }
          : !isRevision && task
            ? { intent: task.phase === "waitingHuman" ? "decision" : "supplement", replyToTaskId: task.id,
              ...(clarificationGateId ? { clarificationGateId } : {}) }
            : {}),
      };
      const serialized = JSON.stringify(payload);
      const identity = sendIdentities.current[targetRoom];
      const id = identity?.payload === serialized ? identity.id : crypto.randomUUID();
      sendIdentities.current[targetRoom] = { payload: serialized, id };
      await api(`/rooms/${targetRoom}/messages`, { id, ...payload });
      if (clearedRooms.current.has(targetRoom)) return;
      delete sendIdentities.current[targetRoom];
      if (continueTask) { setContinueTarget(null); setRevisionRequest(''); }
      if (addedOrdinary !== undefined) setExtraOrdinary('');
      if (!continueTask) {
        drafts.sent(targetRoom);
        setCandidatesByRoom(previous => ({ ...previous, [draftKey]: [], [targetRoom]: [] }));
      }
      reading.latest(targetRoom);
      void workspace.refreshRooms().catch(() => {
        /* Polling will refresh the room title. */
      });
      textarea.current?.focus();
    } catch (error) {
      if (submittedRoom && clearedRooms.current.has(submittedRoom)) return;
      if (error instanceof ApiError) {
        if (submittedRoom) delete sendIdentities.current[submittedRoom];
        setCandidatesByRoom(previous => ({ ...previous, [draftKey]: error.sourceCandidates ?? [] }));
      }
      setError((error as Error).message);
    } finally {
      setSending(false);
    }
  };
  const stop = async (taskId = task?.id) => {
    if (!roomId || !taskId || stopping) return;
    setStopping(true);
    try {
      await api(`/rooms/${roomId}/stop`, {
        id: crypto.randomUUID(),
        taskId,
      });
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setStopping(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (mentionOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        setMentionOpen(false);
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex(
          (previous) =>
            (previous +
              (event.key === "ArrowDown" ? 1 : -1) +
              mentionCandidates.length) %
            Math.max(1, mentionCandidates.length),
        );
        return;
      }
      if (event.key === "Enter" && mentionCandidates[mentionIndex]) {
        event.preventDefault();
        addMention(mentionCandidates[mentionIndex]);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };
  const messages = snapshot?.messages ?? [];
  const lastFinal = new Map<string, string>();
  for (const item of messages) if (item.kind === "final") lastFinal.set(item.taskId, item.id);
  const title =
    snapshot?.room.title ??
    rooms.find((room) => room.id === roomId)?.title ??
    "新的群聊";
  const executing = agents.filter(
    (agent) => agentStatus(agent.id, snapshot, connected) === "执行中",
  );
  const status = latestTask && statusContent(latestTask, connected, executing);
  const pendingReply = connected && !!drafts.question && task?.phase === 'waitingHuman' && status?.tone !== 'fault';
  const working = task && !["waitingHuman", "stopping"].includes(task.phase)
    && (!task.supervision || ['running', 'repairing'].includes(task.supervision.status))
    && (!task.modelNetwork || executing.length > 0);
  const openContinue = () => {
    if (!latestTask || task || sending || deleting || !connected) return;
    setContinueTarget(latestTask.id);
    setRevisionRequest('');
  };
  const revision = !task && latestTask?.phase === 'ended' && latestTask.outcome === 'partial'
    && latestTask.publicationReview?.status === 'stopped' && connected && !deleting && !sending
    ? { taskId: latestTask.id, open: openContinue } : undefined;
  const navigationExpanded = panels.layout.mobile ? sidebarOpen : !panels.leftCollapsed;
  const toggleNavigation = () => {
    if (panels.layout.mobile) setSidebarOpen((open) => !open);
    else panels.toggleLeft();
  };
  return (
    <Tooltip.Provider delay={350}>
      <div
        ref={panels.container}
        style={panels.style}
        className={`workspace panel-workspace ${detailOpen ? "has-details" : ""}${panels.leftCollapsed ? " is-sidebar-collapsed" : ""}${panels.layout.mobile ? " is-mobile-layout" : ""}${panels.layout.detailsOverlay ? " is-details-overlay" : ""}`}
      >
        {sidebarOpen && (
          <div
            className="sidebar-backdrop"
            onClick={closeNavigation}
          />
        )}
        <aside
          id="workspace-navigation"
          className={`sidebar ${sidebarOpen ? "is-open" : ""}`}
          aria-label="群聊和成员"
          hidden={!panels.layout.mobile && panels.leftCollapsed}
        >
          <div className="sidebar-brand">
            <Logo />
            <IconButton
              className="mobile-close"
              label="收起导航"
              onClick={closeNavigation}
            >
              <X size={16} />
            </IconButton>
          </div>
          <Button
            className="new-chat"
            onClick={() => {
              void newRoom();
            }}
            disabled={creating || !connected}
          >
            <Plus size={16} />
            新建群聊
            {typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone) and (pointer: fine)').matches &&
              <span>{/Mac/.test(navigator.platform) ? '⌘ N' : 'Ctrl + N'}</span>}
          </Button>
          <div className="sidebar-section-title room-list-tabs" role="group" aria-label="群聊分类">
            <Button aria-pressed={roomFilter === 'all'} onClick={() => setRoomFilter('all')}>群聊</Button>
            <Button aria-pressed={roomFilter === 'attention'} onClick={() => setRoomFilter('attention')}>
              待我处理{attentionRooms.length ? ` ${attentionRooms.length}` : ''}
            </Button>
            <Button aria-pressed={showArchived} onClick={() => setRoomFilter('archive')}>已归档{archivedCount ? ` ${archivedCount}` : ''}</Button>
          </div>
          <nav className="room-list" aria-label={showArchived ? '归档群聊列表' : '群聊列表'}>
            {visibleRooms.length ? (
              visibleRooms.map((room) => (
                <div className="room-row" key={room.id} data-room-status={room.status}>
                <Button
                  className={`room-button ${room.id === roomId ? "selected" : ""}`}
                  onClick={() => chooseRoom(room.id)}
                  aria-current={room.id === roomId ? "page" : undefined}
                  aria-describedby={room.status ? `room-status-${room.id}` : undefined}
                  title={room.title}
                >
                  <Hash size={16} />
                  <span>{room.title}</span>
                  {room.id === roomId && !room.status && <i />}
                </Button>
                {room.status && <span className="room-status" id={`room-status-${room.id}`}>{roomStatus[room.status]}</span>}
                <IconButton label={`${showArchived ? '恢复' : '归档'}群聊 ${room.title}`} className="room-archive-action"
                  disabled={!!roomAction || !connected || sending || !!room.deletion}
                  onClick={() => { void organizeRoom(room.id, !showArchived); }}>
                  {roomAction === room.id ? <LoaderCircle className="spin" size={15} /> : showArchived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
                </IconButton>
                {showArchived && workspace.deleteRoom && <RoomDeletion key={`delete:${room.id}`} room={room}
                  connected={connected && !sending} onDelete={workspace.deleteRoom} />}
                </div>
              ))
            ) : (
              <p className="no-rooms">{showArchived ? '暂无已归档群聊' : roomFilter === 'attention' ? '暂无待处理的群聊' : '暂无群聊'}</p>
            )}
          </nav>
          <div className="sidebar-section-title members-title">
            <span>成员</span>
          </div>
          <div className="agent-list">
            {agents.length ? (
              agents.map((agent) => {
                const status = agentStatus(agent.id, snapshot, connected);
                return (
                  <Button
                    key={agent.id}
                    className={`agent-button ${detailOpen && selectedAgent === agent.id ? "selected" : ""}`}
                    onClick={() => openAgent(agent.id)}
                    aria-label={`查看${agent.name}的执行过程`}
                  >
                    <AgentAvatar agent={agent} small />
                    <span className="agent-button-copy">
                      <strong>{agent.name}</strong>
                      {agent.retired && <span>已移除</span>}
                    </span>
                    <span
                      className={`member-dot ${status === "执行中" ? "busy" : ""}`}
                      title={status}
                    />
                    <ChevronRight size={12} className="agent-chevron" />
                  </Button>
                );
              })
            ) : (
              <div className="members-pending">
                <Users size={18} />
                <span>
                  {connected ? "打开群聊后显示团队" : "连接后显示团队"}
                </span>
              </div>
            )}
          </div>
          {navigationExpanded && <PanelSeparator
            side="left"
            value={panels.layout.left}
            bounds={panels.layout.leftBounds}
            controls="workspace-navigation"
            resetKey={panels.resetKey}
            onResize={(width, commit) => panels.resize("left", width, commit)}
            onCancel={panels.cancel}
            onKeyResize={(key, shift) => panels.resizeByKey("left", key, shift)}
            onToggle={() => {
              if (panels.layout.mobile) closeNavigation();
              else panels.toggleLeft();
              navigationToggle.current?.focus();
            }}
          />}
        </aside>
        <main className="chat-main">
          <header className="chat-header">
            {!navigationExpanded && <div className="topbar-brand">
              <Logo compact />
            </div>}
            <Button
              ref={navigationToggle}
              className="icon-button navigation-toggle"
              aria-label={navigationExpanded ? "收起导航" : "展开导航"}
              aria-expanded={navigationExpanded}
              aria-controls="workspace-navigation"
              title={navigationExpanded ? "收起导航" : "展开导航"}
              onClick={toggleNavigation}
            >
              {panels.layout.mobile ? <Menu size={19} /> : navigationExpanded ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
            </Button>
            <div className="chat-title">
              <h1>{title}</h1>
            </div>
            <div className="header-actions">
              <span className={`connection-label ${connected ? "" : "disconnected"}`} role="status">
                {connected ? <><span className="tiny-dot" />已连接</> : <><WifiOff size={12} />连接中断</>}
              </span>
              {debugEnabled && <IconButton label="打开状态机调试" onClick={() => setDebugOpen(true)}><Bug size={18} /></IconButton>}
              <IconButton
                ref={detailsToggle}
                label={detailOpen ? "收起详情" : "查看任务详情"}
                onClick={() => {
                  if (detailOpen && !selectedAgent) closeDetails();
                  else {
                    setSelectedAgent(null);
                    setDetailOpen(true);
                  }
                }}
              >
                <PanelRight size={18} />
              </IconButton>
            </div>
          </header>
          {!connected && (
            <div className="offline-banner" role="status">
              <WifiOff size={15} />
              暂时无法连接本地服务，正在重试。执行状态将在重新连接后更新。
            </div>
          )}
          {snapshot && <RoomDeletionStatus room={snapshot.room} />}
          {snapshot && !snapshot.modelConfigured && (
            <div className="config-banner">
              <CircleAlert size={15} />
              <span>
                模型尚未配置。请在项目的 .env 中配置模型服务，然后重启。
              </span>
            </div>
          )}
          <div
            className="chat-scroll"
            ref={reading.chat}
            data-room-id={snapshot?.room.id}
            role="log"
            aria-label="群聊消息"
            aria-live="polite"
            aria-relevant="additions"
            onScroll={reading.onScroll}
          >
            {roomId && !snapshot ? (
              <div className="loading">
                <LoaderCircle className="spin" size={22} />
                <span>正在加载群聊…</span>
              </div>
            ) : messages.length === 0 ? (
              <div className="welcome">
                <div className="welcome-emblem" aria-hidden="true">
                  <span className="emblem-line" />
                  <span className="emblem-node node-a">A</span>
                  <span className="emblem-node node-b">B</span>
                  <span className="emblem-node node-c">⌘</span>
                  <Logo compact />
                </div>
                <h2>想一起完成什么？</h2>
                <div className="starter-prompts">
                  {[
                    {
                      title: "制定方案",
                      text: "帮我梳理一个项目的实施方案，列出关键步骤和风险。",
                      icon: <Layers size={17} />,
                      tone: "blue",
                    },
                    {
                      title: "核查想法",
                      text: "帮我核查这个方案的可行性，指出假设和需要验证的地方。",
                      icon: <Check size={17} />,
                      tone: "purple",
                    },
                    {
                      title: "拆解任务",
                      text: "帮我把这个想法拆成可以执行的任务。",
                      icon: <TerminalIcon />,
                      tone: "green",
                    },
                  ].map((prompt) => (
                    <Button
                      className="starter-prompt"
                      key={prompt.title}
                      disabled={!!text || sending || deleting}
                      onClick={() => {
                        setText(prompt.text);
                        textarea.current?.focus();
                      }}
                    >
                      <span className={`prompt-icon ${prompt.tone}`}>
                        {prompt.icon}
                      </span>
                      <strong>{prompt.title}</strong>
                      <ArrowUpRight size={14} />
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="message-list">
                <div className="conversation-start">
                  <span />
                  {new Intl.DateTimeFormat("zh-CN", {
                    month: "long",
                    day: "numeric",
                  }).format(messages[0]?.at)}
                  <span />
                </div>
                {messages.map((message: Message) => {
                  const agent = agents.find(
                    (agent) => agent.id === message.author,
                  );
                  const isUser = message.kind === "user";
                  const displayText = isUser ? message.text : compactMessage(coordinatorNotice(message, agents));
                  const messageTask = snapshot?.tasks.find((item) => item.id === message.taskId);
                  const label = message.kind === "final"
                    ? finalLabel(messageTask, message.id, lastFinal.get(message.taskId) === message.id) : null;
                  const help = (message.kind === "help" || message.kind === "notice")
                    ? snapshot?.tasks.find((item) => item.id === message.taskId)?.assists?.find(
                      (item) => item.id === message.requestId && item.target === message.recipient,
                    ) : undefined;
                  return (
                    <article
                      key={message.id}
                      data-message-id={message.id}
                      tabIndex={-1}
                      className={`message ${isUser ? "from-user" : ""} ${message.kind === "notice" ? "notice-message" : ""}`}
                    >
                      {isUser ? (
                        <span className="message-user-avatar">H</span>
                      ) : (
                        <Button
                          className="message-avatar-button"
                          aria-label={
                            agent ? `查看${agent.name}的执行过程` : "查看任务详情"
                          }
                          onClick={() =>
                            agent
                              ? openAgent(agent.id)
                              : openResult({ taskId: message.taskId, messageId: message.id })
                          }
                        >
                          <AgentAvatar
                            agent={
                              agent ?? { id: "facilitator", name: "协调者" }
                            }
                          />
                        </Button>
                      )}
                      <div className="message-content">
                        <div className="message-byline">
                          {isUser ? (
                            <strong>你</strong>
                          ) : (
                            <Button
                              onClick={() =>
                                agent
                                  ? openAgent(agent.id)
                                  : openResult({ taskId: message.taskId, messageId: message.id })
                              }
                              className="author-button"
                              aria-label={
                                agent ? `查看${agent.name}的执行过程` : "查看任务详情"
                              }
                              title={
                                agent ? `查看${agent.name}的执行过程` : "查看任务详情"
                              }
                            >
                              {agent?.name ?? "协调者"}
                              <ChevronRight size={12} aria-hidden="true" />
                            </Button>
                          )}
                          <time>{time(message.at)}</time>
                          {label && (
                            <span className="delivery-label" data-complete={label === '交付'} data-outcome={messageTask?.finalOutcomes?.[message.id]}>
                              {label === '交付' ? <Check size={13} /> : <CircleAlert size={13} />}
                              {label}
                            </span>
                          )}
                        </div>
                        {message.kind === "help" && (
                          <div className="help-label">
                            请求{" "}
                            {agents.find(
                              (agent) => agent.id === message.recipient,
                            )?.name ?? message.recipient}{" "}
                            协助
                            <ArrowUpRight size={12} />
                          </div>
                        )}
                        <Suspense
                          fallback={
                            <div className="message-text">{displayText}</div>
                          }
                        >
                          <MessageText
                            text={displayText}
                            onAgent={openAgent}
                            agents={agents}
                          />
                        </Suspense>
                        <ResultLinks snapshot={snapshot} message={message} onOpen={openResult} />
                        {message.kind === "notice" && messageTask?.phase === "queued" && (
                          <Button className="result-link" disabled={stopping || !connected || deleting}
                            onClick={() => { void stop(message.taskId); }}>
                            取消排队
                          </Button>
                        )}
                        {help && <AssistanceRetry help={help} connected={connected} sending={sending}
                          onRetry={(item) => { void retryAssistance(item); }} />}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
          {roomId && reading.away && (
            <div className="reading-jumps">
              {reading.unread > 0 && <Button className="first-unread" onClick={reading.firstUnread}
                aria-label={`${reading.unread} 条新消息，跳到第一条`}>{reading.unread} 条新消息</Button>}
              <Button className="scroll-to-bottom" aria-label="滚动到最新消息" onClick={() => reading.latest(roomId)}>
                <ArrowDown size={16} />
              </Button>
            </div>
          )}
          <div className="composer-area">
            {roomId && snapshot && task?.modelNetwork && !deleting && <ModelNetworkRecovery
              key={`${roomId}:${task.id}:${task.modelNetwork.epoch}:${task.modelNetwork.goalVersion}:${task.modelNetwork.status}`}
              roomId={roomId} taskId={task.id} network={task.modelNetwork} serverTime={snapshot.serverTime} disabled={!connected || stopping} />}
            {roomId && latestTask && latestTask.outcome !== "complete"
              && snapshot?.failedSandboxCommands?.filter(command => command.taskId === latestTask.id
              && (command.canRequest || command.retry && ['pending', 'active', 'awaitingApproval', 'running', 'uncertain'].includes(command.retry.status))).slice(-2).map(command =>
              <HostRetryButton key={`${roomId}:${command.operationId}`} roomId={roomId} command={command} connected={connected} />)}
            {roomId && <HostApprovals key={roomId} roomId={roomId} requests={deleting ? [] : snapshot?.hostApprovals ?? []} sessions={deleting ? [] : snapshot?.hostSessions ?? []} connected={connected} />}
            <div className="task-controls">
              {roomId && <HumanBlockers key={`blockers:${roomId}`} roomId={roomId} blockers={snapshot?.blockers ?? []} connected={connected}
                dismissed={dismissedBlockers.current} composerRef={textarea} onClarificationReply={focusCurrentReply}
                inlineClarification={inlineClarificationFor(snapshot?.blockers, task, snapshot?.serverTime)}
                availableHostApprovalIds={snapshot?.hostApprovals?.map(request => request.approvalId) ?? []}
                expiredTaskIds={snapshot?.tasks.filter(item => item.supervision?.hardDeadlineAt != null
                  && item.supervision.hardDeadlineAt <= snapshot.serverTime).map(item => item.id) ?? []} />}
              {task?.phase === 'waitingHuman' && task.usage.ordinary >= task.limits.ordinary && !deleting && <div className="host-session" aria-label="明确追加任务额度">
                <label>追加执行额度<input aria-label="追加执行额度" type="number" min="1" step="1" value={extraOrdinary} disabled={sending || !connected}
                  onChange={event => setExtraOrdinary(event.target.value)} /></label>
                <Button disabled={sending || !connected} onClick={() => {
                  const amount = Number(extraOrdinary);
                  if (!Number.isSafeInteger(amount) || amount <= 0) { setError('追加额度应为正整数。'); return; }
                  void send(true, amount);
                }}>增加额度并继续</Button>
              </div>}
              {latestTask && status && (
                <div className="task-status-row">
                  <Button
                    className="task-status-button" data-tone={pendingReply ? 'details' : status.tone}
                    onClick={() => {
                      setSelectedAgent(null);
                      setDetailTarget(latestTask ? { taskId: latestTask.id } : null);
                      setDetailOpen(true);
                    }}
                  >
                    {pendingReply ? <span>{status.action}</span> : <>
                      <span
                        className={`task-status-icon ${working && connected ? "is-working" : ""}`}
                      >
                        {working && connected ? (
                          <LoaderCircle size={13} className="spin" />
                        ) : latestTask.outcome === "complete" ? (
                          <Check size={13} />
                        ) : (
                          <CircleAlert size={13} />
                        )}
                      </span>
                      <span className="task-status-copy" role="status" aria-atomic="true">
                        <strong>{status.label}</strong>
                        {status.summary && <span className="status-summary">
                          {status.compact ? <>
                            <span className="status-full">{status.summary}</span>
                            <span className="status-compact">{status.compact}</span>
                          </> : status.summary}
                        </span>}
                      </span>
                      <span className="status-action">{status.action}</span>
                    </>}
                    <ChevronRight size={12} />
                  </Button>
                  {task && task.phase !== "stopping" ? (
                    <Button
                      className="stop-button"
                      onClick={() => {
                        void stop();
                      }}
                      disabled={stopping || !connected}
                    >
                      <Square size={9} fill="currentColor" />
                      停止
                    </Button>
                  ) : latestTask &&
                    ["waitingHuman", "ended"].includes(latestTask.phase) &&
                    latestTask.outcome !== "complete" ? (
                    <Button
                      className="continue-button"
                      onClick={openContinue}
                      disabled={sending || deleting || !connected}
                    >
                      继续执行
                      <ArrowUpRight size={12} />
                    </Button>
                  ) : null}
                </div>
              )}
            </div>
            {error && (
              <div className="error-banner" role="alert">
                <CircleAlert size={15} />
                <span>{error}</span>
                <Button
                  className="icon-button"
                  aria-label="关闭错误提示"
                  onClick={() => setError("")}
                >
                  <X size={14} />
                </Button>
              </div>
            )}
            {sourceCandidates.length > 0 && <div className="source-candidates" aria-label="选择来源产物">
              {sourceCandidates.map(source => <Button key={`${source.sourceTaskId}:${source.artifactId}`} className="result-link"
                aria-label={`选择来源 ${source.name} ${source.sourceTaskId}`} disabled={sending || !connected}
                onClick={() => { selectSource(source); textarea.current?.focus(); }}>
                {source.name} · {source.sourceTaskId} · {agents.find(agent => agent.id === source.owner)?.name ?? source.owner} · {new Date(source.publishedAt).toLocaleString()}
              </Button>)}
            </div>}
            {sourceArtifact && <div className="source-artifact-reference">
              <span>来源 {sourceArtifact.name}</span>
              <Button className="icon-button" aria-label="移除产物引用" disabled={sending} onClick={removeSource}><X size={14} /></Button>
            </div>}
            <div className={`composer ${mentionOpen ? "mention-is-open" : ""}`}>
              {changedTarget ? (
                <div className="draft-target changed" role="status" id="draft-target">
                  <strong>发送目标已变更，草稿尚未发送</strong>
                  {drafts.draft.origin && <span className="draft-goal">{drafts.draft.origin}</span>}
                  {task && <span className="draft-goal" title={drafts.question ?? task.goal}>
                    {drafts.question ? '当前问题' : '当前任务'} · {compactGoal(drafts.question ?? task.goal)}
                  </span>}
                  {task && <Button disabled={sending || !connected || deleting} onClick={() => {
                    drafts.retarget();
                    textarea.current?.focus();
                  }}>{task.phase === 'waitingHuman' ? '改为回复当前问题' : '补充到当前任务'}</Button>}
                  {!drafts.hasNewDraft && <Button disabled={sending || !connected || deleting} onClick={() => {
                    drafts.convertToNew();
                    textarea.current?.focus();
                  }}>用此草稿新建委托</Button>}
                </div>
              ) : showTarget && (
                <div className="draft-target" id="draft-target">
                  <strong>{newTask ? '独立新委托' : task?.phase === 'waitingHuman' ? '回复' : '补充'}</strong>
                  {!newTask && task && <span className="draft-goal" title={task.goal}>{compactGoal(task.goal)}</span>}
                </div>
              )}
              <textarea
                ref={textarea}
                value={text}
                maxLength={32000}
                readOnly={loadingRoom}
                aria-describedby={changedTarget || showTarget ? 'draft-target' : undefined}
                aria-description={!newTask && !changedTarget && !isRevision ? drafts.question : undefined}
                onChange={(event) => {
                  setText(event.target.value);
                  const match = /@([\w-]*)$/.test(event.target.value);
                  setMentionOpen(match);
                  setMentionIndex(0);
                }}
                onKeyDown={onKeyDown}
                disabled={!connected || sending || deleting}
                placeholder={
                  newTask ? "输入独立的新委托…" : task
                    ? task.phase === "waitingHuman"
                      ? drafts.question ? `回复 · ${compactGoal(drafts.question)}` : "回复成员，帮助团队继续…"
                      : "补充当前工作…"
                    : "发送消息，或 @ 点名一位成员…"
                }
                aria-label="群聊消息输入框"
                aria-expanded={mentionOpen}
                aria-controls={mentionOpen ? "mention-list" : undefined}
                aria-activedescendant={
                  mentionOpen
                    ? `mention-${mentionCandidates[mentionIndex]?.id}`
                    : undefined
                }
              />
              <div className="composer-toolbar">
                <Popover.Root
                  open={mentionOpen}
                  onOpenChange={(open) => setMentionOpen(open)}
                >
                  <Popover.Trigger
                    className="mention-trigger"
                    disabled={!activeAgents.length || sending}
                  >
                    <AtSign size={16} />
                    <span>点名成员</span>
                    <ChevronDown size={11} />
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Positioner
                      side="top"
                      align="start"
                      sideOffset={14}
                      className="popover-positioner"
                    >
                      <Popover.Popup
                        className="mention-popup"
                        initialFocus={false}
                      >
                        <div className="popover-label">
                          选择一位成员 <span>↑↓ 选择 · ↵ 确认</span>
                        </div>
                        <div
                          role="listbox"
                          id="mention-list"
                          aria-label="点名成员"
                        >
                          {mentionCandidates.length ? (
                            mentionCandidates.map((agent, index) => (
                              <Button
                                id={`mention-${agent.id}`}
                                key={agent.id}
                                role="option"
                                aria-selected={index === mentionIndex}
                                className={`mention-option ${index === mentionIndex ? "highlighted" : ""}`}
                                onMouseEnter={() => setMentionIndex(index)}
                                onClick={() => addMention(agent)}
                              >
                                <AgentAvatar agent={agent} small />
                                <strong>{agent.name}</strong>
                                <span>@{agent.id}</span>
                              </Button>
                            ))
                          ) : (
                            <p className="no-mention">没有匹配的成员</p>
                          )}
                        </div>
                      </Popover.Popup>
                    </Popover.Positioner>
                  </Popover.Portal>
                </Popover.Root>
                <div className="composer-right">
                  {(task || newTask || drafts.hasNewDraft) && <Button className="mention-trigger" aria-label={draftSwitch}
                    aria-pressed={newTask} disabled={sending || !connected || deleting} onClick={() => {
                      switchDraft(!newTask);
                    }}>{draftSwitch}</Button>}
                  {!changedTarget && <span className="send-hint">
                    Enter 发送 <span>·</span> Shift + Enter 换行
                  </span>}
                  <Button
                    className="send-button"
                    disabled={!text.trim() || changedTarget || loadingRoom || sending || !connected || deleting}
                    aria-label="发送消息"
                    onClick={() => {
                      void send();
                    }}
                  >
                    {sending ? (
                      <LoaderCircle size={17} className="spin" />
                    ) : (
                      <ArrowUp size={19} />
                    )}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </main>
        {detailOpen && (
          <>
            <div
              className="details-backdrop"
              onClick={closeDetails}
            />
            <div id="workspace-details" className="details-panel">
              <PanelSeparator
                side="right"
                value={panels.layout.right}
                bounds={panels.layout.rightBounds}
                controls="workspace-details"
                resetKey={panels.resetKey}
                onResize={(width, commit) => panels.resize("right", width, commit)}
                onCancel={panels.cancel}
                onKeyResize={(key, shift) => panels.resizeByKey("right", key, shift)}
                onToggle={closeDetails}
              />
              <Suspense fallback={<aside className="details" aria-label="详情加载中" role="status">正在加载…</aside>}>
              <Details
              key={selectedAgent ?? `${detailTarget?.taskId ?? "task"}:${detailTarget?.messageId ?? ""}:${detailTarget?.artifactId ?? ""}`}
              snapshot={snapshot}
              agent={selected}
              connected={connected}
              target={detailTarget ?? undefined}
              revision={revision}
              onAgent={openAgent}
              onReference={connected && !sending && !deleting ? source => { selectSource(source); dismissDetails(textarea.current); } : undefined}
              onClose={closeDetails}
              />
              </Suspense>
            </div>
          </>
        )}
      </div>
      <Dialog.Root open={continueTarget !== null} onOpenChange={open => { if (!open) setContinueTarget(null); }}>
        <Dialog.Portal><Dialog.Backdrop className="host-approval-backdrop" />
          <Dialog.Popup className="host-approval-dialog question-dialog" aria-busy={sending}>
            <div className="host-approval-heading">
              <Dialog.Title>继续处理当前任务</Dialog.Title>
              <Dialog.Close aria-label="关闭继续确认"><X size={18} /></Dialog.Close>
            </div>
            <div className="question-body">
              <Dialog.Description>可沿用原处理窗口。若时间已用完，请确认新时长并授权新窗口。</Dialog.Description>
              {continueTarget !== latestTask?.id || task ? <p role="status">任务状态已改变，请返回群聊查看最新状态。</p>
                : <p className="continue-goal">{latestTask.goal}</p>}
              <label>修订要求（可选）
                <textarea rows={3} maxLength={32000} aria-label="修订要求" placeholder="例如，只调整正文中的统计口径，保留摘要和附件。"
                  value={revisionRequest} onChange={event => setRevisionRequest(event.target.value)} disabled={sending} />
              </label>
              <label>新处理时长（分钟）<input type="number" min="1" step="1" aria-label="新处理时长（分钟）"
                value={continueMinutes} onChange={event => setContinueMinutes(event.target.value)} disabled={sending} /></label>
              {error && <p role="alert">{error}</p>}
              <div className="question-actions continue-actions">
                <Dialog.Close disabled={sending}>取消继续</Dialog.Close>
                <Button disabled={sending || !connected || deleting || continueTarget !== latestTask?.id || !!task} onClick={() => { void send(true); }}>沿用原窗口继续</Button>
                <Button className="primary" disabled={sending || !connected || deleting || continueTarget !== latestTask?.id || !!task} onClick={() => {
                  const minutes = Number(continueMinutes);
                  if (!Number.isSafeInteger(minutes) || minutes <= 0 || !Number.isSafeInteger(minutes * 60_000)) {
                    setError('新处理时长必须为正整数分钟。'); return;
                  }
                  void send(true, undefined, minutes * 60_000);
                }}>授权新窗口并继续</Button>
              </div>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      {debugEnabled && debugOpen && <Suspense fallback={<div role="status">加载状态机调试…</div>}>
        <TaskDebug key={roomId ?? "sandbox"} roomId={roomId} onClose={() => setDebugOpen(false)} />
      </Suspense>}
    </Tooltip.Provider>
  );
}
function TerminalIcon() {
  return (
    <span className="terminal-prompt" aria-hidden="true">
      &gt;_
    </span>
  );
}
