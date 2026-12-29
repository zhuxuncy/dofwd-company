import {
  AlertCircle,
  BookmarkCheck,
  BookmarkPlus,
  BookMarked,
  Brain,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Copy,
  Download,
  Eye,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Send,
  ShieldAlert,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { UiTooltip } from '../../../components/UiTooltip';
import { SPRING_LIST } from '../../../lib/motion';
import type {
  AnsweredQuestion,
  ApprovalInteraction,
  ArchivedTopicSegment,
  Conversation,
  ConversationMessage,
  DisplayPart,
  FileRef,
  ImageRef,
  MessagePart,
  PendingInteraction,
  PresentedFile,
  QuestionAnswer,
  QuestionInteraction,
  ToolPart,
  TurnRecord,
} from '../../../dsh-client';
import {
  detectFilePreviewKind,
  formatPreviewBytes,
  previewKindIcon,
  type PreviewTarget,
} from './FilePreviewModal';
import { MarkdownMessage } from './MarkdownMessage';
import { ToolSmartUiBundleCard } from './smart-ui/SmartUiRenderer';
import { extractToolSmartUiBundles } from './smart-ui/tool-extractors';
import type { SmartUiAction } from './smart-ui/types';

const TOOL_LABELS: Record<string, string> = {
  // Company MCP tools
  company_get_product_profile: '读取产品档案',
  company_list_evidence: '查询已核实依据',
  company_search_evidence: '检索已核实依据',
  company_search_knowledge: '检索公司资料库',
  company_list_memories: '检索团队经验库',
  company_search_memories: '检索团队经验库',
  company_search_episodes: '检索历史情景摘要',
  company_save_episode: '沉淀情景摘要',
  company_grep_assets: '跨资产全文检索',
  company_get_brand_assets: '读取品牌视觉包',
  company_web_search: '全网联网检索',
  company_fetch_webpage: '读取公开网页',
  company_list_research_reports: '查看行业调研报告',
  company_create_research_report: '沉淀行业调研报告',
  company_ingest_image_url: '拉取外部图片入库',
  company_list_chat_images: '查看对话图片附件',
  company_save_chat_image: '保存对话原图素材',
  company_submit_campaign_deliverable: '提交推广定稿与体检',
  company_list_campaigns: '查看推广活动',
  company_get_analytics: '查看转化复盘',
  company_get_cohort_review: '查看发布后 1/3/7 天效果',
  company_get_product_analytics: '查看产品增长数据',
  company_get_channels: '查看渠道数据',
  company_list_workspace_items: '查看文件与草稿',
  company_read_workspace_item: '读取文件正文',
  company_list_tasks: '查看协作任务',
  company_save_workspace_item: '保存到我的私有',
  company_create_campaign_draft: '创建推广草稿',
  company_generate_image: '生成配图',
  company_inspect_image: '查看图片画面自检',
  company_design_cards: '设计并渲染高清中文卡片',
  company_save_visual_storyboard: '规划图片组企划',
  company_advance_campaign_stage: '确认推进创作阶段',
  company_backfill_campaign_publish_url: '回填发布链接',
  company_update_campaign_metadata: '更新活动标题与标签',
  company_generate_audio: '生成语音',
  company_generate_video: '生成视频',
  company_video_plan: '拆镜创建视频项目',
  company_video_workbench_read: '读取视频工作台',
  company_video_workbench_search: '检索视频素材',
  company_video_workbench_preview: '试算时间线/字幕',
  company_video_workbench_edit: '编辑视频工作台',
  company_video_workbench_undo: '撤销/重做时间线',
  company_video_prepare: '准备制片确认卡',
  company_create_task: '派发协作任务',
  company_submit_memory_candidate: '提交经验候选',
  company_update_product_profile: '更新产品档案',
  company_create_baseline_proposal: '整理产品资料修改方案',
  company_append_baseline_proposal_changes: '补充修改方案内容',
  company_get_baseline_proposal: '查看产品资料修改方案',
  company_create_evidence: '新增事实依据',
  company_update_evidence: '更新事实依据',
  company_create_knowledge_doc: '新增公司资料',
  company_update_knowledge_doc: '更新公司资料',
  company_archive_knowledge_doc: '归档公司资料',
  company_list_memory_candidates: '查询待审经验候选',
  company_get_campaign_detail: '读取活动详情与红线',
  company_update_campaign_draft: '更新活动草稿',
  company_run_campaign_guardrails: '运行发布红线体检',
  company_revise_campaign: 'AI 修订推广活动',
  company_manage_campaign_asset: '管理活动封面/资产',
  company_archive_campaign: '归档/恢复/复制活动',
  company_video_list_projects: '查看视频项目列表',
  company_video_revise_script: '修订视频分镜剧本',
  company_video_render_status: '查询视频渲染进度',
  company_list_channels: '查询渠道账号列表',
  company_manage_channel_account: '管理渠道账号',
  company_get_cohort_reminder: '检查到期复盘提醒',
  company_update_workspace_item: '更新/删除草稿条目',
  company_share_workspace_item: '调整草稿共享范围',
  company_promote_workspace_to_knowledge: '晋升草稿至公司资料库',
  company_update_task: '更新/删除协作任务',
  company_get_inbox: '查看待办事项',
  company_list_members: '查询公司成员',
  company_manage_thread: '管理当前任务线程',
  company_get_governance_snapshot: '查看团队运行状态',
  company_list_models_and_defaults: '查询模型池与默认路由',
  company_list_product_accounts: '查看产品体验账号',
  company_explore_product: '自主浏览体验产品页面',
  company_get_usage_and_budget: '查询预算与用量',
  company_list_roles_and_skills: '查询 AI 角色与技能',
  company_set_model_defaults: '切换默认模型路由',
  company_toggle_skill: '启停官方技能包',
  company_request_human_confirmation: '提交待你确认',
  company_request_secret_entry: '唤起 API Key 安全弹窗',
  // Official DSH built-in tools
  read: '读取文件',
  read_file: '读取文件',
  write: '写入文件',
  write_file: '写入文件',
  edit: '编辑文件',
  edit_file: '编辑文件',
  glob: '检索文件',
  grep: '搜索内容',
  working_directory: '查看目录',
  todo_write: '更新任务清单',
  present_files: '交付文件',
  skill: '加载技能',
  subagent: '委派 AI 同事',
  web_fetch: '读取公开网页',
  web_search: '联网检索',
  office_render: '渲染 Office 文档',
  office_convert: '转换 Office 文档',
  office_recalculate: '重算表格公式',
  wait_agent: '等待子任务完成',
  bash: '执行命令',
  ask_user_question: '等待你的确认',
};

const TOOL_SUMMARY_NOUN: Record<string, [string, string]> = {
  read: ['读取', '个文件'],
  read_file: ['读取', '个文件'],
  write: ['写入', '个文件'],
  write_file: ['写入', '个文件'],
  edit: ['编辑', '个文件'],
  edit_file: ['编辑', '个文件'],
  glob: ['检索目录', '次'],
  grep: ['搜索内容', '次'],
  skill: ['加载技能', '项'],
  subagent: ['委派协作', '次'],
};

function shortPathLabel(raw: string): string {
  const cleaned = raw.trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (cleaned === '/home/dsh/workspace') return 'workspace';
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length <= 2) return parts.join('/');
  return parts[parts.length - 1] ?? cleaned;
}

const ROLE_PRESET_FRIENDLY_NAMES: Record<string, string> = {
  'role-a01': '项目负责人',
  'role-a02': '渠道运营同事',
  'role-a03': '经营核算同事',
  'role-a04': '内容创作同事',
  'role-a05': '数据分析同事',
  'role-a06': '客服反馈同事',
  'role-a07': '产品策略同事',
  'role-a08': '流程运营同事',
  'role-a09': '独立审核同事',
  'role-t01': '技术同事',
};

function describeTool(name: string, argsRaw: string): { title: string; subtitle: string } {
  const title = TOOL_LABELS[name] ?? name;
  let subtitle = '';
  try {
    const parsed = JSON.parse(argsRaw) as Record<string, unknown>;
    const pathCandidate = parsed.file_path ?? parsed.filePath ?? parsed.path;
    if (typeof pathCandidate === 'string' && pathCandidate.trim()) {
      subtitle = shortPathLabel(pathCandidate);
    } else if (Array.isArray(parsed.files) && parsed.files.length > 0) {
      const first = parsed.files[0] as { path?: unknown } | undefined;
      if (first && typeof first.path === 'string') {
        subtitle =
          parsed.files.length > 1
            ? `${shortPathLabel(first.path)} 等 ${parsed.files.length} 个文件`
            : shortPathLabel(first.path);
      }
    } else if (typeof parsed.agent_preset === 'string' && parsed.agent_preset.trim()) {
      const presetKey = parsed.agent_preset.trim();
      subtitle = ROLE_PRESET_FRIENDLY_NAMES[presetKey] ?? presetKey;
    } else {
      const candidate =
        parsed.query ??
        parsed.pattern ??
        parsed.skill ??
        parsed.skill_name ??
        parsed.name ??
        parsed.title ??
        parsed.command ??
        parsed.prompt;
      if (typeof candidate === 'string' && candidate.trim()) {
        const s = candidate.trim();
        subtitle = s.length > 56 ? `${s.slice(0, 56)}…` : s;
      } else if (Array.isArray(parsed.todos)) {
        subtitle = `${parsed.todos.length} 项待办`;
      }
    }
  } catch {
    // Partial JSON while streaming tool call arguments.
  }
  return { title, subtitle };
}

function formatResultText(result: readonly DisplayPart[] | null): string {
  if (!result || result.length === 0) return '';
  return result
    .map((p) => (p.type === 'text' || p.type === 'reasoning' ? p.text : `[${p.type}]`))
    .join('\n')
    .trim();
}

function formatPrettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function formatClock(ms?: number): string {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

interface GeneratedMediaItem {
  kind: 'image' | 'audio' | 'video';
  url: string;
  title: string;
  model?: string;
}

function extractGeneratedMedia(parts: readonly MessagePart[]): GeneratedMediaItem[] {
  const out: GeneratedMediaItem[] = [];
  for (const part of parts) {
    if (part.type !== 'tool' || part.failed || !part.result) continue;
    const isImg = part.name === 'company_generate_image';
    const isCards = part.name === 'company_design_cards';
    const isAud = part.name === 'company_generate_audio';
    const isVid = part.name === 'company_generate_video';
    if (!isImg && !isCards && !isAud && !isVid) continue;
    const raw = formatResultText(part.result);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (isCards) {
        const slides = Array.isArray(parsed.slides) ? parsed.slides : [];
        slides.forEach((rawSlide, idx) => {
          if (!rawSlide || typeof rawSlide !== 'object') return;
          const slide = rawSlide as Record<string, unknown>;
          if (typeof slide.url !== 'string' || !slide.url.trim()) return;
          if (out.some((e) => e.url === slide.url)) return;
          const slideNo = typeof slide.slideIndex === 'number' ? slide.slideIndex + 1 : idx + 1;
          const slideTitle = typeof slide.title === 'string' && slide.title.trim() ? slide.title.trim().slice(0, 36) : '';
          out.push({
            kind: 'image',
            url: slide.url,
            title: slideTitle ? `P${slideNo} · ${slideTitle}` : `高清中文卡片 · P${slideNo}`,
            model: '高清中文卡片（零费用）',
          });
        });
        continue;
      }
      const list: Array<Record<string, unknown>> = [];
      if (Array.isArray(parsed.items)) {
        for (const a of parsed.items) {
          if (a && typeof a === 'object') list.push(a as Record<string, unknown>);
        }
      } else if (Array.isArray(parsed.assets)) {
        for (const a of parsed.assets) {
          if (a && typeof a === 'object') list.push(a as Record<string, unknown>);
        }
      } else if (typeof parsed.url === 'string') {
        list.push(parsed);
      }
      for (const item of list) {
        if (typeof item.url !== 'string' || !item.url.trim()) continue;
        if (out.some((e) => e.url === item.url)) continue;
        out.push({
          kind: isImg ? 'image' : isAud ? 'audio' : 'video',
          url: item.url,
          title:
            typeof item.prompt === 'string' && item.prompt.trim()
              ? item.prompt.trim().slice(0, 48)
              : isImg
                ? '生成配图'
                : isAud
                  ? '生成语音'
                  : '生成视频',
          model: typeof item.model === 'string' ? item.model : undefined,
        });
      }
    } catch {
      // Ignore non-JSON tool outputs.
    }
  }
  return out;
}

function buildActivitySummary(parts: readonly MessagePart[], streaming: boolean): string {
  const tools = parts.filter((p): p is ToolPart => p.type === 'tool');
  const hasReasoning = parts.some((p) => p.type === 'reasoning' && p.text.trim());

  if (streaming) {
    const countSuffix = tools.length > 0 ? `（已执行 ${tools.length} 步）` : '';
    const lastTool = tools[tools.length - 1];
    if (lastTool && lastTool.result === null && !lastTool.failed) {
      const { title, subtitle } = describeTool(lastTool.name, lastTool.arguments);
      return `正在${title}${subtitle ? ` ${subtitle}` : ''}…${countSuffix}`;
    }
    if (hasReasoning) return `正在思考与整理…${countSuffix}`;
    return `正在执行…${countSuffix}`;
  }

  if (tools.length === 0) {
    return '已思考';
  }

  const counts = new Map<string, number>();
  for (const t of tools) {
    counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
  }
  const segments: string[] = [];
  for (const [name, cnt] of counts.entries()) {
    const noun = TOOL_SUMMARY_NOUN[name];
    if (noun) {
      segments.push(`${noun[0]} ${cnt} ${noun[1]}`);
    } else {
      const label = TOOL_LABELS[name] ?? name;
      segments.push(cnt > 1 ? `${label} ${cnt} 次` : label);
    }
    if (segments.length >= 3) break;
  }
  const prefix = hasReasoning ? '已思考并执行' : '已执行';
  return `${prefix} ${tools.length} 步${segments.length > 0 ? ` · ${segments.join('、')}` : ''}`;
}

function ReasoningRow({ text, streaming }: { text: string; streaming?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  return (
    <div className="ag-step-item">
      <button
        type="button"
        className={`ag-step-toggle ${streaming ? 'is-running' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {streaming ? (
          <span className="md-streaming-dot" aria-hidden="true" />
        ) : (
          <Brain size={12} className="ag-step-icon" />
        )}
        <span className="ag-step-label">{streaming ? '正在思考…' : '思考过程'}</span>
        <ChevronRight size={12} className={`ag-step-chevron ${open ? 'is-open' : ''}`} />
      </button>
      {open && <div className="ag-step-detail ag-think-scroll">{text}</div>}
    </div>
  );
}

function ActivityNoteRow({ text, peek = false }: { text: string; peek?: boolean }) {
  const [open, setOpen] = useState(false);
  const cleaned = text.trim();
  if (!cleaned) return null;

  const plainSnippet = cleaned
    .replace(/```[\s\S]*?```/g, '[代码块]')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (peek) {
    return <div className="dsh-activity-note-peek">{plainSnippet}</div>;
  }

  const isLongOrStructured = cleaned.length > 160 || /^#{1,6}\s|\|/m.test(cleaned) || cleaned.includes('\n');
  if (!isLongOrStructured) {
    return <div className="dsh-activity-note">{cleaned}</div>;
  }

  return (
    <div className="dsh-activity-note-block">
      {open ? (
        <div className="dsh-activity-note-expanded">
          <MarkdownMessage text={cleaned} />
        </div>
      ) : (
        <div className="dsh-activity-note">{plainSnippet}</div>
      )}
      <button
        type="button"
        className="dsh-activity-note-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? '收起过程正文' : `展开过程正文（${cleaned.length} 字）`}
      </button>
    </div>
  );
}

function ToolCallRow({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(false);
  const { title, subtitle } = describeTool(part.name, part.arguments);
  const running = part.result === null && !part.failed;
  const resultText = formatResultText(part.result);

  return (
    <div className="ag-step-item">
      <button
        type="button"
        className={`ag-step-toggle ${running ? 'is-running' : ''} ${part.failed ? 'is-failed' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {running ? (
          <Loader2 size={12} className="spin ag-step-icon" />
        ) : part.failed ? (
          <CircleAlert size={12} className="dsh-icon-fail" />
        ) : (
          <CheckCircle2 size={12} className="dsh-icon-ok" />
        )}
        {part.name === 'skill' ? (
          <Sparkles size={11} className="ag-step-icon" style={{ opacity: 0.8 }} />
        ) : (
          <Wrench size={11} className="ag-step-icon" style={{ opacity: 0.55 }} />
        )}
        <span className="ag-step-label">{title}</span>
        {subtitle && <span className="ag-step-meta dsh-tool-sub">{subtitle}</span>}
        <ChevronRight size={12} className={`ag-step-chevron ${open ? 'is-open' : ''}`} />
      </button>
      {open && (
        <div className="ag-step-detail dsh-tool-body">
          {part.arguments.trim() && (
            <div className="dsh-tool-section">
              <div className="ag-trace-label">参数</div>
              <pre className="dsh-tool-pre">{formatPrettyJson(part.arguments)}</pre>
            </div>
          )}
          {resultText && (
            <div className="dsh-tool-section">
              <div className="ag-trace-label">{part.failed ? '错误详情' : '返回结果'}</div>
              <pre className="dsh-tool-pre">
                {resultText.length > 2400 ? `${resultText.slice(0, 2400)}\n…` : resultText}
              </pre>
            </div>
          )}
          {part.errorReason && !resultText && (
            <div className="dsh-tool-section">
              <div className="ag-trace-label">错误</div>
              <div style={{ color: 'var(--wc-red)', fontSize: 12 }}>{part.errorReason}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const LIVE_PEEK_LIMIT = 3;

/**
 * Antigravity / Claude Code / Codex style bounded activity container:
 * - While running (collapsed by default): shows a 1-line live status header + sliding window of the latest 3 steps.
 * - Once finished: collapses into a single calm summary line.
 * - When expanded: strictly height-capped and internally scrollable (`max-height: min(40dvh, 320px)`).
 */
function ActivityTimelineGroup({
  parts,
  streaming,
}: {
  parts: readonly MessagePart[];
  streaming: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const prevStreamingRef = useRef(streaming);
  const timelineScrollRef = useRef<HTMLDivElement>(null);
  const stickBottomRef = useRef(true);

  const meaningfulParts = parts.filter((part) => {
    if (part.type === 'tool') return true;
    if (part.type === 'reasoning') return Boolean(part.text.trim());
    if (part.type === 'text') return Boolean(part.text.trim());
    return false;
  });

  // Auto-collapse once a streaming turn finishes, matching Codex / Claude Code / Antigravity.
  useEffect(() => {
    if (prevStreamingRef.current && !streaming) {
      setExpanded(false);
    }
    prevStreamingRef.current = streaming;
  }, [streaming]);

  // Keep expanded scrollable timeline pinned to newest step while streaming unless user scrolled up.
  useEffect(() => {
    if (!expanded || !streaming || !stickBottomRef.current) return;
    const el = timelineScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [expanded, streaming, meaningfulParts.length]);

  if (meaningfulParts.length === 0) return null;
  const summary = buildActivitySummary(meaningfulParts, streaming);
  const hiddenCount = Math.max(0, meaningfulParts.length - LIVE_PEEK_LIMIT);
  const peekParts = meaningfulParts.slice(-LIVE_PEEK_LIMIT);

  return (
    <div className="dsh-activity-group">
      <button
        type="button"
        className={`dsh-activity-summary ${streaming ? 'is-running' : ''}`}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {streaming ? (
          <span className="md-streaming-dot" aria-hidden="true" />
        ) : (
          <Sparkles size={12} className="ag-step-icon" />
        )}
        <span>{summary}</span>
        <span className="dsh-activity-summary-meta">
          {expanded ? '收起' : `查看全部 ${meaningfulParts.length} 项`}
        </span>
        <ChevronRight size={12} className={`ag-step-chevron ${expanded ? 'is-open' : ''}`} />
      </button>

      {streaming && !expanded && (
        <div className="dsh-activity-peek" aria-live="polite">
          {hiddenCount > 0 && (
            <button
              type="button"
              className="dsh-activity-older-btn"
              onClick={() => setExpanded(true)}
            >
              … 还有 {hiddenCount} 项已完成，点击展开完整过程
            </button>
          )}
          {peekParts.map((part, idx) => {
            const isLast = idx === peekParts.length - 1;
            if (part.type === 'reasoning') {
              return <ReasoningRow key={`pr-${idx}`} text={part.text} streaming={isLast} />;
            }
            if (part.type === 'tool') {
              return <ToolCallRow key={`pt-${part.id}-${idx}`} part={part} />;
            }
            if (part.type === 'text') {
              return <ActivityNoteRow key={`pn-${idx}`} text={part.text} peek />;
            }
            return null;
          })}
        </div>
      )}

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="timeline"
            ref={timelineScrollRef}
            className="dsh-activity-timeline is-scrollable"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
            }}
          >
            {meaningfulParts.map((part, idx) => {
              if (part.type === 'reasoning') {
                return (
                  <ReasoningRow
                    key={`r-${idx}`}
                    text={part.text}
                    streaming={streaming && idx === meaningfulParts.length - 1}
                  />
                );
              }
              if (part.type === 'tool') {
                return <ToolCallRow key={`t-${part.id}-${idx}`} part={part} />;
              }
              if (part.type === 'text') {
                return <ActivityNoteRow key={`n-${idx}`} text={part.text} />;
              }
              return null;
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function DeliverableCard({
  file,
  onPreview,
  onDownload,
  onLoadPreviewBlob,
}: {
  file: PresentedFile;
  onPreview: (target: PreviewTarget) => void;
  onDownload: (path: string) => Promise<void>;
  onLoadPreviewBlob?: (
    path: string,
  ) => Promise<{ status: 'too-large'; bytes: number } | { status: 'ok'; blob: Blob; version: string }>;
}) {
  const filename = file.path.split('/').pop() || file.path;
  const kind = detectFilePreviewKind(filename);
  const Icon = previewKindIcon(kind);
  const isMedia = kind === 'image' || kind === 'video' || kind === 'audio';
  const [inlineUrl, setInlineUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!isMedia || !onLoadPreviewBlob) return;
    let active = true;
    let localUrl: string | null = null;
    void onLoadPreviewBlob(file.path)
      .then((res) => {
        if (!active || res.status !== 'ok') return;
        localUrl = URL.createObjectURL(res.blob);
        setInlineUrl(localUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [file.path, isMedia, onLoadPreviewBlob]);

  const target: PreviewTarget = { name: filename, path: file.path, description: file.description, kind };

  if (isMedia && inlineUrl) {
    return (
      <div className={`dsh-media-preview is-${kind}`}>
        {kind === 'image' && (
          <button
            type="button"
            className="wc-img-trigger"
            aria-label={`放大预览 ${filename}`}
            onClick={() => onPreview({ ...target, url: inlineUrl })}
          >
            <img src={inlineUrl} alt={filename} className="dsh-media-thumb" />
          </button>
        )}
        {kind === 'video' && (
          <video controls playsInline src={inlineUrl} className="dsh-media-video-inline" />
        )}
        {kind === 'audio' && (
          <audio controls src={inlineUrl} style={{ width: '100%' }} />
        )}
        <div className="dsh-deliverable-foot">
          <UiTooltip content={filename} sub={file.description || undefined} className="dsh-foot-tooltip">
            <span className="dsh-deliverable-name">{filename}</span>
          </UiTooltip>
          <div className="dsh-deliverable-actions">
            <UiTooltip content="在线预览">
              <button
                type="button"
                className="dsh-card-icon-btn"
                aria-label={`预览 ${filename}`}
                onClick={() => onPreview({ ...target, url: inlineUrl })}
              >
                <Eye size={14} />
              </button>
            </UiTooltip>
            <UiTooltip content="下载文件">
              <button
                type="button"
                className="dsh-card-icon-btn"
                aria-label={`下载 ${filename}`}
                onClick={() => void onDownload(file.path)}
              >
                <Download size={14} />
              </button>
            </UiTooltip>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="dsh-deliverable-card">
      <UiTooltip content={filename} sub={file.description || undefined} className="dsh-deliverable-tooltip">
        <button
          type="button"
          className="dsh-deliverable-main"
          onClick={() => onPreview(target)}
          aria-label={`在线预览 ${filename}`}
        >
          <span className="dsh-deliverable-icon">
            <Icon size={16} />
          </span>
          <span className="dsh-deliverable-info">
            <strong className="dsh-deliverable-name">{filename}</strong>
            {file.description && <small className="dsh-deliverable-desc">{file.description}</small>}
          </span>
        </button>
      </UiTooltip>
      <div className="dsh-deliverable-actions">
        <UiTooltip content="在线预览">
          <button
            type="button"
            className="dsh-card-icon-btn"
            aria-label={`预览 ${filename}`}
            onClick={() => onPreview(target)}
          >
            <Eye size={14} />
          </button>
        </UiTooltip>
        <UiTooltip content="下载文件">
          <button
            type="button"
            className="dsh-card-icon-btn"
            aria-label={`下载 ${filename}`}
            onClick={() => void onDownload(file.path)}
          >
            <Download size={14} />
          </button>
        </UiTooltip>
      </div>
    </div>
  );
}

function GeneratedMediaCard({
  item,
  onPreview,
}: {
  item: GeneratedMediaItem;
  onPreview: (target: PreviewTarget) => void;
}) {
  return (
    <div className={`dsh-media-preview is-${item.kind}`}>
      {item.kind === 'image' && (
        <button
          type="button"
          className="wc-img-trigger"
          aria-label={`放大预览 ${item.title}`}
          onClick={() => onPreview({ name: item.title, url: item.url, kind: 'image' })}
        >
          <img src={item.url} alt={item.title} className="dsh-media-thumb" />
        </button>
      )}
      {item.kind === 'video' && (
        <video controls playsInline src={item.url} className="dsh-media-video-inline" />
      )}
      {item.kind === 'audio' && (
        <audio controls src={item.url} style={{ width: '100%' }} />
      )}
      <div className="dsh-deliverable-foot">
        <UiTooltip
          content={item.title}
          sub={item.model ? `模型：${item.model}` : undefined}
          className="dsh-foot-tooltip"
        >
          <span className="dsh-deliverable-name">
            {item.title}
            {item.model ? ` · ${item.model}` : ''}
          </span>
        </UiTooltip>
        <div className="dsh-deliverable-actions">
          <UiTooltip content="在线预览">
            <button
              type="button"
              className="dsh-card-icon-btn"
              aria-label={`预览 ${item.title}`}
              onClick={() => onPreview({ name: item.title, url: item.url, kind: item.kind })}
            >
              <Eye size={14} />
            </button>
          </UiTooltip>
          <UiTooltip content="下载文件">
            <a
              href={`${item.url}${item.url.includes('?') ? '&' : '?'}download=1`}
              download
              className="dsh-card-icon-btn"
              aria-label={`下载 ${item.title}`}
            >
              <Download size={14} />
            </a>
          </UiTooltip>
        </div>
      </div>
    </div>
  );
}

function UserImageAttachmentCard({
  attachment,
  sessionId,
  onLoadImageAttachment,
  onPreview,
}: {
  attachment: ImageRef;
  sessionId: string | null;
  onLoadImageAttachment?: (attachment: ImageRef, sessionId?: string | null) => Promise<string>;
  onPreview: (target: PreviewTarget) => void;
}) {
  const label = attachment.name?.trim() || '图片附件';
  const sizeLabel = formatPreviewBytes(attachment.bytes);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(!onLoadImageAttachment);

  useEffect(() => {
    if (!onLoadImageAttachment) {
      setImageUrl(null);
      setFailed(true);
      return;
    }
    let active = true;
    setImageUrl(null);
    setFailed(false);
    // EnterpriseDshStore owns the object URL lifetime so lightbox previews remain valid across re-renders.
    void onLoadImageAttachment(attachment, sessionId)
      .then((url) => {
        if (!active) return;
        setImageUrl(url);
      })
      .catch(() => {
        if (!active) return;
        setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [attachment.attachmentId, onLoadImageAttachment, sessionId]);

  if (failed) {
    return (
      <div className="wc-user-att-file" title={`${label}（${sizeLabel}）`}>
        <span className="wc-user-att-file-icon" aria-hidden="true">
          <ImageIcon size={15} />
        </span>
        <span className="wc-user-att-file-info">
          <span className="wc-user-att-file-name">{label}</span>
          <small>{sizeLabel} · 暂不可预览</small>
        </span>
      </div>
    );
  }

  if (!imageUrl) {
    return (
      <div className="wc-user-att-image-loading" aria-busy="true">
        <Loader2 size={14} className="spin" aria-hidden="true" />
        <span className="wc-user-att-file-info">
          <span className="wc-user-att-file-name">{label}</span>
          <small>{sizeLabel}</small>
        </span>
      </div>
    );
  }

  return (
    <button
      type="button"
      className="wc-user-att-image-card"
      aria-label={`预览图片 ${label}`}
      onClick={() =>
        onPreview({
          id: `user-img:${attachment.attachmentId}`,
          name: label,
          url: imageUrl,
          kind: 'image',
          source: 'attachment',
        })
      }
    >
      <img src={imageUrl} alt={label} className="wc-user-att-img" />
      <span className="wc-user-att-image-cap">
        <span className="wc-user-att-file-name" title={label}>{label}</span>
        <small>{sizeLabel}</small>
      </span>
    </button>
  );
}

function UserFileAttachmentCard({ attachment }: { attachment: FileRef }) {
  const Icon = previewKindIcon(detectFilePreviewKind(attachment.name));
  const sizeLabel = formatPreviewBytes(attachment.bytes);
  return (
    <div className="wc-user-att-file" title={`${attachment.name}（${sizeLabel}）`}>
      <span className="wc-user-att-file-icon" aria-hidden="true">
        <Icon size={15} />
      </span>
      <span className="wc-user-att-file-info">
        <span className="wc-user-att-file-name">{attachment.name}</span>
        <small>{sizeLabel}</small>
      </span>
    </div>
  );
}

function ApprovalCard({
  item,
  busy,
  onRespond,
}: {
  item: ApprovalInteraction;
  busy: boolean;
  onRespond: (item: ApprovalInteraction, allow: boolean) => Promise<void>;
}) {
  return (
    <motion.div
      className="dsh-prompt-panel"
      role="region"
      aria-label="操作审批确认"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SPRING_LIST}
    >
      <div className="dsh-prompt-head">
        <span className="row" style={{ gap: 6, minWidth: 0 }}>
          <ShieldAlert size={15} style={{ color: 'var(--wc-amber)', flex: 'none' }} />
          <span>
            请求执行：<strong>{TOOL_LABELS[item.toolName] ?? item.toolName}</strong>
          </span>
        </span>
      </div>
      {item.reason && (
        <div className="dsh-prompt-body">
          <div className="dsh-approval-reason">{item.reason}</div>
        </div>
      )}
      <div className="dsh-prompt-foot">
        <span className="dsh-prompt-hint">请确认是否允许执行本次操作</span>
        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-ghost"
            disabled={busy}
            onClick={() => void onRespond(item, false)}
          >
            拒绝
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={busy}
            onClick={() => void onRespond(item, true)}
          >
            允许一次
          </button>
        </div>
      </div>
    </motion.div>
  );
}

function QuestionCard({
  item,
  busy,
  onRespond,
}: {
  item: QuestionInteraction;
  busy: boolean;
  onRespond: (item: PendingInteraction, answers: readonly QuestionAnswer[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});

  function toggle(qId: string, label: string, multi?: boolean) {
    setSelected((prev) => {
      const cur = prev[qId] ?? [];
      if (!multi) return { ...prev, [qId]: [label] };
      return {
        ...prev,
        [qId]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label],
      };
    });
  }

  const hasAnyAnswer = item.questions.some(
    (q) => (selected[q.id]?.length ?? 0) > 0 || Boolean(custom[q.id]?.trim()),
  );
  const hasMulti = item.questions.some((q) => q.multiSelect);

  function submit() {
    if (busy || !hasAnyAnswer) return;
    const answers: QuestionAnswer[] = item.questions.map((q) => ({
      id: q.id,
      selected: selected[q.id] ?? [],
      ...(custom[q.id]?.trim() ? { custom: custom[q.id]!.trim() } : {}),
    }));
    void onRespond(item, answers);
  }

  return (
    <motion.div
      className="dsh-prompt-panel"
      role="region"
      aria-label="AI 追问确认"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SPRING_LIST}
    >
      <div className="dsh-prompt-head">
        <span className="row" style={{ gap: 6, minWidth: 0 }}>
          <HelpCircle size={15} style={{ color: 'var(--wc-accent)', flex: 'none' }} />
          <span>需要你的确认</span>
        </span>
        {item.questions.length > 1 && (
          <span className="muted" style={{ fontSize: 11.5 }}>
            共 {item.questions.length} 项
          </span>
        )}
      </div>

      <div className="dsh-prompt-body">
        {item.questions.map((q) => (
          <div key={q.id} className="stack" style={{ gap: 8 }}>
            <p className="dsh-prompt-question">{q.question}</p>
            {q.detail && (
              <div className="dsh-approval-reason">
                <MarkdownMessage text={q.detail} />
              </div>
            )}
            {q.options && q.options.length > 0 && (
              <div className="dsh-prompt-options">
                {q.options.map((opt, idx) => {
                  const picked = (selected[q.id] ?? []).includes(opt.label);
                  const optDesc =
                    'description' in opt && typeof opt.description === 'string'
                      ? opt.description
                      : undefined;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      className={`dsh-prompt-option ${picked ? 'is-selected' : ''}`}
                      onClick={() => toggle(q.id, opt.label, q.multiSelect)}
                    >
                      <span className="dsh-prompt-index" aria-hidden="true">
                        {idx + 1}
                      </span>
                      <span className="dsh-prompt-opt-text">
                        <span>{opt.label}</span>
                        {optDesc && <span className="dsh-prompt-opt-desc">{optDesc}</span>}
                      </span>
                      {picked && <Check size={14} className="dsh-prompt-check" />}
                    </button>
                  );
                })}
              </div>
            )}
            <input
              id={`dsh-q-custom-${q.id}`}
              name={`q-${q.id}`}
              className="dsh-prompt-input"
              placeholder="其他意见或补充说明（回车提交）…"
              value={custom[q.id] ?? ''}
              onChange={(e) => setCustom((prev) => ({ ...prev, [q.id]: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
          </div>
        ))}
      </div>

      <div className="dsh-prompt-foot">
        <span className="dsh-prompt-hint">
          {hasMulti ? '可多选，也可直接输入补充说明' : '点击选项或输入补充说明后提交'}
        </span>
        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-primary"
          disabled={busy || !hasAnyAnswer}
          onClick={submit}
        >
          提交回答
        </button>
      </div>
    </motion.div>
  );
}

/**
 * Codex / Claude Code / Antigravity style centered interaction dock anchored directly above the composer
 * so pending questions and tool approvals stay visible regardless of scroll position.
 */
export function DshInteractionDock({
  interactions,
  submittingIds,
  onRespondApproval,
  onRespondQuestion,
}: {
  interactions: readonly PendingInteraction[];
  submittingIds: ReadonlySet<string>;
  onRespondApproval: (item: ApprovalInteraction, allow: boolean) => Promise<void>;
  onRespondQuestion: (item: PendingInteraction, answers: readonly QuestionAnswer[]) => Promise<void>;
}) {
  if (interactions.length === 0) return null;
  return (
    <div className="dsh-interaction-dock">
      {interactions.map((inter) =>
        inter.kind === 'approval' ? (
          <ApprovalCard
            key={inter.id}
            item={inter}
            busy={submittingIds.has(inter.id)}
            onRespond={onRespondApproval}
          />
        ) : (
          <QuestionCard
            key={inter.id}
            item={inter}
            busy={submittingIds.has(inter.id)}
            onRespond={onRespondQuestion}
          />
        ),
      )}
    </div>
  );
}

function formatDateGroupLabel(timestampMs: number): string {
  const target = new Date(timestampMs);
  const now = new Date();
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (sameDay(target, now)) return '今天';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(target, yesterday)) return '昨天';
  return `${target.getFullYear()}年${target.getMonth() + 1}月${target.getDate()}日`;
}

function dateGroupKey(timestampMs: number): string {
  const d = new Date(timestampMs);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

interface GroupedItem {
  kind: 'user' | 'assistant_turn' | 'error' | 'compacted';
  id: string;
  seq?: number | null;
  timestampMs?: number;
  parts: MessagePart[];
  files: PresentedFile[];
  questions?: AnsweredQuestion[];
  streaming?: boolean;
  errorText?: string;
  compactSummary?: string;
}

function buildGroupedTranscript(input: {
  messages: readonly ConversationMessage[];
  turnRecords: readonly TurnRecord[];
  live?: ConversationMessage | null;
}): GroupedItem[] {
  const groups: GroupedItem[] = [];
  const filesByTurn = new Map<number, PresentedFile[]>();
  const errorByTurn = new Map<
    number,
    { seq: number; turn: number; timestampMs?: number; errorMessage: string }
  >();
  const compactions: Array<{ seq: number; timestampMs?: number; summary?: string }> = [];

  for (const rec of input.turnRecords) {
    if (rec.kind === 'files') {
      const list = filesByTurn.get(rec.turn) ?? [];
      list.push(...rec.files);
      filesByTurn.set(rec.turn, list);
    } else if (rec.kind === 'end' && rec.reason === 'error' && rec.errorMessage) {
      const prev = errorByTurn.get(rec.turn);
      if (!prev || rec.seq >= prev.seq) {
        errorByTurn.set(rec.turn, {
          seq: rec.seq,
          turn: rec.turn,
          timestampMs: rec.timestampMs,
          errorMessage: rec.errorMessage,
        });
      }
    } else if (rec.kind === 'compacted') {
      compactions.push({ seq: rec.seq, timestampMs: rec.timestampMs, summary: rec.summary });
    }
  }
  compactions.sort((a, b) => a.seq - b.seq);
  const turnErrors = [...errorByTurn.values()].sort((a, b) => a.seq - b.seq);
  let compIdx = 0;
  let errIdx = 0;

  // Flush turn errors and compaction markers together in true ascending seq order so
  // historical errors from turns without assistant output never sink to the bottom.
  const flushMarkersUpTo = (maxSeq: number) => {
    while (compIdx < compactions.length || errIdx < turnErrors.length) {
      const nextComp = compactions[compIdx];
      const nextErr = turnErrors[errIdx];
      const compReady = nextComp !== undefined && nextComp.seq <= maxSeq;
      const errReady = nextErr !== undefined && nextErr.seq <= maxSeq;
      if (!compReady && !errReady) break;
      if (compReady && (!errReady || nextComp.seq <= nextErr.seq)) {
        compIdx += 1;
        groups.push({
          kind: 'compacted',
          id: `compact-${nextComp.seq}`,
          seq: nextComp.seq,
          timestampMs: nextComp.timestampMs,
          parts: [],
          files: [],
          compactSummary: nextComp.summary,
        });
      } else if (nextErr) {
        errIdx += 1;
        groups.push({
          kind: 'error',
          id: `turn-err-${nextErr.turn}`,
          seq: nextErr.seq,
          timestampMs: nextErr.timestampMs,
          parts: [],
          files: [],
          errorText: nextErr.errorMessage,
        });
      }
    }
  };

  const allMessages: Array<ConversationMessage & { _live?: boolean }> = [
    ...input.messages,
    ...(input.live ? [{ ...input.live, _live: true }] : []),
  ];

  for (const msg of allMessages) {
    if (msg._live) {
      flushMarkersUpTo(Number.POSITIVE_INFINITY);
    } else if (msg.seq !== null) {
      flushMarkersUpTo(msg.seq);
    }
    if (msg.role === 'context') continue;
    if (msg.role === 'user') {
      groups.push({
        kind: 'user',
        id: msg.id,
        seq: msg.seq,
        timestampMs: msg.timestampMs,
        parts: [...msg.parts],
        files: [],
        ...(msg.questions ? { questions: msg.questions } : {}),
      });
      continue;
    }
    const prev = groups[groups.length - 1];
    if (prev && prev.kind === 'assistant_turn') {
      prev.parts.push(...msg.parts);
      if (msg.timestampMs) prev.timestampMs = msg.timestampMs;
      if (msg._live) prev.streaming = true;
      if (msg.turn !== undefined && filesByTurn.has(msg.turn)) {
        for (const f of filesByTurn.get(msg.turn)!) {
          if (!prev.files.some((e) => e.path === f.path)) prev.files.push(f);
        }
      }
    } else {
      groups.push({
        kind: 'assistant_turn',
        id: msg.id,
        seq: msg.seq,
        timestampMs: msg.timestampMs,
        parts: [...msg.parts],
        files: msg.turn !== undefined ? [...(filesByTurn.get(msg.turn) ?? [])] : [],
        streaming: Boolean(msg._live),
      });
    }
  }

  flushMarkersUpTo(Number.POSITIVE_INFINITY);

  return groups;
}

const INTERACTIVE_HANDOFF_TOOLS = new Set([
  'ask_user_question',
  'company_request_human_confirmation',
  'company_request_secret_entry',
  'company_video_prepare',
  'present_files',
]);

function splitTurnParts(
  parts: readonly MessagePart[],
  hasPendingInteraction = false,
): {
  activityParts: MessagePart[];
  finalTextParts: Array<{ type: 'text'; text: string }>;
} {
  let lastWorkIdx = -1;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i];
    if (part?.type === 'reasoning') {
      lastWorkIdx = i;
      break;
    }
    if (part?.type === 'tool' && !INTERACTIVE_HANDOFF_TOOLS.has(part.name)) {
      lastWorkIdx = i;
      break;
    }
  }
  const activityParts: MessagePart[] = [];
  const finalTextParts: Array<{ type: 'text'; text: string }> = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (i <= lastWorkIdx) {
      activityParts.push(part);
    } else if (part.type === 'text' && part.text.trim()) {
      finalTextParts.push({ type: 'text', text: part.text });
    } else {
      activityParts.push(part);
    }
  }
  if (finalTextParts.length === 0 && hasPendingInteraction) {
    for (let i = activityParts.length - 1; i >= 0; i -= 1) {
      const candidate = activityParts[i];
      if (candidate?.type === 'text' && candidate.text.trim().length >= 40) {
        activityParts.splice(i, 1);
        finalTextParts.push({ type: 'text', text: candidate.text });
        break;
      }
    }
  }
  return { activityParts, finalTextParts };
}

export function extractDshPreviewTargets(conversation: Conversation): PreviewTarget[] {
  const out: PreviewTarget[] = [];
  const seen = new Set<string>();
  for (const rec of conversation.turnRecords) {
    if (rec.kind !== 'files') continue;
    for (const f of rec.files) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      const name = shortPathLabel(f.path);
      out.push({
        id: `dsh-file:${f.path}`,
        name,
        path: f.path,
        description: f.description,
        kind: detectFilePreviewKind(name),
        source: 'deliverable',
      });
    }
  }
  const allMessages: ConversationMessage[] = [
    ...conversation.messages,
    ...(conversation.live ? [conversation.live] : []),
  ];
  for (const msg of allMessages) {
    for (const media of extractGeneratedMedia(msg.parts)) {
      if (seen.has(media.url)) continue;
      seen.add(media.url);
      out.push({
        id: `dsh-media:${media.url}`,
        name: media.title,
        url: media.url,
        kind: media.kind,
        source: 'media',
      });
    }
  }
  return out;
}

export function DshTranscriptView({
  enterpriseId,
  roleKey,
  roleName,
  userName,
  conversation,
  archivedSegments = [],
  unloadedArchivedCount = 0,
  hasMoreHistory,
  loadingEarlier = false,
  interactions,
  submittingIds,
  onDownloadFile,
  onPreviewFile,
  onLoadPreviewBlob,
  onLoadImageAttachment,
  onRespondApproval,
  onRespondQuestion,
  onSaveMarkdown,
  onDistillKnowledge,
  onHandoffToHq,
  onSmartAction,
  onLoadEarlier,
}: {
  enterpriseId?: string;
  roleKey: string;
  roleName: string;
  userName: string;
  conversation: Conversation;
  archivedSegments?: readonly ArchivedTopicSegment[];
  unloadedArchivedCount?: number;
  hasMoreHistory?: boolean;
  loadingEarlier?: boolean;
  interactions: PendingInteraction[];
  submittingIds: ReadonlySet<string>;
  onDownloadFile: (path: string) => Promise<void>;
  onPreviewFile: (target: PreviewTarget) => void;
  onLoadPreviewBlob: (
    path: string,
  ) => Promise<{ status: 'too-large'; bytes: number } | { status: 'ok'; blob: Blob; version: string }>;
  onLoadImageAttachment?: (attachment: ImageRef, sessionId?: string | null) => Promise<string>;
  onRespondApproval: (item: ApprovalInteraction, allow: boolean) => Promise<void>;
  onRespondQuestion: (item: PendingInteraction, answers: readonly QuestionAnswer[]) => Promise<void>;
  onSaveMarkdown: (targetOwnerType: 'human' | 'ai_role', text: string) => Promise<void>;
  onDistillKnowledge?: (payload: { title: string; content: string; roleKey?: string }) => void;
  onHandoffToHq?: (payload: {
    title: string;
    headline: string;
    body: string;
    assetUrls: string[];
    sourceMessageId?: string;
  }) => Promise<void>;
  onSmartAction?: (action: SmartUiAction) => void;
  onLoadEarlier: () => Promise<void>;
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedHumanIds, setSavedHumanIds] = useState<Set<string>>(() => new Set());
  const [savedAiIds, setSavedAiIds] = useState<Set<string>>(() => new Set());
  const [handedOffIds, setHandedOffIds] = useState<Set<string>>(() => new Set());
  const [handoffBusyId, setHandoffBusyId] = useState<string | null>(null);

  const showLoadEarlier = hasMoreHistory ?? conversation.hasMore;
  const loadEarlierLabel = loadingEarlier
    ? '正在加载更早记录…'
    : !conversation.hasMore && !(archivedSegments[0]?.hasMore) && unloadedArchivedCount > 0
      ? `查看更早的 ${unloadedArchivedCount} 个历史话题`
      : '加载更早的对话记录';
  const isClearedEmpty =
    conversation.messages.length === 0 &&
    !conversation.live &&
    !conversation.running &&
    archivedSegments.length === 0 &&
    unloadedArchivedCount > 0;

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((p) => (p === id ? null : p)), 1600);
    } catch {
      // Ignore clipboard failure in restricted context.
    }
  }

  async function save(id: string, owner: 'human' | 'ai_role', text: string) {
    await onSaveMarkdown(owner, text);
    if (owner === 'human') setSavedHumanIds((p) => new Set(p).add(id));
    else setSavedAiIds((p) => new Set(p).add(id));
  }

  const sections: Array<{
    key: string;
    sessionId: string | null;
    topicLabel?: string;
    dividerAfter?: boolean;
    items: GroupedItem[];
  }> = [
    ...archivedSegments.map((seg) => ({
      key: `seg-${seg.sessionId}`,
      sessionId: seg.sessionId,
      topicLabel: seg.topicLabel,
      dividerAfter: true,
      items: buildGroupedTranscript({ messages: seg.messages, turnRecords: seg.turnRecords }),
    })),
    {
      key: 'active-seg',
      sessionId: conversation.sessionId,
      items: buildGroupedTranscript({
        messages: conversation.messages,
        turnRecords: conversation.turnRecords,
        live: conversation.live,
      }),
    },
  ];

  let lastDateKey = '';

  return (
    <>
      {showLoadEarlier && (
        <div className="wc-load-earlier-wrap">
          <button
            type="button"
            className="wc-load-earlier-btn"
            disabled={loadingEarlier}
            onClick={() => void onLoadEarlier()}
          >
            {loadingEarlier ? <Loader2 size={13} className="spin" /> : null}
            {loadEarlierLabel}
          </button>
        </div>
      )}

      {isClearedEmpty && (
        <div className="wc-cleared-hint" role="status">
          当前画面已清空，可直接开始新对话（历史记录已折叠保留）
        </div>
      )}

      {sections.map((section) => (
        <div key={section.key} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {section.items.map((item) => {
            if (item.kind === 'compacted') {
              let compactDateHeader: string | null = null;
              if (item.timestampMs) {
                const dk = dateGroupKey(item.timestampMs);
                if (dk !== lastDateKey) {
                  lastDateKey = dk;
                  compactDateHeader = formatDateGroupLabel(item.timestampMs);
                }
              }
              return (
                <div key={item.id} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {compactDateHeader && (
                    <div className="wc-date-divider">
                      <span>{compactDateHeader}</span>
                    </div>
                  )}
                  <div data-msg-anchor={item.id} className="wc-compact-divider">
                    <span>
                      以上上下文已压缩 · 历史记录仍保留
                      {item.compactSummary ? `（${item.compactSummary}）` : ''}
                    </span>
                  </div>
                </div>
              );
            }

            const body = (() => {
              if (item.kind === 'error') {
                const isGovernanceBlock =
                  typeof item.errorText === 'string' &&
                  /(VACANT|EMPTY|EMERGENCY_STOPPED|HISTORICAL_PROOF_MISSING|CLOCK_DEGRADED|空缺|停派|控制中心|历史到期依据|时钟回拨)/i.test(
                    item.errorText,
                  );
                const entMatch = typeof window !== 'undefined' ? window.location.pathname.match(/\/app\/c\/([^/]+)/) : null;
                const currentEntId = entMatch?.[1] ?? null;
                return (
                  <div className="wc-msg is-ai" data-msg-anchor={item.id}>
                    <span className={`wc-avatar is-lg role-${roleKey}`}>{roleName.slice(0, 1)}</span>
                    <div className="wc-msg-body">
                      <div className="wc-msg-error-card stack" role="alert" style={{ gap: 8 }}>
                        <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
                          <AlertCircle size={15} className="wc-msg-error-icon" />
                          <span>{item.errorText}</span>
                        </div>
                        {isGovernanceBlock && currentEntId && (
                          <div className="row" style={{ gap: 8 }}>
                            <a
                              href={`/app/c/${currentEntId}/governance-hub`}
                              className="ui-btn ui-btn-sm"
                              style={{ textDecoration: 'none' }}
                            >
                              前往控制中心预览并激活任职 →
                            </a>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              }

              if (item.kind === 'user') {
                const text = item.parts
                  .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
                  .map((p) => p.text)
                  .join('\n');
                const imageParts = item.parts.filter(
                  (p): p is { type: 'image'; attachment: ImageRef } => p.type === 'image',
                );
                const fileParts = item.parts.filter(
                  (p): p is { type: 'file'; attachment: FileRef } => p.type === 'file',
                );
                const answeredQuestions = item.questions ?? [];
                const hasText = Boolean(text.trim());
                const hasAttachments = imageParts.length > 0 || fileParts.length > 0;
                if (!hasText && !hasAttachments && answeredQuestions.length === 0) {
                  return null;
                }
                return (
                  <article className="wc-msg is-mine" data-msg-anchor={item.id}>
                    <div className="wc-msg-body is-mine">
                      <div className="wc-msg-meta is-mine">
                        <span className="wc-msg-sender">{userName}</span>
                        {item.timestampMs && <span className="wc-msg-time">{formatClock(item.timestampMs)}</span>}
                      </div>
                      {hasAttachments && (
                        <div className="wc-user-attachments">
                          {imageParts.map((part) => (
                            <UserImageAttachmentCard
                              key={part.attachment.attachmentId}
                              attachment={part.attachment}
                              sessionId={section.sessionId}
                              onLoadImageAttachment={onLoadImageAttachment}
                              onPreview={onPreviewFile}
                            />
                          ))}
                          {fileParts.map((part) => (
                            <UserFileAttachmentCard
                              key={part.attachment.attachmentId}
                              attachment={part.attachment}
                            />
                          ))}
                        </div>
                      )}
                      {hasText ? (
                        <div className="wc-msg-content wc-user-bubble">
                          <MarkdownMessage text={text} />
                        </div>
                      ) : answeredQuestions.length > 0 ? (
                        <div className="wc-msg-content wc-user-bubble wc-user-answers">
                          {answeredQuestions.map((q, idx) => (
                            <div key={`${item.id}-q-${idx}`} className="wc-user-answer-row">
                              <span className="wc-user-answer-q">{q.question}</span>
                              <span className="wc-user-answer-v">{q.values.join('、')}</span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </article>
                );
              }

              const lastAssistantId =
                section.key === 'active-seg'
                  ? [...section.items].reverse().find((it) => it.kind === 'assistant_turn')?.id
                  : undefined;
              const isAwaitingInteraction =
                interactions.length > 0 && (item.id === lastAssistantId || Boolean(item.streaming));
              const { activityParts, finalTextParts } = splitTurnParts(
                item.parts,
                isAwaitingInteraction,
              );
              const finalMarkdown = finalTextParts.map((p) => p.text).join('\n\n');
              const generatedMedia = extractGeneratedMedia(item.parts);
              const smartBundles = extractToolSmartUiBundles(item.parts, enterpriseId);
              const hasProse = Boolean(finalMarkdown.trim());
              const savedHuman = savedHumanIds.has(item.id);
              const savedAi = savedAiIds.has(item.id);

              return (
                <article className="wc-msg is-ai" data-msg-anchor={item.id}>
                  <span className={`wc-avatar is-lg role-${roleKey}`}>{roleName.slice(0, 1)}</span>
                  <div className="wc-msg-body">
                    <div className="wc-msg-meta">
                      <span className="wc-msg-sender">{roleName}</span>
                      {item.streaming ? (
                        <span className="wc-stream-pill">
                          <span className="md-streaming-dot" aria-hidden="true" />
                          运行中
                        </span>
                      ) : (
                        <span className="wc-msg-role-tag">DSH</span>
                      )}
                      {item.timestampMs && !item.streaming && (
                        <span className="wc-msg-time">{formatClock(item.timestampMs)}</span>
                      )}
                    </div>

                    {activityParts.length > 0 && (
                      <ActivityTimelineGroup
                        parts={activityParts}
                        streaming={Boolean(item.streaming && finalTextParts.length === 0)}
                      />
                    )}

                    {smartBundles.length > 0 && (
                      <div className="su-bundle-stack">
                        {smartBundles.map((bundle) => (
                          <ToolSmartUiBundleCard
                            key={bundle.id}
                            bundle={bundle}
                            onAction={onSmartAction}
                          />
                        ))}
                      </div>
                    )}

                    {finalTextParts.map((part, idx) => (
                      <div key={`final-${idx}`} className="wc-msg-content">
                        <MarkdownMessage
                          text={part.text}
                          streaming={Boolean(item.streaming)}
                          onSmartAction={onSmartAction}
                        />
                      </div>
                    ))}

                    {generatedMedia.length > 0 && (
                      <div className="dsh-deliverable-grid">
                        {generatedMedia.map((media) => (
                          <GeneratedMediaCard
                            key={media.url}
                            item={media}
                            onPreview={onPreviewFile}
                          />
                        ))}
                      </div>
                    )}

                    {item.files.length > 0 && (
                      <motion.div
                        className="dsh-deliverable-grid"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={SPRING_LIST}
                      >
                        {item.files.map((f) => (
                          <DeliverableCard
                            key={f.path}
                            file={f}
                            onPreview={onPreviewFile}
                            onDownload={onDownloadFile}
                            onLoadPreviewBlob={onLoadPreviewBlob}
                          />
                        ))}
                      </motion.div>
                    )}

                    {hasProse && !item.streaming && (
                      <div className="ws-msg-actions">
                        <button
                          type="button"
                          className="ws-msg-action-btn"
                          onClick={() => void copyText(item.id, finalMarkdown)}
                        >
                          {copiedId === item.id ? <Check size={12} /> : <Copy size={12} />}
                          {copiedId === item.id ? '已复制' : '复制'}
                        </button>
                        <button
                          type="button"
                          className="ws-msg-action-btn"
                          disabled={savedHuman}
                          onClick={() => void save(item.id, 'human', finalMarkdown)}
                        >
                          {savedHuman ? <BookmarkCheck size={12} /> : <BookmarkPlus size={12} />}
                          {savedHuman ? '已存我的私有' : '存我的私有'}
                        </button>
                        <button
                          type="button"
                          className="ws-msg-action-btn"
                          disabled={savedAi}
                          onClick={() => void save(item.id, 'ai_role', finalMarkdown)}
                        >
                          {savedAi ? <BookmarkCheck size={12} /> : <BookmarkPlus size={12} />}
                          {savedAi ? '已归档至 AI' : '归档至该 AI'}
                        </button>
                        {onDistillKnowledge && (
                          <button
                            type="button"
                            className="ws-msg-action-btn"
                            onClick={() => {
                              const firstLine = finalMarkdown
                                .split('\n')
                                .map((l) => l.replace(/^#+\s*/, '').trim())
                                .find(Boolean);
                              onDistillKnowledge({
                                title: (firstLine || `${roleName} 沉淀要点`).slice(0, 60),
                                content: finalMarkdown.slice(0, 3000),
                                roleKey,
                              });
                            }}
                          >
                            <BookMarked size={12} />
                            沉淀知识
                          </button>
                        )}
                        {onHandoffToHq && roleKey === 'role_a04' && (
                          <button
                            type="button"
                            className="ws-msg-action-btn"
                            disabled={handoffBusyId === item.id || handedOffIds.has(item.id)}
                            onClick={() => {
                              const firstLine = finalMarkdown
                                .split('\n')
                                .map((l) => l.replace(/^#+\s*/, '').trim())
                                .find(Boolean);
                              const title = (firstLine || '私聊交付稿件').slice(0, 60);
                              const assetUrls = generatedMedia.map((m) => m.url);
                              setHandoffBusyId(item.id);
                              void onHandoffToHq({
                                title,
                                headline: title,
                                body: finalMarkdown.slice(0, 6000),
                                assetUrls,
                                sourceMessageId: item.id,
                              })
                                .then(() => setHandedOffIds((p) => new Set(p).add(item.id)))
                                .finally(() => setHandoffBusyId((cur) => (cur === item.id ? null : cur)));
                            }}
                          >
                            {handedOffIds.has(item.id) ? (
                              <CheckCircle2 size={12} />
                            ) : handoffBusyId === item.id ? (
                              <Loader2 size={12} className="spin" />
                            ) : (
                              <Send size={12} />
                            )}
                            {handedOffIds.has(item.id)
                              ? '已提交当前线程审校'
                              : '提交到当前线程发起审校'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })();

            if (body === null) return null;

            let dateHeader: string | null = null;
            if (item.timestampMs) {
              const dk = dateGroupKey(item.timestampMs);
              if (dk !== lastDateKey) {
                lastDateKey = dk;
                dateHeader = formatDateGroupLabel(item.timestampMs);
              }
            }

            return (
              <div key={item.id} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {dateHeader && (
                  <div className="wc-date-divider">
                    <span>{dateHeader}</span>
                  </div>
                )}
                {body}
              </div>
            );
          })}

          {section.dividerAfter && (
            <div className="wc-topic-divider" role="separator" data-msg-anchor={`topic-after-${section.key}`}>
              <span>
                新话题{section.topicLabel ? `：${section.topicLabel}` : ''} · 以下不携带之前上下文
              </span>
            </div>
          )}
        </div>
      ))}

      {conversation.running && !conversation.live && interactions.length === 0 && (
        <div className="wc-msg is-ai">
          <span className={`wc-avatar is-lg role-${roleKey}`}>{roleName.slice(0, 1)}</span>
          <div className="wc-msg-body">
            <div className="dsh-activity-summary is-running" style={{ cursor: 'default' }}>
              <span className="md-streaming-dot" aria-hidden="true" />
              <span>正在思考与调用工具…</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
