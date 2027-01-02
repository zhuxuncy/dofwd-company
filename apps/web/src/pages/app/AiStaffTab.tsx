import {
  BarChart3,
  Briefcase,
  ChevronDown,
  ChevronRight,
  Compass,
  Crown,
  FolderArchive,
  Headphones,
  Microscope,
  PenTool,
  Plus,
  ShieldCheck,
  Trash2,
  TrendingUp,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  apiRequest,
  type AiRoleKey,
  type AiRoleSpec,
  type ControlSnapshot,
  type EnterpriseAiRolesResponse,
  type EnterpriseSummary,
  type ExperienceMemoryRecord,
  type KnowledgeDocRecord,
  type SkillDefinition,
} from '../../api/client';
import { CardGridSkeleton } from '../../components/AppLoading';
import { ConfirmModal } from '../../components/ConfirmModal';
import { AppCheckbox } from '../../components/form';
import { useToast } from '../../components/ToastProvider';
import { hasPermission } from '../../lib/permissions';
import { SkillPackagePanel } from './skills/SkillPackagePanel';
import { CapabilityPacksSection } from './skills/CapabilityPacksSection';

const ROLE_ICONS: Record<AiRoleKey, typeof Compass> = {
  role_a01: Crown,
  role_a02: Microscope,
  role_a03: BarChart3,
  role_a04: PenTool,
  role_a05: TrendingUp,
  role_a06: Briefcase,
  role_a07: Compass,
  role_a08: Headphones,
  role_a09: ShieldCheck,
  role_t01: Wrench,
};

const CONTENT_SKILL_GROUPS: ReadonlyArray<{
  id: string;
  label: string;
  skillKeys: readonly string[];
}> = [
  {
    id: 'writing',
    label: '文案写作',
    skillKeys: [
      'content.xiaohongshu_note',
      'content.zhihu_answer',
      'content.wechat_article',
      'content.short_post',
      'content.short_video_script',
      'content.landing_page_copy',
    ],
  },
  {
    id: 'polish_compliance',
    label: '去 AI 味与合规',
    skillKeys: ['content.humanize_polish', 'content.compliance_self_check'],
  },
  {
    id: 'visual',
    label: '视觉与配图',
    skillKeys: [
      'content.social_card_design',
      'visual.cover_composition',
      'visual.multi_ratio_adapt',
      'visual.brand_consistency',
    ],
  },
  {
    id: 'video',
    label: '视频制片',
    skillKeys: ['content.video_production'],
  },
];

type EditorMode = 'form' | 'markdown';

interface SkillFormState {
  editingId: string | null;
  mode: EditorMode;
  name: string;
  triggerHint: string;
  instructions: string;
  outputFormat: string;
  guardText: string;
  skillMd: string;
}

function buildStarterSkillMd(roleKey: AiRoleKey, form?: Partial<SkillFormState>): string {
  const name = form?.name?.trim() || '新自定义技能';
  const desc = form?.triggerHint?.trim() || '描述在什么场景下使用该技能';
  const out = form?.outputFormat?.trim() || '';
  const guards = (form?.guardText ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const body = form?.instructions?.trim() || '1. 明确核心目标\n2. 按步骤产出可执行内容\n3. 对照检查项自检';

  const lines = [
    '---',
    `name: ${JSON.stringify(name)}`,
    `role: ${roleKey}`,
    `description: ${JSON.stringify(desc)}`,
    'default_enabled: true',
    'version: 1',
    ...(out ? [`output_format: ${JSON.stringify(out)}`] : []),
    ...(guards.length > 0 ? ['guards:', ...guards.map((g) => `  - ${JSON.stringify(g)}`)] : ['guards: []']),
    '---',
    '',
    body,
    '',
  ];
  return lines.join('\n');
}

const EMPTY_FORM: SkillFormState = {
  editingId: null,
  mode: 'form',
  name: '',
  triggerHint: '',
  instructions: '',
  outputFormat: '',
  guardText: '',
  skillMd: '',
};

export function AiStaffTab({
  enterprise,
  snapshot,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
}) {
  const { notify } = useToast();
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const [data, setData] = useState<EnterpriseAiRolesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeRoleKey, setActiveRoleKey] = useState<AiRoleKey | null>(null);
  const [busySkillKey, setBusySkillKey] = useState<string | null>(null);
  const [capRefreshVersion, setCapRefreshVersion] = useState(0);
  const [expandedPkgKeys, setExpandedPkgKeys] = useState<Record<string, boolean>>({});
  const [skillForm, setSkillForm] = useState<SkillFormState | null>(null);
  const [savingForm, setSavingForm] = useState(false);
  const [importingZip, setImportingZip] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SkillDefinition | null>(null);
  const [roleKnowledge, setRoleKnowledge] = useState<KnowledgeDocRecord[]>([]);
  const [roleMemories, setRoleMemories] = useState<ExperienceMemoryRecord[]>([]);

  const canManage = hasPermission(enterprise, 'members:manage');
  const globalStopped = snapshot.stops.some((s) => s.active && s.projectScope === '*');

  async function loadRoles() {
    setLoading(true);
    try {
      const res = await apiRequest<EnterpriseAiRolesResponse>(
        `/api/enterprises/${enterprise.id}/ai-roles`,
      );
      setData(res);
      setCapRefreshVersion((v) => v + 1);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载 AI 员工与技能失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadRoles();
  }, [enterprise.id]);

  useEffect(() => {
    if (!activeRoleKey) {
      setRoleKnowledge([]);
      setRoleMemories([]);
      return;
    }
    let cancelled = false;
    void Promise.all([
      apiRequest<{ docs: KnowledgeDocRecord[] }>(
        `/api/enterprises/${enterprise.id}/knowledge?roleKey=${encodeURIComponent(activeRoleKey)}&status=active`,
      ),
      apiRequest<{ memories: ExperienceMemoryRecord[] }>(
        `/api/enterprises/${enterprise.id}/memories?roleKey=${encodeURIComponent(activeRoleKey)}&status=active`,
      ),
    ])
      .then(([kRes, mRes]) => {
        if (cancelled) return;
        setRoleKnowledge(kRes.docs);
        setRoleMemories(mRes.memories);
      })
      .catch(() => {
        if (!cancelled) {
          setRoleKnowledge([]);
          setRoleMemories([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enterprise.id, activeRoleKey]);

  function toggleExpandedPkg(key: string) {
    setExpandedPkgKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  async function handleToggleOfficial(skill: SkillDefinition) {
    if (!canManage) return;
    setBusySkillKey(skill.skillKey);
    try {
      await apiRequest(
        `/api/enterprises/${enterprise.id}/skills/official/${encodeURIComponent(skill.skillKey)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ enabled: !skill.enabled }),
        },
      );
      setData((prev) =>
        prev
          ? {
              ...prev,
              skills: prev.skills.map((s) =>
                s.skillKey === skill.skillKey ? { ...s, enabled: !skill.enabled } : s,
              ),
            }
          : prev,
      );
      notify(`${skill.name}${!skill.enabled ? '已启用' : '已停用'}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新技能状态失败', 'error');
    } finally {
      setBusySkillKey(null);
    }
  }

  async function handleToggleCustom(skill: SkillDefinition) {
    if (!canManage) return;
    setBusySkillKey(skill.id);
    try {
      const res = await apiRequest<{ skill: SkillDefinition }>(
        `/api/enterprises/${enterprise.id}/skills/custom/${skill.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ enabled: !skill.enabled }),
        },
      );
      setData((prev) =>
        prev
          ? {
              ...prev,
              skills: prev.skills.map((s) => (s.id === skill.id ? res.skill : s)),
            }
          : prev,
      );
      notify(`${skill.name}${res.skill.enabled ? '已启用' : '已停用'}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新自定义技能失败', 'error');
    } finally {
      setBusySkillKey(null);
    }
  }

  async function handleSaveCustomSkill(e: React.FormEvent) {
    e.preventDefault();
    if (!skillForm || !activeRoleKey) return;
    setSavingForm(true);

    const bodyPayload =
      skillForm.mode === 'markdown'
        ? {
            ...(skillForm.editingId ? {} : { roleKey: activeRoleKey, enabled: true }),
            skillMd: skillForm.skillMd,
          }
        : {
            ...(skillForm.editingId ? {} : { roleKey: activeRoleKey, enabled: true }),
            name: skillForm.name.trim(),
            triggerHint: skillForm.triggerHint.trim(),
            instructions: skillForm.instructions.trim(),
            outputFormat: skillForm.outputFormat.trim(),
            guardChecklist: skillForm.guardText
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean),
          };

    try {
      if (skillForm.editingId) {
        await apiRequest(`/api/enterprises/${enterprise.id}/skills/custom/${skillForm.editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(bodyPayload),
        });
        notify('自定义技能已更新（版本号已递增）', 'success');
      } else {
        await apiRequest(`/api/enterprises/${enterprise.id}/skills/custom`, {
          method: 'POST',
          body: JSON.stringify(bodyPayload),
        });
        notify('自定义技能已创建并默认启用', 'success');
      }
      setSkillForm(null);
      await loadRoles();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存自定义技能失败', 'error');
    } finally {
      setSavingForm(false);
    }
  }

  async function handleImportZip(fileObj: File) {
    if (!activeRoleKey) return;
    setImportingZip(true);
    try {
      const res = await fetch(
        `/api/enterprises/${enterprise.id}/skills/custom/import-zip?roleKey=${encodeURIComponent(activeRoleKey)}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'content-type': 'application/zip',
          },
          body: await fileObj.arrayBuffer(),
        },
      );
      const payload = (await res.json().catch(() => null)) as
        | {
            skill?: SkillDefinition;
            importedFilesCount?: number;
            scriptsUntrustedCount?: number;
            error?: { message?: string };
          }
        | null;
      if (!res.ok || !payload?.skill) {
        throw new Error(payload?.error?.message || `导入失败（HTTP ${res.status}）`);
      }
      const scriptNotice =
        payload.scriptsUntrustedCount && payload.scriptsUntrustedCount > 0
          ? `（含 ${payload.scriptsUntrustedCount} 个脚本，已锁定为仅托管不执行）`
          : '';
      notify(
        `已导入「${payload.skill.name}」，附件 ${payload.importedFilesCount ?? 0} 个${scriptNotice}`,
        'success',
      );
      setExpandedPkgKeys((prev) => ({ ...prev, [payload.skill!.skillKey]: true }));
      await loadRoles();
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入 .zip 技能包失败', 'error');
    } finally {
      setImportingZip(false);
      if (zipInputRef.current) zipInputRef.current.value = '';
    }
  }

  const activeRole: AiRoleSpec | null =
    activeRoleKey && data ? (data.roles.find((r) => r.roleKey === activeRoleKey) ?? null) : null;
  const activeOfficialSkills =
    activeRole && data
      ? data.skills.filter((s) => s.roleKey === activeRole.roleKey && s.source === 'platform')
      : [];
  const activeCustomSkills =
    activeRole && data
      ? data.skills.filter((s) => s.roleKey === activeRole.roleKey && s.source === 'custom')
      : [];

  return (
    <div className="stack-lg">
      <div className="ui-card stack" style={{ gap: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>
              标配 AI 员工团队（{data?.roles.length ?? 4}）
            </h2>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 'var(--text-caption)' }}>
              随公司模板自动配备，开箱即用。点击任意卡片可查看完整角色说明书、选配官方 Skill 或导入标准 Agent Skills 技能包。
            </p>
          </div>
          {data?.runtime && (
            <span className="ui-badge badge-muted mono">
              {data.runtime.engine} {data.runtime.version}
            </span>
          )}
        </div>

        {loading && !data ? (
          <CardGridSkeleton count={4} columns={2} label="正在加载 AI 员工与技能配置…" />
        ) : (
          <div className="models-form-grid" style={{ gap: 12 }}>
            {(data?.roles ?? []).map((role) => {
              const Icon = ROLE_ICONS[role.roleKey] ?? Compass;
              const cov = role.dutyKey
                ? snapshot.dutyCoverage.find((c) => c.dutyKey === role.dutyKey)
                : null;
              const paused = globalStopped || cov?.status === 'stopped';
              const roleSkills = (data?.skills ?? []).filter((s) => s.roleKey === role.roleKey);
              const enabledCount = roleSkills.filter((s) => s.enabled).length;
              return (
                <button
                  key={role.roleKey}
                  type="button"
                  className="ui-card-subtle stack"
                  style={{
                    gap: 8,
                    textAlign: 'left',
                    cursor: 'pointer',
                    border: '1px solid var(--border-subtle)',
                  }}
                  onClick={() => {
                    setSkillForm(null);
                    setActiveRoleKey(role.roleKey);
                  }}
                >
                  <div className="row" style={{ justifyContent: 'space-between', gap: 8, width: '100%' }}>
                    <div className="row" style={{ gap: 10 }}>
                      <span
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 10,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-subtle)',
                          color: 'var(--brand-primary)',
                          flex: 'none',
                        }}
                      >
                        <Icon size={17} />
                      </span>
                      <div>
                        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 'var(--text-reading)' }}>{role.name}</strong>
                          {role.advisoryOnly && (
                            <span className="ui-badge" style={{ fontSize: 10 }}>
                              仅出意见 · 正式结论需真人 L3 确认
                            </span>
                          )}
                        </div>
                        <div className="muted" style={{ fontSize: 11 }}>{role.stage}</div>
                      </div>
                    </div>
                    <span className={`ui-badge ${paused ? 'badge-danger' : 'badge-active'}`}>
                      {paused ? '已停派' : '运行正常'}
                    </span>
                  </div>
                  <p className="secondary" style={{ margin: 0, fontSize: 'var(--text-caption)', lineHeight: 1.55 }}>
                    {role.summary}
                  </p>
                  <div className="row" style={{ justifyContent: 'space-between', width: '100%', paddingTop: 2 }}>
                    <span className="ui-badge badge-brand">
                      已启用 {enabledCount} / {roleSkills.length} 项 Skill
                    </span>
                    <span className="row-nowrap muted" style={{ fontSize: 12, gap: 2 }}>
                      查看定位与技能 <ChevronRight size={13} />
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {activeRole && (
        <div
          className="modal-backdrop"
          style={{ justifyContent: 'flex-end', alignItems: 'stretch', padding: 0 }}
          onClick={() => {
            setActiveRoleKey(null);
            setSkillForm(null);
          }}
          role="dialog"
          aria-modal="true"
          aria-label={`${activeRole.name} 角色定位与技能`}
        >
          <div
            className="drawer-panel stack-lg"
            style={{
              width: 'min(48rem, 100vw)',
              maxHeight: '100dvh',
              height: '100dvh',
              borderRadius: 0,
              overflowY: 'auto',
              padding: '20px 24px',
              background: 'var(--bg-surface)',
              borderLeft: '1px solid var(--border-subtle)',
              boxShadow: 'var(--shadow-lg)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <div className="muted" style={{ fontSize: 12 }}>{activeRole.stage}</div>
                <h2 style={{ margin: '2px 0 0', fontSize: 'var(--text-title)' }}>{activeRole.name}</h2>
              </div>
              <button
                type="button"
                className="ui-btn ui-btn-ghost ui-btn-icon"
                aria-label="关闭角色详情"
                onClick={() => {
                  setActiveRoleKey(null);
                  setSkillForm(null);
                }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Package Spec Notice */}
            <div
              className="ui-card-subtle row"
              style={{ gap: 8, padding: '8px 12px', fontSize: 12, flexWrap: 'wrap' }}
            >
              <FolderArchive size={14} style={{ color: 'var(--brand-primary)', flex: 'none' }} />
              <span className="secondary">
                遵循标准 Agent Skills 技能包规范：<span className="mono">SKILL.md</span>（必需） +{' '}
                <span className="mono">references/</span> + <span className="mono">templates/</span> +{' '}
                <span className="mono">scripts/</span>（企业上传脚本仅托管展示，禁止自动执行）。
              </span>
            </div>

            {/* Section 1: Role Spec */}
            <div className="ui-card-subtle stack" style={{ gap: 10 }}>
              <strong style={{ fontSize: 'var(--text-section)' }}>角色说明书</strong>
              <p className="secondary" style={{ margin: 0, fontSize: 'var(--text-caption)', lineHeight: 1.6 }}>
                {activeRole.summary}
              </p>
              <div className="grid-2" style={{ gap: 10, fontSize: 'var(--text-caption)' }}>
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>标准输入</div>
                  <ul style={{ margin: 0, paddingLeft: 16 }} className="secondary">
                    {activeRole.inputs.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>标准交付物</div>
                  <ul style={{ margin: 0, paddingLeft: 16 }} className="secondary">
                    {activeRole.deliverables.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4, color: 'var(--status-danger)' }}>严禁越界红线</div>
                  <ul style={{ margin: 0, paddingLeft: 16 }} className="secondary">
                    {activeRole.forbiddenRules.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>验收标准</div>
                  <ul style={{ margin: 0, paddingLeft: 16 }} className="secondary">
                    {activeRole.acceptanceCriteria.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
              </div>
            </div>

            {/* REQ-072: Capability packs management for A04 */}
            {activeRole.roleKey === 'role_a04' && (
              <CapabilityPacksSection
                enterpriseId={enterprise.id}
                canManage={canManage}
                refreshVersion={capRefreshVersion}
              />
            )}

            {/* Section 2: Official Skills */}
            <div className="stack" style={{ gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong style={{ fontSize: 'var(--text-section)' }}>
                  官方标准 Skill（{activeOfficialSkills.filter((s) => s.enabled).length} / {activeOfficialSkills.length}）
                </strong>
                {!canManage && <span className="muted" style={{ fontSize: 12 }}>仅成员管理员可调整</span>}
              </div>

              {(() => {
                const renderSkillCard = (skill: SkillDefinition) => {
                  const isExpanded = Boolean(expandedPkgKeys[skill.skillKey]);
                  return (
                    <div key={skill.skillKey} className="ui-card stack" style={{ gap: 6, padding: 12 }}>
                      <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                        <label
                          className="row-nowrap"
                          style={{ gap: 8, cursor: canManage ? 'pointer' : 'default', fontWeight: 600 }}
                        >
                          <AppCheckbox
                            size="sm"
                            checked={skill.enabled}
                            disabled={!canManage || busySkillKey === skill.skillKey}
                            onChange={() => void handleToggleOfficial(skill)}
                          />
                          <span>{skill.name}</span>
                          <span className="ui-badge badge-muted">v{skill.version}</span>
                        </label>
                        <div className="row-nowrap" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            onClick={() => toggleExpandedPkg(skill.skillKey)}
                          >
                            {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            技能包（{skill.files.length} 附件）
                          </button>
                          <span className={`ui-badge ${skill.enabled ? 'badge-active' : 'badge-muted'}`}>
                            {skill.enabled ? '已启用' : '未启用'}
                          </span>
                        </div>
                      </div>
                      <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>{skill.triggerHint}</div>
                      {skill.outputFormat && (
                        <div className="secondary" style={{ fontSize: 12, lineHeight: 1.45 }}>
                          <strong style={{ fontWeight: 500 }}>交付格式：</strong>{skill.outputFormat}
                        </div>
                      )}
                      {skill.guardChecklist.length > 0 && (
                        <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                          {skill.guardChecklist.map((g) => (
                            <span key={g} className="ui-badge badge-muted">防线：{g}</span>
                          ))}
                        </div>
                      )}
                      {isExpanded && (
                        <SkillPackagePanel
                          enterpriseId={enterprise.id}
                          skill={skill}
                          canManage={canManage}
                          onChanged={loadRoles}
                        />
                      )}
                    </div>
                  );
                };

                if (activeRole.roleKey !== 'role_a04') {
                  return activeOfficialSkills.map(renderSkillCard);
                }

                const groupedKeys = new Set(CONTENT_SKILL_GROUPS.flatMap((g) => g.skillKeys));
                const skillByKey = new Map(activeOfficialSkills.map((s) => [s.skillKey, s]));
                const otherSkills = activeOfficialSkills.filter((s) => !groupedKeys.has(s.skillKey));

                return (
                  <div className="stack" style={{ gap: 14 }}>
                    {CONTENT_SKILL_GROUPS.map((group) => {
                      const items = group.skillKeys
                        .map((k) => skillByKey.get(k))
                        .filter((s): s is SkillDefinition => Boolean(s));
                      if (items.length === 0) return null;
                      return (
                        <div key={group.id} className="stack" style={{ gap: 8 }} data-skill-group={group.id}>
                          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                            <strong style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)' }}>
                              {group.label}（{items.filter((s) => s.enabled).length} / {items.length}）
                            </strong>
                          </div>
                          {items.map(renderSkillCard)}
                        </div>
                      );
                    })}
                    {otherSkills.length > 0 && (
                      <div className="stack" style={{ gap: 8 }}>
                        <strong style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)' }}>
                          其他技能（{otherSkills.length}）
                        </strong>
                        {otherSkills.map(renderSkillCard)}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Section 3: Custom Skills */}
            <div className="stack" style={{ gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <strong style={{ fontSize: 'var(--text-section)' }}>
                  本公司自定义 Skill（{activeCustomSkills.length}）
                </strong>
                {canManage && !skillForm && (
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <input
                      ref={zipInputRef}
                      type="file"
                      accept=".zip,application/zip"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleImportZip(f);
                      }}
                    />
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-secondary"
                      disabled={importingZip}
                      onClick={() => zipInputRef.current?.click()}
                    >
                      <Upload size={13} /> {importingZip ? '导入中…' : '导入 .zip 技能包'}
                    </button>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-primary"
                      onClick={() =>
                        setSkillForm({
                          ...EMPTY_FORM,
                          skillMd: buildStarterSkillMd(activeRole.roleKey),
                        })
                      }
                    >
                      <Plus size={13} /> 新增自定义 Skill
                    </button>
                  </div>
                )}
              </div>

              {skillForm && (
                <form className="ui-card-subtle stack" style={{ gap: 10 }} onSubmit={handleSaveCustomSkill}>
                  <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <strong style={{ fontSize: 'var(--text-support)' }}>
                      {skillForm.editingId ? '编辑自定义 Skill' : '新增自定义 Skill'}
                    </strong>
                    <div className="row" style={{ gap: 4 }}>
                      <button
                        type="button"
                        className={`ui-btn ui-btn-sm ${skillForm.mode === 'form' ? 'ui-btn-primary' : 'ui-btn-ghost'}`}
                        onClick={() => setSkillForm({ ...skillForm, mode: 'form' })}
                      >
                        可视化表单
                      </button>
                      <button
                        type="button"
                        className={`ui-btn ui-btn-sm ${skillForm.mode === 'markdown' ? 'ui-btn-primary' : 'ui-btn-ghost'}`}
                        onClick={() =>
                          setSkillForm({
                            ...skillForm,
                            mode: 'markdown',
                            skillMd:
                              skillForm.skillMd.trim() && skillForm.editingId
                                ? skillForm.skillMd
                                : buildStarterSkillMd(activeRole.roleKey, skillForm),
                          })
                        }
                      >
                        SKILL.md 源码
                      </button>
                    </div>
                  </div>

                  {skillForm.mode === 'markdown' ? (
                    <label className="ui-label">
                      标准 SKILL.md（YAML Frontmatter + Markdown 正文）
                      <textarea
                        className="ui-textarea mono"
                        rows={12}
                        required
                        style={{ fontSize: 12, lineHeight: 1.5 }}
                        value={skillForm.skillMd}
                        onChange={(e) => setSkillForm({ ...skillForm, skillMd: e.target.value })}
                      />
                    </label>
                  ) : (
                    <>
                      <label className="ui-label">
                        技能名称
                        <input
                          className="ui-input"
                          required
                          placeholder="例如：AIRumo 口语表达规范"
                          value={skillForm.name}
                          onChange={(e) => setSkillForm({ ...skillForm, name: e.target.value })}
                        />
                      </label>
                      <label className="ui-label">
                        适用场景提示
                        <input
                          className="ui-input"
                          placeholder="例如：面向小团队负责人写种草稿时"
                          value={skillForm.triggerHint}
                          onChange={(e) => setSkillForm({ ...skillForm, triggerHint: e.target.value })}
                        />
                      </label>
                      <label className="ui-label">
                        执行方法与步骤
                        <textarea
                          className="ui-textarea"
                          rows={3}
                          required
                          placeholder="写明 AI 应按哪些步骤处理、重点关注什么…"
                          value={skillForm.instructions}
                          onChange={(e) => setSkillForm({ ...skillForm, instructions: e.target.value })}
                        />
                      </label>
                      <label className="ui-label">
                        输出格式要求（可选）
                        <input
                          className="ui-input"
                          placeholder="例如：开头一句痛点 + 3 点场景 + 明确 CTA"
                          value={skillForm.outputFormat}
                          onChange={(e) => setSkillForm({ ...skillForm, outputFormat: e.target.value })}
                        />
                      </label>
                      <label className="ui-label">
                        反向检查清单（每行一条，可选）
                        <textarea
                          className="ui-textarea"
                          rows={2}
                          placeholder={'不得出现未经证实的数据\n避免晦涩技术术语'}
                          value={skillForm.guardText}
                          onChange={(e) => setSkillForm({ ...skillForm, guardText: e.target.value })}
                        />
                      </label>
                    </>
                  )}
                  <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-ghost"
                      onClick={() => setSkillForm(null)}
                    >
                      取消
                    </button>
                    <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={savingForm}>
                      {savingForm ? '保存中…' : '保存技能'}
                    </button>
                  </div>
                </form>
              )}

              {activeCustomSkills.length === 0 && !skillForm ? (
                <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>
                  暂无本公司自定义技能，可直接沿用官方标准 Skill，或点击上方按钮新建 / 导入标准 .zip 技能包。
                </p>
              ) : (
                activeCustomSkills.map((skill) => {
                  const isExpanded = Boolean(expandedPkgKeys[skill.skillKey]);
                  return (
                    <div key={skill.id} className="ui-card stack" style={{ gap: 6, padding: 12 }}>
                      <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                        <label
                          className="row-nowrap"
                          style={{ gap: 8, cursor: canManage ? 'pointer' : 'default', fontWeight: 600 }}
                        >
                          <AppCheckbox
                            size="sm"
                            checked={skill.enabled}
                            disabled={!canManage || busySkillKey === skill.id}
                            onChange={() => void handleToggleCustom(skill)}
                          />
                          <span>{skill.name}</span>
                          <span className="ui-badge badge-brand">自定义 v{skill.version}</span>
                        </label>
                        <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            onClick={() => toggleExpandedPkg(skill.skillKey)}
                          >
                            {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            技能包（{skill.files.length} 附件）
                          </button>
                          {canManage && (
                            <>
                              <button
                                type="button"
                                className="ui-btn ui-btn-sm ui-btn-ghost"
                                onClick={() =>
                                  setSkillForm({
                                    editingId: skill.id,
                                    mode: 'form',
                                    name: skill.name,
                                    triggerHint: skill.triggerHint,
                                    instructions: skill.instructions,
                                    outputFormat: skill.outputFormat,
                                    guardText: skill.guardChecklist.join('\n'),
                                    skillMd: skill.skillMd,
                                  })
                                }
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                className="ui-btn ui-btn-sm ui-btn-danger"
                                aria-label={`删除 ${skill.name}`}
                                onClick={() => setDeleteTarget(skill)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      {skill.triggerHint && <div className="muted" style={{ fontSize: 12 }}>{skill.triggerHint}</div>}
                      <div className="secondary" style={{ fontSize: 12, lineHeight: 1.5 }}>{skill.instructions}</div>
                      {skill.guardChecklist.length > 0 && (
                        <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                          {skill.guardChecklist.map((g) => (
                            <span key={g} className="ui-badge badge-muted">防线：{g}</span>
                          ))}
                        </div>
                      )}
                      {isExpanded && (
                        <SkillPackagePanel
                          enterpriseId={enterprise.id}
                          skill={skill}
                          canManage={canManage}
                          onChanged={loadRoles}
                        />
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Section 4: Mounted L3 Knowledge & Active L4 Memories (read-only) */}
            <div className="ui-card-subtle stack" style={{ gap: 10 }}>
              <strong style={{ fontSize: 'var(--text-section)' }}>
                已挂载知识（L3）与生效经验（L4）
              </strong>
              <div className="stack" style={{ gap: 6, fontSize: 12 }}>
                <div style={{ fontWeight: 600 }}>行业与方法论知识（{roleKnowledge.length}）</div>
                {roleKnowledge.length === 0 ? (
                  <div className="muted">暂未挂载知识文档</div>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 16 }} className="secondary">
                    {roleKnowledge.map((doc) => (
                      <li key={doc.id}>
                        {doc.title}（{doc.source === 'platform' ? '平台只读' : '本公司知识'}）
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="stack" style={{ gap: 6, fontSize: 12 }}>
                <div style={{ fontWeight: 600 }}>已核准生效经验（{roleMemories.length}）</div>
                {roleMemories.length === 0 ? (
                  <div className="muted">暂无已核准的长期经验（待审核或已隔离经验不会注入）</div>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 16 }} className="secondary">
                    {roleMemories.map((mem) => (
                      <li key={mem.id}>{mem.title}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="删除自定义技能"
        description={`确定永久删除「${deleteTarget?.name ?? ''}」及其全部技能包附件吗？历史已生成的溯源快照仍会保留记录。`}
        defaultReason="不再适用，清理移除"
        confirmText="确认删除"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await apiRequest(`/api/enterprises/${enterprise.id}/skills/custom/${deleteTarget.id}`, {
            method: 'DELETE',
          });
          notify('自定义技能已删除', 'success');
          await loadRoles();
        }}
      />
    </div>
  );
}
