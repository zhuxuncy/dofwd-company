import {
  COMPANY_EVENT_CATEGORIES,
  COMPANY_EVENT_CATEGORY_LABELS,
  DEFAULT_PET_EVENT_PREFERENCES,
  PET_ANIMATION_BUCKETS,
  type CompanyEventCategory,
  type PetAnimationBucket,
  type PetInstanceRecord,
  type PetPackRecord,
  type PetPreferences,
} from '@dofwd-company/contracts';
import { ChevronDown, Plus, Trash2, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PetHostAdapter, PetSpeechOption } from '../types.js';

interface SelectOpt {
  value: string;
  label: string;
}

function PanelSelect({
  value,
  options,
  onChange,
}: {
  value: string;
  options: SelectOpt[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const active = options.find((o) => o.value === value);
  return (
    <div className="pet-custom-select" ref={rootRef}>
      <button
        type="button"
        className="pet-custom-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{active?.label ?? '请选择'}</span>
        <ChevronDown size={14} className={open ? 'is-open' : undefined} />
      </button>
      {open && (
        <div className="pet-custom-select-menu" role="listbox">
          {options.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={opt.value === value}
              className={`pet-custom-select-option ${opt.value === value ? 'is-selected' : ''}`}
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const BUCKET_LABELS: Record<PetAnimationBucket, string> = {
  idle: '待机 (idle)',
  walk: '巡逻 (walk)',
  play: '玩耍 (play)',
  work: '工作 (work)',
  thinking: '思考 (thinking)',
  waiting: '待批 (waiting)',
  alert: '警报 (alert)',
  chat: '对话 (chat)',
  celebrate: '庆祝 (celebrate)',
  sleep: '睡觉 (sleep)',
  drag: '拖拽 (drag)',
  eat: '动作 (eat)',
};

/**
 * Embeddable settings panel for User Account Settings -> 「伴随宠物」 Tab (REQ-055).
 * Focused into 4 clean sections with zero native <select> elements.
 */
export function PetSettingsPanel({
  adapter,
  petVisible,
  onTogglePetVisible,
  onChanged,
}: {
  adapter: PetHostAdapter;
  petVisible: boolean;
  onTogglePetVisible: (visible: boolean) => void;
  onChanged?: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [pet, setPet] = useState<PetInstanceRecord | null>(null);
  const [packs, setPacks] = useState<PetPackRecord[]>([]);
  const [preferences, setPreferences] = useState<PetPreferences | null>(null);
  const [speechOptions, setSpeechOptions] = useState<PetSpeechOption[]>([]);
  const [section, setSection] = useState<'appearance' | 'events' | 'physics' | 'voice'>('appearance');
  const [newPackName, setNewPackName] = useState('');
  const [uploadPackId, setUploadPackId] = useState('');
  const [uploadBucket, setUploadBucket] = useState<PetAnimationBucket>('idle');
  const [uploadWeight, setUploadWeight] = useState(1);
  const [statusMsg, setStatusMsg] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setLoading(true);
    adapter
      .bootstrap()
      .then((data) => {
        setPet(data.pets[0] ?? null);
        setPacks(data.packs);
        setPreferences(data.preferences);
        setUploadPackId(data.packs.find((p) => !p.isBuiltin)?.id ?? data.packs[0]?.id ?? '');
        if (adapter.listSpeechOptions) {
          void adapter.listSpeechOptions().then(setSpeechOptions).catch(() => undefined);
        }
      })
      .catch(() => setStatusMsg('读取宠物配置失败，请确认后端服务已启动'))
      .finally(() => setLoading(false));
  }, [adapter]);

  if (loading || !preferences || !pet) {
    return <div className="pet-empty-hint">{statusMsg || '正在加载伴随宠物配置…'}</div>;
  }

  const eventPrefs = preferences.events ?? DEFAULT_PET_EVENT_PREFERENCES;

  const savePrefs = (next: PetPreferences) => {
    setPreferences(next);
    void adapter
      .savePreferences(next)
      .then(() => {
        setStatusMsg('已保存');
        onChanged?.();
      })
      .catch(() => setStatusMsg('保存失败'));
  };

  const patchPet = (patch: Partial<PetInstanceRecord>) => {
    const updatedLocal = { ...pet, ...patch };
    setPet(updatedLocal);
    void adapter
      .updatePet(pet.id, {
        name: updatedLocal.name,
        packId: updatedLocal.packId,
        scale: updatedLocal.scale,
        sleepPose: updatedLocal.sleepPose,
      })
      .then((saved) => {
        setPet(saved);
        setStatusMsg('已保存');
        onChanged?.();
      })
      .catch(() => setStatusMsg('保存失败'));
  };

  const handleCreatePack = async () => {
    const name = newPackName.trim();
    if (!name) return;
    const slug =
      name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') ||
      `pack-${Date.now().toString(36)}`;
    try {
      const created = await adapter.createPack({
        slug,
        name,
        description: '自定义透明视频 / 动图物种包',
        rendererKind: 'video_pack',
        manifest: {
          version: 1,
          defaultScale: 1,
          defaultPersona: '',
          accentColor: '#eab308',
          sleepPoses: ['cube_tuck'],
          animations: {
            idle: [], walk: [], play: [], work: [], thinking: [], waiting: [],
            alert: [], chat: [], celebrate: [], sleep: [], drag: [], eat: [],
          },
        },
      });
      setPacks((prev) => [...prev, created]);
      setUploadPackId(created.id);
      setNewPackName('');
      setStatusMsg(`已创建物种包「${created.name}」`);
      onChanged?.();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '创建失败');
    }
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || !uploadPackId) return;
    setStatusMsg('正在上传素材…');
    try {
      let latest: PetPackRecord | null = null;
      for (const file of Array.from(files)) {
        const res = await adapter.uploadPackAsset(uploadPackId, file, {
          bucket: uploadBucket,
          label: file.name.replace(/\.[^.]+$/, ''),
          weight: uploadWeight,
        });
        latest = res.pack;
      }
      if (latest) {
        setPacks((prev) => prev.map((p) => (p.id === latest!.id ? latest! : p)));
      }
      setStatusMsg(`已导入 ${files.length} 段素材到「${uploadBucket}」`);
      onChanged?.();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '上传失败');
    }
  };

  return (
    <div className="pet-embedded-settings">
      <div className="pet-panel-tabs">
        <button type="button" className={`pet-tab ${section === 'appearance' ? 'is-active' : ''}`} onClick={() => setSection('appearance')}>外观与物种包</button>
        <button type="button" className={`pet-tab ${section === 'events' ? 'is-active' : ''}`} onClick={() => setSection('events')}>事件反馈</button>
        <button type="button" className={`pet-tab ${section === 'physics' ? 'is-active' : ''}`} onClick={() => setSection('physics')}>物理手感</button>
        <button type="button" className={`pet-tab ${section === 'voice' ? 'is-active' : ''}`} onClick={() => setSection('voice')}>语音与音效</button>
        {statusMsg && <span className="pet-panel-status">{statusMsg}</span>}
      </div>

      {section === 'appearance' && (
        <div className="pet-settings-section">
          <label className="pet-toggle-row">
            <span>在工作台显示伴随宠物（公司总控助手）</span>
            <input
              type="checkbox"
              checked={petVisible}
              onChange={(e) => onTogglePetVisible(e.target.checked)}
            />
          </label>

          <div className="pet-setting-card">
            <div className="pet-setting-row">
              <label>昵称</label>
              <input
                type="text"
                value={pet.name}
                onChange={(e) => setPet({ ...pet, name: e.target.value })}
                onBlur={() => patchPet({ name: pet.name.trim() || '瓦宝' })}
              />
            </div>
            <div className="pet-setting-row">
              <label>形象物种包</label>
              <PanelSelect
                value={pet.packId}
                options={packs.map((p) => ({ value: p.id, label: p.name }))}
                onChange={(packId) => patchPet({ packId })}
              />
            </div>
            <div className="pet-setting-row">
              <label>大小 ({pet.scale.toFixed(1)}×)</label>
              <input
                type="range" min={0.6} max={2.0} step={0.1}
                value={pet.scale}
                onChange={(e) => patchPet({ scale: Number(e.target.value) })}
              />
            </div>
            <div className="pet-setting-row">
              <label>默认睡姿</label>
              <PanelSelect
                value={pet.sleepPose}
                options={[
                  { value: 'cube_tuck', label: '缩壳睡' },
                  { value: 'crouch', label: '蹲着睡' },
                  { value: 'prone', label: '趴着睡' },
                ]}
                onChange={(sleepPose) => patchPet({ sleepPose })}
              />
            </div>
          </div>

          <div className="pet-setting-card">
            <strong>自定义物种包（Pet Pack · 透明 WebM / MP4 / GIF / PNG）</strong>
            <div className="pet-inline-form">
              <input
                type="text"
                value={newPackName}
                placeholder="新物种包名称"
                onChange={(e) => setNewPackName(e.target.value)}
              />
              <button type="button" className="pet-primary-btn" onClick={() => void handleCreatePack()}>
                <Plus size={13} /> 新建
              </button>
            </div>
            <div className="pet-setting-row">
              <label>目标物种包</label>
              <PanelSelect
                value={uploadPackId}
                options={packs.map((p) => ({ value: p.id, label: `${p.name}${p.isBuiltin ? '（内置）' : ''}` }))}
                onChange={setUploadPackId}
              />
            </div>
            <div className="pet-setting-row">
              <label>动画分桶</label>
              <PanelSelect
                value={uploadBucket}
                options={PET_ANIMATION_BUCKETS.map((b) => ({ value: b, label: BUCKET_LABELS[b] }))}
                onChange={(b) => setUploadBucket(b as PetAnimationBucket)}
              />
            </div>
            <div className="pet-setting-row">
              <label>抽样权重</label>
              <input
                type="number" min={0.1} max={100} step={0.5}
                value={uploadWeight}
                onChange={(e) => setUploadWeight(Number(e.target.value) || 1)}
              />
            </div>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept="video/webm,video/mp4,image/png,image/jpeg,image/webp,image/gif"
              style={{ display: 'none' }}
              onChange={(e) => {
                void handleUploadFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button type="button" className="pet-secondary-btn" onClick={() => fileRef.current?.click()}>
              <Upload size={13} /> 上传素材到受管对象存储（上限 15MB/段）
            </button>

            <div className="pet-item-list">
              {packs.filter((p) => !p.isBuiltin).map((pack) => {
                const count = Object.values(pack.manifest.animations ?? {}).reduce((s, a) => s + a.length, 0);
                return (
                  <div key={pack.id} className="pet-balance-row">
                    <span>{pack.name} · {count} 段</span>
                    <button
                      type="button"
                      className="pet-icon-btn"
                      onClick={() => {
                        void adapter.deletePack(pack.id).then(() => {
                          setPacks((prev) => prev.filter((p) => p.id !== pack.id));
                          onChanged?.();
                        });
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {section === 'events' && (
        <div className="pet-settings-section">
          <div className="pet-setting-card">
            <strong>公司事件实时反馈订阅（营销推广公司）</strong>
            <div className="pet-muted">一般变更=轻动作+5s气泡；重要=动作+8s气泡+轻音；高危=缩壳警报+持久气泡+可选语音/通知。</div>
            {COMPANY_EVENT_CATEGORIES.map((cat: CompanyEventCategory) => (
              <label key={cat} className="pet-toggle-row">
                <span>{COMPANY_EVENT_CATEGORY_LABELS[cat]}</span>
                <input
                  type="checkbox"
                  checked={eventPrefs.categories[cat]}
                  onChange={(e) =>
                    savePrefs({
                      ...preferences,
                      events: {
                        ...eventPrefs,
                        categories: { ...eventPrefs.categories, [cat]: e.target.checked },
                      },
                    })
                  }
                />
              </label>
            ))}
          </div>

          <div className="pet-setting-card">
            <div className="pet-setting-row">
              <label>指标波动升级阈值 ({eventPrefs.metricDeltaThresholdPct}%)</label>
              <input
                type="range" min={5} max={100} step={5}
                value={eventPrefs.metricDeltaThresholdPct}
                onChange={(e) =>
                  savePrefs({
                    ...preferences,
                    events: { ...eventPrefs, metricDeltaThresholdPct: Number(e.target.value) },
                  })
                }
              />
            </div>
            <div className="pet-setting-row">
              <label>同类合并节流窗口 ({eventPrefs.coalesceWindowSec}s)</label>
              <input
                type="range" min={0} max={60} step={5}
                value={eventPrefs.coalesceWindowSec}
                onChange={(e) =>
                  savePrefs({
                    ...preferences,
                    events: { ...eventPrefs, coalesceWindowSec: Number(e.target.value) },
                  })
                }
              />
            </div>
            <label className="pet-toggle-row">
              <span>高危告警同时语音播报</span>
              <input
                type="checkbox"
                checked={eventPrefs.speakCritical}
                onChange={(e) =>
                  savePrefs({
                    ...preferences,
                    events: { ...eventPrefs, speakCritical: e.target.checked },
                  })
                }
              />
            </label>
            <label className="pet-toggle-row">
              <span>页面不在前台时弹出浏览器系统通知</span>
              <input
                type="checkbox"
                checked={preferences.notificationsEnabled}
                onChange={(e) => {
                  const next = e.target.checked;
                  if (next && typeof Notification !== 'undefined' && Notification.permission === 'default') {
                    void Notification.requestPermission().catch(() => undefined);
                  }
                  savePrefs({ ...preferences, notificationsEnabled: next });
                }}
              />
            </label>
          </div>
        </div>
      )}

      {section === 'physics' && (
        <div className="pet-settings-section">
          <div className="pet-setting-card">
            <div className="pet-setting-row">
              <label>重力强度 ({preferences.physics.gravity})</label>
              <input
                type="range" min={0} max={2000} step={40}
                value={preferences.physics.gravity}
                onChange={(e) => savePrefs({ ...preferences, physics: { ...preferences.physics, gravity: Number(e.target.value) } })}
              />
            </div>
            <div className="pet-setting-row">
              <label>落地弹性 ({preferences.physics.bounce.toFixed(2)})</label>
              <input
                type="range" min={0} max={0.95} step={0.05}
                value={preferences.physics.bounce}
                onChange={(e) => savePrefs({ ...preferences, physics: { ...preferences.physics, bounce: Number(e.target.value) } })}
              />
            </div>
            <div className="pet-setting-row">
              <label>地面摩擦 ({preferences.physics.friction.toFixed(2)})</label>
              <input
                type="range" min={0.75} max={0.99} step={0.01}
                value={preferences.physics.friction}
                onChange={(e) => savePrefs({ ...preferences, physics: { ...preferences.physics, friction: Number(e.target.value) } })}
              />
            </div>
            <div className="pet-setting-row">
              <label>Q 弹挤压 ({preferences.physics.squashIntensity.toFixed(1)}×)</label>
              <input
                type="range" min={0} max={1.5} step={0.1}
                value={preferences.physics.squashIntensity}
                onChange={(e) => savePrefs({ ...preferences, physics: { ...preferences.physics, squashIntensity: Number(e.target.value) } })}
              />
            </div>
            <label className="pet-toggle-row">
              <span>浏览器全屏时自动隐藏</span>
              <input
                type="checkbox"
                checked={preferences.autoHideInFullscreen}
                onChange={(e) => savePrefs({ ...preferences, autoHideInFullscreen: e.target.checked })}
              />
            </label>
          </div>
        </div>
      )}

      {section === 'voice' && (
        <div className="pet-settings-section">
          <div className="pet-setting-card">
            <label className="pet-toggle-row">
              <span>启用语音朗读</span>
              <input
                type="checkbox"
                checked={preferences.voice.enabled}
                onChange={(e) => savePrefs({ ...preferences, voice: { ...preferences.voice, enabled: e.target.checked } })}
              />
            </label>
            <div className="pet-setting-row">
              <label>朗读引擎</label>
              <PanelSelect
                value={preferences.voice.ttsEngine}
                options={[
                  { value: 'browser', label: '浏览器本地语音（免配）' },
                  { value: 'gateway', label: '公司模型网关语音' },
                ]}
                onChange={(engine) => savePrefs({ ...preferences, voice: { ...preferences.voice, ttsEngine: engine as 'gateway' | 'browser' } })}
              />
            </div>
            {preferences.voice.ttsEngine === 'gateway' && speechOptions.length > 0 && (
              <div className="pet-setting-row">
                <label>网关模型</label>
                <PanelSelect
                  value={preferences.voice.modelId ?? speechOptions[0]?.id ?? ''}
                  options={speechOptions.map((o) => ({ value: o.id, label: o.label }))}
                  onChange={(modelId) => savePrefs({ ...preferences, voice: { ...preferences.voice, modelId } })}
                />
              </div>
            )}
            <div className="pet-setting-row">
              <label>音量 ({Math.round(preferences.voice.volume * 100)}%)</label>
              <input
                type="range" min={0} max={1} step={0.05}
                value={preferences.voice.volume}
                onChange={(e) => savePrefs({ ...preferences, voice: { ...preferences.voice, volume: Number(e.target.value) } })}
              />
            </div>
            <div className="pet-setting-row">
              <label>语速 ({preferences.voice.rate.toFixed(1)}×)</label>
              <input
                type="range" min={0.6} max={1.8} step={0.1}
                value={preferences.voice.rate}
                onChange={(e) => savePrefs({ ...preferences, voice: { ...preferences.voice, rate: Number(e.target.value) } })}
              />
            </div>
            <label className="pet-toggle-row">
              <span>总控助手回复完成时自动朗读</span>
              <input
                type="checkbox"
                checked={preferences.voice.speakReply}
                onChange={(e) => savePrefs({ ...preferences, voice: { ...preferences.voice, speakReply: e.target.checked } })}
              />
            </label>
            <label className="pet-toggle-row">
              <span>开启机械轻音效</span>
              <input
                type="checkbox"
                checked={preferences.soundEffectsEnabled}
                onChange={(e) => savePrefs({ ...preferences, soundEffectsEnabled: e.target.checked })}
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
