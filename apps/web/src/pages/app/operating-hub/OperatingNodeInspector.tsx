import {
  AlertCircle,
  ArrowUpRight,
  BookmarkPlus,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  SkipForward,
  Sparkles,
  Square,
  User,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  apiRequest,
  executeGoalInterventionApi,
  steerOperatingNodeApi,
  type OperatingAnnotationRecord,
  type OperatingAnnotationStance,
  type OperatingHydratedArtifact,
  type OperatingLiveStep,
  type OperatingNodeRecord,
  type OperatingNodeReviewRecord,
  type OperatingSessionLiveFeed,
  type OperatingStaffWorkforceProfile,
} from '../../../api/client';
import { AppImageLightbox, type LightboxImageItem } from '../../../components/AppImageLightbox';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { AppInput } from '../../../components/form';
import { useToast } from '../../../components/ToastProvider';
import { Segments } from '../../../design-system';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import { computeFactualProficiency, HQ_ROLE_META } from './hq-helpers';
import { HqRoleCharacter } from './OperatingHqCharacters';

const STATUS_LABEL_ZH: Record<string, { label: string; cls: string }> = {
  pending: { label: '待执行', cls: 'badge-muted' },
  running: { label: 'AI 执行中', cls: 'badge-brand' },
  watching: { label: '观察巡检中', cls: 'badge-brand' },
  awaiting_human: { label: '待你拍板', cls: 'badge-draft' },
  completed: { label: '已完成', cls: 'badge-active' },
  needs_revision: { label: '待修订', cls: 'badge-draft' },
  failed: { label: '异常', cls: 'badge-danger' },
  skipped: { label: '已跳过', cls: 'badge-muted' },
};

const QA_STATUS_LABEL_ZH: Record<string, { label: string; cls: string }> = {
  pending: { label: 'A09 审查中', cls: 'badge-draft' },
  escalated: { label: '审查已升级待拍板', cls: 'badge-danger' },
  approved: { label: '审查已通过', cls: 'badge-active' },
  rejected: { label: '已打回修订', cls: 'badge-draft' },
  none: { label: '待命', cls: 'badge-muted' },
};

function ExpandableTraceStep({ step }: { step: OperatingLiveStep }) {
  const [open, setOpen] = useState(step.status === 'error' || step.kind === 'steer');
  const hasDetail = Boolean(step.inputSummary || step.resultPreview || step.errorDetail);

  return (
    <div
      className={[
        'ohq-trace-row',
        step.status === 'error' ? 'is-error' : '',
        step.kind === 'steer' ? 'is-steer' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <button
        type="button"
        className="ohq-trace-btn"
        onClick={() => hasDetail && setOpen((v) => !v)}
        style={{ cursor: hasDetail ? 'pointer' : 'default' }}
      >
        <span style={{ marginTop: 2, flex: 'none' }}>
          {step.kind === 'steer' ? (
            <Send size={12} style={{ color: 'var(--brand-primary)' }} />
          ) : step.status === 'running' ? (
            <Loader2 size={12} className="app-spin-icon" style={{ color: 'var(--brand-primary)' }} />
          ) : step.status === 'error' ? (
            <AlertCircle size={12} style={{ color: 'var(--status-danger)' }} />
          ) : step.kind === 'thinking' ? (
            <Sparkles size={12} style={{ color: 'var(--brand-primary)' }} />
          ) : (
            <CheckCircle2 size={12} style={{ color: 'var(--brand-accent)' }} />
          )}
        </span>
        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          <strong>{step.label}</strong>
          {step.detail && !open && <span className="muted"> · {step.detail.slice(0, 80)}</span>}
        </span>
        {hasDetail && (
          <span className="muted" style={{ flex: 'none', marginTop: 2 }}>
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>
        )}
      </button>

      {hasDetail && open && (
        <div className="ohq-trace-detail">
          {step.inputSummary && (
            <div style={{ marginBottom: step.resultPreview || step.errorDetail ? 6 : 0 }}>
              <strong style={{ color: 'var(--fg-primary)' }}>输入：</strong>
              {step.inputSummary}
            </div>
          )}
          {step.errorDetail && (
            <div style={{ color: 'var(--status-danger)', fontWeight: 500 }}>
              <strong>报错原因：</strong>
              {step.errorDetail}
            </div>
          )}
          {step.resultPreview && !step.errorDetail && (
            <div>
              <strong style={{ color: 'var(--fg-primary)' }}>返回结果：</strong>
              {step.resultPreview}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function DocumentPreviewCard({
  doc,
}: {
  doc: NonNullable<OperatingHydratedArtifact['document']>;
}) {
  const [expanded, setExpanded] = useState(doc.content.length <= 600);
  const hasFiles = Boolean(doc.files && doc.files.length > 0);
  return (
    <div className="df-stack" style={{ gap: 8 }}>
      {doc.summary && (
        <p style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--fg-secondary)' }}>
          {doc.summary}
        </p>
      )}
      {doc.content && (
        <div className="df-panel-subtle df-stack" style={{ gap: 6, padding: '8px 11px' }}>
          <button
            type="button"
            className="ohq-lounge-toggle"
            onClick={() => setExpanded((v) => !v)}
          >
            <strong style={{ fontSize: 12 }}>
              {expanded ? '收起正文预览' : '展开正文预览'}
            </strong>
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          {expanded && (
            <div style={{ fontSize: 12.5, lineHeight: 1.65 }}>
              <MarkdownMessage text={doc.content} />
            </div>
          )}
        </div>
      )}
      {hasFiles && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {doc.files!.map((file) => (
            <a
              key={file.id}
              href={file.downloadUrl}
              download={file.filename}
              className="ui-btn ui-btn-sm ui-btn-secondary"
            >
              <Download size={12} /> {file.filename}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export function OperatingNodeInspector({
  enterpriseId,
  goalId,
  goalTitle,
  showCrossGoalBanner,
  roleKey,
  node,
  isQaView = false,
  isWide,
  focusNonce = 0,
  liveFeed,
  hydratedArtifacts,
  annotations,
  reviews,
  profile,
  canManage,
  goalActive,
  busy,
  onOpenGoal,
  onSwitchQaView,
  onOpenProfile,
  onRunNode,
  onResetNode,
  onRetryQa,
  onDecideGate,
  onSubmitAnnotation,
  onPromoteMemory,
  onCheckWatches,
  onLiveRefresh,
}: {
  enterpriseId: string;
  goalId: string;
  goalTitle: string;
  showCrossGoalBanner: boolean;
  roleKey: string;
  node: OperatingNodeRecord | null;
  isQaView?: boolean;
  isWide: boolean;
  focusNonce?: number;
  liveFeed: OperatingSessionLiveFeed | null;
  hydratedArtifacts: OperatingHydratedArtifact[];
  annotations: OperatingAnnotationRecord[];
  reviews: OperatingNodeReviewRecord[];
  profile: OperatingStaffWorkforceProfile | null;
  canManage: boolean;
  goalActive: boolean;
  busy: boolean;
  onOpenGoal: (goalId: string) => void;
  onSwitchQaView: (nextQa: boolean) => void;
  onOpenProfile: (roleKey: string) => void;
  onRunNode: (nodeId: string) => Promise<void>;
  onResetNode: (nodeId: string) => Promise<void>;
  onRetryQa: (nodeId: string) => Promise<void>;
  onDecideGate: (nodeId: string, action: 'approve' | 'skip', note: string) => Promise<void>;
  onSubmitAnnotation: (input: {
    goalId: string;
    nodeId: string | null;
    stance: OperatingAnnotationStance;
    content: string;
    promoteAsPrinciple: boolean;
  }) => Promise<void>;
  onPromoteMemory: (annotationId: string) => Promise<void>;
  onCheckWatches: (goalId: string) => Promise<void>;
  onLiveRefresh: () => void;
}) {
  const { notify } = useToast();
  const [contentTab, setContentTab] = useState<'output' | 'logs' | 'notes'>('output');
  const [wideRightTab, setWideRightTab] = useState<'logs' | 'notes'>('logs');
  const [bossMode, setBossMode] = useState<'btw' | 'steer'>('btw');
  const [bossInput, setBossInput] = useState('');
  const [bossBusy, setBossBusy] = useState(false);
  const [btwReply, setBtwReply] = useState<{ q: string; a: string } | null>(null);
  const [gateNote, setGateNote] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [showThinking, setShowThinking] = useState(false);
  const [lightbox, setLightbox] = useState<{ items: LightboxImageItem[]; index: number } | null>(null);
  const [backfillUrl, setBackfillUrl] = useState('');
  const [backfilling, setBackfilling] = useState(false);
  const footerInputRef = useRef<HTMLInputElement | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setBossMode(node?.status === 'running' ? 'steer' : 'btw');
    setContentTab(node?.status === 'running' ? 'logs' : 'output');
    setWideRightTab('logs');
    setBossInput('');
    setBtwReply(null);
    setGateNote('');
    setBackfillUrl('');
    setShowThinking(false);
  }, [node?.id, isQaView]);

  useEffect(() => {
    if (!focusNonce) return;
    scrollAreaRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [focusNonce]);

  const roleMeta = HQ_ROLE_META[roleKey] ?? {
    roleKey,
    code: roleKey.replace(/^role_/, '').toUpperCase().slice(0, 4),
    name: roleKey,
    shortName: roleKey,
    title: '专业岗位',
    accentVar: 'var(--brand-primary)',
  };
  const prof = computeFactualProficiency(profile);
  const statusMeta = node
    ? isQaView
      ? (QA_STATUS_LABEL_ZH[node.qaStatus ?? 'none'] ?? QA_STATUS_LABEL_ZH.none)
      : (STATUS_LABEL_ZH[node.status] ?? STATUS_LABEL_ZH.pending)
    : null;
  const charState = !node
    ? 'standby'
    : node.status === 'awaiting_human'
      ? node.qaStatus === 'escalated'
        ? 'escalated'
        : 'awaiting_human'
      : node.status === 'failed' || node.status === 'needs_revision'
        ? 'failed'
        : isQaView && node.qaStatus === 'pending'
          ? 'reviewing'
          : node.status === 'running'
            ? 'running'
            : node.status === 'watching'
              ? 'watching'
              : node.status === 'completed'
                ? 'completed'
                : 'pending';

  const steps = liveFeed?.steps ?? [];
  const hasThinking = Boolean(liveFeed?.latestThinkingText || liveFeed?.lastAssistantText);
  const isStreamingThinkingOnly = Boolean(liveFeed?.running && !liveFeed?.lastAssistantText);
  const thinkingExpanded = showThinking || isStreamingThinkingOnly;

  const canStart =
    !isQaView &&
    Boolean(node) &&
    canManage &&
    goalActive &&
    (node!.status === 'pending' || node!.status === 'failed' || node!.status === 'needs_revision');
  const canReset =
    !isQaView &&
    Boolean(node) &&
    canManage &&
    (node!.status === 'running' || node!.status === 'watching');
  const canRetryQa =
    Boolean(node) &&
    canManage &&
    (node!.qaStatus === 'escalated' || (isQaView && node!.qaStatus === 'pending'));

  async function handleBossSubmit(e: React.FormEvent) {
    e.preventDefault();
    const text = bossInput.trim();
    if (text.length < 2) return;
    setBossBusy(true);
    try {
      if (bossMode === 'btw') {
        const res = await executeGoalInterventionApi(enterpriseId, goalId, {
          intent: 'inquiry',
          message: text,
          forceAckUnknownReceipts: false,
        });
        setBtwReply({ q: text, a: res.intervention.responseSummary });
        setBossInput('');
        notify('已收到旁路只读答复（未打断运行）', 'success');
      } else if (node && node.status === 'running') {
        const res = await steerOperatingNodeApi(enterpriseId, node.id, text);
        notify(res.note, res.deliveryStatus === 'injected_live' ? 'success' : 'info');
        setBossInput('');
        onLiveRefresh();
      } else {
        await onSubmitAnnotation({
          goalId,
          nodeId: node?.id ?? null,
          stance: canManage ? 'correct' : 'note',
          content: text,
          promoteAsPrinciple: false,
        });
        setBossInput('');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '发送失败', 'error');
    } finally {
      setBossBusy(false);
    }
  }

  async function handleBackfill(campaignId: string) {
    const trimmed = backfillUrl.trim();
    if (!trimmed) return;
    setBackfilling(true);
    try {
      await apiRequest(`/api/enterprises/${enterpriseId}/campaigns/${campaignId}/publish-url`, {
        method: 'POST',
        body: JSON.stringify({ publishedUrl: trimmed }),
      });
      notify('已回填发布链接', 'success');
      setBackfillUrl('');
      await onCheckWatches(goalId);
    } catch (err) {
      notify(err instanceof Error ? err.message : '回填失败', 'error');
    } finally {
      setBackfilling(false);
    }
  }

  const outputAndArtifacts = node ? (
    <div className="df-stack" style={{ gap: 12 }}>
      {!isQaView && node.qaStatus === 'pending' && (
        <div className="ohq-inline-banner is-warn">
          <ShieldCheck size={14} style={{ flex: 'none' }} />
          <span style={{ flex: 1 }}>初稿已交 A09 独立审查官质检中。</span>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-ghost"
            onClick={() => onSwitchQaView(true)}
          >
            查看审查日志
          </button>
        </div>
      )}

      {node.status === 'awaiting_human' && canManage && (
        <div className="ohq-gate-card df-stack" style={{ gap: 10 }}>
          <div className="df-row">
            <strong style={{ fontSize: 13.5 }}>
              {node.qaStatus === 'escalated' ? 'A09 升级待仲裁 · 请你拍板' : '到达关键卡点 · 请你拍板'}
            </strong>
            {canRetryQa && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-secondary"
                disabled={busy}
                onClick={() => void onRetryQa(node.id)}
              >
                <RefreshCw size={12} /> 重发 A09 审查
              </button>
            )}
          </div>
          <AppInput
            size="sm"
            value={gateNote}
            onValueChange={setGateNote}
            placeholder="填写拍板备注或放行条件（选填）…"
          />
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={busy}
              onClick={() => void onDecideGate(node.id, 'approve', gateNote)}
            >
              <CheckCircle2 size={13} /> 批准放行
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-secondary"
              disabled={busy}
              onClick={() => {
                setBossMode('steer');
                window.setTimeout(() => footerInputRef.current?.focus(), 40);
              }}
            >
              <MessageSquare size={12} /> 提意见微调
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              disabled={busy}
              onClick={() => void onDecideGate(node.id, 'skip', gateNote)}
            >
              <SkipForward size={13} /> 跳过此步
            </button>
          </div>
        </div>
      )}

      {(isQaView ? Boolean(liveFeed?.running || hasThinking) : node.status === 'running' || hasThinking) && (
        <div className="df-panel df-stack" style={{ gap: 8 }}>
          <div className="df-row">
            <strong className="row" style={{ gap: 6, fontSize: 13 }}>
              {liveFeed?.running ? (
                <Loader2 size={13} className="app-spin-icon" style={{ color: 'var(--brand-primary)' }} />
              ) : (
                <Sparkles size={13} style={{ color: 'var(--brand-primary)' }} />
              )}
              {isQaView ? 'A09 审查进展与输出' : 'AI 此刻思考与阶段内容'}
            </strong>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              onClick={onLiveRefresh}
            >
              <RefreshCw size={12} /> 刷新
            </button>
          </div>
          {hasThinking ? (
            <div className="df-stack" style={{ gap: 8, fontSize: 12.5, lineHeight: 1.6 }}>
              {liveFeed?.lastAssistantText && (
                <div>
                  <MarkdownMessage text={liveFeed.lastAssistantText} />
                </div>
              )}
              {liveFeed?.latestThinkingText && (
                <div className="df-panel-subtle" style={{ fontSize: 12, padding: '8px 10px' }}>
                  <button
                    type="button"
                    className="ohq-lounge-toggle"
                    onClick={() => {
                      if (!isStreamingThinkingOnly) setShowThinking((v) => !v);
                    }}
                    style={{
                      cursor: isStreamingThinkingOnly ? 'default' : 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    <span>
                      {isStreamingThinkingOnly ? '正在推理思考（实时）' : '查看底层推理草稿'}
                    </span>
                    {!isStreamingThinkingOnly &&
                      (thinkingExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />)}
                  </button>
                  {thinkingExpanded && (
                    <div style={{ marginTop: 8, color: 'var(--fg-secondary)' }}>
                      <MarkdownMessage text={liveFeed.latestThinkingText} />
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <span className="df-caption">
              {isQaView
                ? 'A09 正在读取初稿与规则资料，可切至「执行日志」查看实时核查步骤。'
                : 'AI 正在调用工具收集资料，可切至「执行日志」查看每一步结果与报错详情。'}
            </span>
          )}
        </div>
      )}

      {node.outputSummary ? (
        <div className="df-panel df-stack" style={{ gap: 8 }}>
          <strong style={{ fontSize: 13 }}>当前阶段结论</strong>
          <div style={{ fontSize: 13, lineHeight: 1.65 }}>
            <MarkdownMessage text={node.outputSummary} />
          </div>
        </div>
      ) : (
        node.status !== 'running' &&
        node.status !== 'awaiting_human' &&
        hydratedArtifacts.length === 0 && (
          <div className="df-panel-subtle">
            <span className="df-caption">当前尚无阶段输出摘要，启动后将在此实时汇总。</span>
          </div>
        )
      )}

      {reviews.length > 0 && (
        <div className="df-panel df-stack" style={{ gap: 8 }}>
          <strong className="row" style={{ gap: 6, fontSize: 13 }}>
            <ShieldCheck size={14} style={{ color: '#d97706' }} /> A09 独立审查记录（{reviews.length}）
          </strong>
          {reviews.map((r) => (
            <div key={r.id} className="df-panel-subtle df-stack" style={{ gap: 4, padding: 10 }}>
              <div className="df-row">
                <span className="ui-badge badge-muted">
                  {r.verdict === 'approved' ? '审查通过' : r.verdict === 'escalated' ? '升级仲裁' : '打回修订'}
                  {typeof r.score === 'number' ? ` · ${r.score} 分` : ''}
                </span>
                <span className="df-caption">
                  {new Date(r.createdAt).toLocaleString('zh-CN')}
                </span>
              </div>
              <span style={{ fontSize: 12.5, lineHeight: 1.5 }}>{r.summary}</span>
            </div>
          ))}
        </div>
      )}

      {hydratedArtifacts.length > 0 && (
        <div className="df-stack" style={{ gap: 8 }}>
          <strong style={{ fontSize: 13 }}>关联产出作品与资料</strong>
          {hydratedArtifacts.map((art) => (
            <div key={art.id} className="df-panel df-stack" style={{ gap: 8 }}>
              <div className="df-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <strong className="row" style={{ gap: 6, fontSize: 13 }}>
                  {art.campaign ? <ImageIcon size={14} /> : <FileText size={14} />}
                  {art.title}
                </strong>
                {art.campaign && (
                  <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-ghost"
                      onClick={() => {
                        const text = [art.campaign!.copyHeadline, art.campaign!.copyBody]
                          .filter(Boolean)
                          .join('\n\n');
                        void navigator.clipboard
                          .writeText(text)
                          .then(() => notify('已复制文案', 'success'));
                      }}
                    >
                      <Copy size={12} /> 复制
                    </button>
                    <a
                      href={`/api/enterprises/${enterpriseId}/campaigns/${art.campaign.id}/publish-pack.zip`}
                      className="ui-btn ui-btn-sm ui-btn-secondary"
                      download
                    >
                      <Download size={12} /> 打包
                    </a>
                    <Link
                      to={`/app/c/${enterpriseId}/campaigns?campaignId=${encodeURIComponent(art.campaign.id)}`}
                      className="ui-btn ui-btn-sm ui-btn-ghost"
                    >
                      去精修 <ExternalLink size={12} />
                    </Link>
                  </div>
                )}
              </div>

              {art.campaign && (art.campaign.copyHeadline || art.campaign.copyBody) && (
                <div className="df-panel-subtle df-stack" style={{ gap: 4, padding: '8px 11px', fontSize: 12.5 }}>
                  {art.campaign.copyHeadline && <strong>{art.campaign.copyHeadline}</strong>}
                  {art.campaign.copyBody && (
                    <span style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55, color: 'var(--fg-secondary)' }}>
                      {art.campaign.copyBody.slice(0, 420)}
                      {art.campaign.copyBody.length > 420 ? '…' : ''}
                    </span>
                  )}
                </div>
              )}

              {art.campaign && art.campaign.assets.length > 0 && (
                <div style={{ display: 'flex', gap: 8, overflowX: 'auto' }}>
                  {art.campaign.assets.map((asset, idx) => (
                    <button
                      key={asset.id}
                      type="button"
                      className="ohq-artifact-thumb"
                      onClick={() =>
                        setLightbox({
                          items: art.campaign!.assets.map((a) => ({
                            id: a.id,
                            url: a.fileUrl,
                            title: a.title,
                          })),
                          index: idx,
                        })
                      }
                    >
                      <img src={asset.fileUrl} alt={asset.title} />
                    </button>
                  ))}
                </div>
              )}

              {art.campaign && !art.campaign.publishedUrl && canManage && (
                <div className="row" style={{ gap: 6 }}>
                  <AppInput
                    size="sm"
                    value={backfillUrl}
                    onValueChange={setBackfillUrl}
                    placeholder="手动外发后回填真实发布链接…"
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={backfilling || !backfillUrl.trim()}
                    onClick={() => void handleBackfill(art.campaign!.id)}
                  >
                    保存链接
                  </button>
                </div>
              )}

              {art.document && <DocumentPreviewCard doc={art.document} />}
            </div>
          ))}
        </div>
      )}
    </div>
  ) : null;

  const logsPanel =
    steps.length === 0 ? (
      <div className="df-panel-subtle">
        <span className="df-caption">暂无执行步骤记录，任务启动后会实时同步在这里。</span>
      </div>
    ) : (
      <div className="df-stack" style={{ gap: 6 }}>
        {steps.map((s, i) => (
          <ExpandableTraceStep key={`${s.seq}-${i}`} step={s} />
        ))}
      </div>
    );

  const notesPanel =
    annotations.length === 0 ? (
      <div className="df-panel-subtle">
        <span className="df-caption">暂无批注记录，在底部切换到「插话纠偏」即可发起。</span>
      </div>
    ) : (
      <div className="df-stack" style={{ gap: 8 }}>
        {annotations.map((ann) => (
          <div key={ann.id} className="df-panel-subtle df-stack" style={{ gap: 6, padding: 11 }}>
            <div className="df-row">
              <span className="ui-badge badge-muted">
                {ann.stance === 'correct' ? '纠偏' : '备注'}
              </span>
              <span className="df-caption">
                {new Date(ann.createdAt).toLocaleString('zh-CN')}
              </span>
            </div>
            <p style={{ fontSize: 12.5, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
              {ann.content}
            </p>
            {canManage && (
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  onClick={() => void onPromoteMemory(ann.id)}
                >
                  <BookmarkPlus size={12} /> 存入经验库
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    );

  return (
    <div className="ohq-node-inspector">
      {showCrossGoalBanner && (
        <div className="ohq-cross-goal-bar">
          <span className="df-caption" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            所属目标：<strong style={{ color: 'var(--fg-primary)' }}>{goalTitle}</strong>
          </span>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-ghost"
            onClick={() => onOpenGoal(goalId)}
          >
            进入目标流水线 <ArrowUpRight size={12} />
          </button>
        </div>
      )}

      {/* Identity Header */}
      <div className="ohq-node-id-card">
        <HqRoleCharacter roleKey={roleKey} state={charState} size={42} />
        <div className="stack" style={{ gap: 4, flex: 1, minWidth: 0 }}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <strong style={{ fontSize: 14 }}>{roleMeta.name}</strong>
            {statusMeta && (
              <span className={`ui-badge ${statusMeta.cls}`}>
                <span className="badge-dot" />
                {statusMeta.label}
              </span>
            )}
          </div>
          {node && (
            <span style={{ fontSize: 12.5, color: 'var(--fg-secondary)', lineHeight: 1.4 }}>
              {node.title}
            </span>
          )}
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className={`ohq-prof-badge ${prof.isSenior ? 'is-senior' : ''}`}>
              {prof.label}
            </span>
            <span className="ohq-prof-badge">质检：{prof.qaText}</span>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              onClick={() => onOpenProfile(roleKey)}
            >
              <User size={12} /> 档案
            </button>
          </div>
        </div>
      </div>

      {/* Quick Lifecycle Action Strip */}
      {node && (canStart || canReset || (isQaView && canRetryQa) || node.status === 'watching') && (
        <div className="ohq-node-actions">
          {canStart && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={busy}
              onClick={() => void onRunNode(node.id)}
            >
              <Play size={12} /> 开始执行
            </button>
          )}
          {canReset && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-danger"
              disabled={busy}
              onClick={() => setConfirmReset(true)}
            >
              <Square size={11} /> 中止重置
            </button>
          )}
          {isQaView && canRetryQa && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={busy}
              onClick={() => void onRetryQa(node.id)}
            >
              <RefreshCw size={12} /> 重新发起 A09 审查
            </button>
          )}
          {node.status === 'watching' && canManage && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-secondary"
              disabled={busy}
              onClick={() => void onCheckWatches(goalId)}
            >
              <RefreshCw size={12} /> 立即巡检
            </button>
          )}
          {(node.status === 'running' || isQaView) && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              onClick={onLiveRefresh}
            >
              <RefreshCw size={12} /> 刷新实况
            </button>
          )}
        </div>
      )}

      {/* Main Content Area: Single Tabbed Column OR Side-by-Side Wide Reading */}
      <div className="ohq-node-scroll" ref={scrollAreaRef}>
        {!node ? (
          <div className="df-panel-subtle">
            <span className="df-caption">该岗位当前无进行中步骤，可在右侧查看其历史履历与能力包。</span>
          </div>
        ) : isWide ? (
          <div className="ohq-node-wide-grid">
            <div className="df-stack" style={{ gap: 12, minWidth: 0 }}>
              {outputAndArtifacts}
            </div>
            <div className="df-stack" style={{ gap: 10, minWidth: 0 }}>
              <Segments
                label="切换右侧日志与批注"
                options={[
                  { id: 'logs', label: `执行日志 (${steps.length})` },
                  { id: 'notes', label: `批注 (${annotations.length})` },
                ]}
                value={wideRightTab}
                onChange={setWideRightTab}
              />
              {wideRightTab === 'logs' ? logsPanel : notesPanel}
            </div>
          </div>
        ) : (
          <div className="df-stack" style={{ gap: 10 }}>
            <Segments
              label="切换节点详情视图"
              options={[
                { id: 'output', label: '产出与结论' },
                { id: 'logs', label: `执行日志 (${steps.length})` },
                { id: 'notes', label: `批注 (${annotations.length})` },
              ]}
              value={contentTab}
              onChange={setContentTab}
            />
            {contentTab === 'output'
              ? outputAndArtifacts
              : contentTab === 'logs'
                ? logsPanel
                : notesPanel}
          </div>
        )}
      </div>

      {/* Persistent Dual-Mode Boss Dialog Bar */}
      <div className="ohq-inspector-footer">
        {btwReply && (
          <div className="df-panel-subtle ohq-btw-inline-reply">
            <span className="df-caption" style={{ fontWeight: 600 }}>
              <MessageSquare size={12} /> 旁路答复（未打断任务）：{btwReply.q}
            </span>
            <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
              <MarkdownMessage text={btwReply.a} />
            </div>
          </div>
        )}
        <div className="df-stack" style={{ gap: 7 }}>
          <Segments
            label="切换互动方式"
            options={[
              { id: 'btw', label: '只问一句 (/btw)' },
              {
                id: 'steer',
                label: node?.status === 'running' ? '插话纠偏（实时）' : '提纠偏意见',
              },
            ]}
            value={bossMode}
            onChange={setBossMode}
          />
          <form className="row" style={{ gap: 6, flexWrap: 'nowrap' }} onSubmit={(e) => void handleBossSubmit(e)}>
            <AppInput
              ref={footerInputRef}
              size="sm"
              value={bossInput}
              onValueChange={setBossInput}
              placeholder={
                bossMode === 'btw'
                  ? '随便问进度或查到什么，绝不打断运行…'
                  : node?.status === 'running'
                    ? '直接告诉它怎么改方向，立即注入会话…'
                    : '留下修改或纠偏意见…'
              }
              style={{ flex: 1 }}
              disabled={bossBusy}
            />
            <button
              type="submit"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={bossBusy || bossInput.trim().length < 2}
            >
              <Send size={12} /> {bossBusy ? '发送中' : bossMode === 'btw' ? '询问' : '发送'}
            </button>
          </form>
        </div>
      </div>

      {confirmReset && node && (
        <ConfirmDialog
          open
          danger
          title="中止并重置此步骤？"
          description={`将把「${node.title}」重置为待执行，随后可重新启动。`}
          confirmLabel="确认重置"
          onClose={() => setConfirmReset(false)}
          onConfirm={() => {
            setConfirmReset(false);
            void onResetNode(node.id);
          }}
        />
      )}

      {lightbox && (
        <AppImageLightbox
          items={lightbox.items}
          index={lightbox.index}
          onIndexChange={(nextIndex) =>
            setLightbox((prev) => (prev ? { ...prev, index: nextIndex } : null))
          }
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
}
