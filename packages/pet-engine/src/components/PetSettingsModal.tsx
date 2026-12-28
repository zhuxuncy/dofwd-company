import {
  PET_ANIMATION_BUCKETS,
  type PetAnimationBucket,
  type PetBalanceItem,
  type PetHostMode,
  type PetInstanceRecord,
  type PetPackRecord,
  type PetPreferences,
} from '@dofwd-company/contracts';
import { ChevronDown, Eye, EyeOff, Plus, RefreshCw, Smartphone, Trash2, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { LocalStoragePetAdapter } from '../adapters/local-storage-adapter.js';
import { detectMobileSensorCapabilities, requestIosSensorPermission } from '../sensors.js';
import type { PetHostAdapter, PetSpeechOption } from '../types.js';

interface PetSelectOption {
  value: string;
  label: string;
}

function PetSelect({
  value,
  options,
  onChange,
  placeholder = '请选择',
}: {
  value: string;
  options: PetSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const active = options.find((opt) => opt.value === value);

  return (
    <div className="pet-custom-select" ref={rootRef}>
      <button
        type="button"
        className="pet-custom-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{active?.label ?? placeholder}</span>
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
  walk: '行走 (walk)',
  play: '玩耍 (play)',
  work: '工作 (work)',
  thinking: '思考 (thinking)',
  waiting: '等待确认 (waiting)',
  alert: '警报 (alert)',
  chat: '对话 (chat)',
  celebrate: '庆祝 (celebrate)',
  sleep: '睡觉 (sleep)',
  drag: '拖拽 (drag)',
  eat: '吃白饭 (eat)',
};

export function PetSettingsModal({
  mode,
  adapter,
  pets,
  packs,
  preferences,
  balances,
  speechOptions,
  onSavePreferences,
  onPetsChanged,
  onPacksChanged,
  onBalancesChanged,
  onClose,
}: {
  mode: PetHostMode;
  adapter: PetHostAdapter;
  pets: PetInstanceRecord[];
  packs: PetPackRecord[];
  preferences: PetPreferences;
  balances: PetBalanceItem[];
  speechOptions: PetSpeechOption[];
  onSavePreferences: (next: PetPreferences) => Promise<void>;
  onPetsChanged: (next: PetInstanceRecord[]) => void;
  onPacksChanged: (next: PetPackRecord[]) => void;
  onBalancesChanged: (next: PetBalanceItem[]) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'pets' | 'packs' | 'physics' | 'mobile' | 'voice' | 'balances'>('pets');
  const [newPetName, setNewPetName] = useState('');
  const [newPetPackId, setNewPetPackId] = useState(packs[0]?.id ?? '');
  const [newPackName, setNewPackName] = useState('');
  const [newPackSlug, setNewPackSlug] = useState('');
  const [uploadPackId, setUploadPackId] = useState(packs.find((p) => !p.isBuiltin)?.id ?? packs[0]?.id ?? '');
  const [uploadBucket, setUploadBucket] = useState<PetAnimationBucket>('idle');
  const [uploadWeight, setUploadWeight] = useState(1);
  const [sensorStatus, setSensorStatus] = useState('');
  const [balName, setBalName] = useState('');
  const [balVendor, setBalVendor] = useState<'deepseek' | 'openai_compatible' | 'custom_json'>('deepseek');
  const [balEndpoint, setBalEndpoint] = useState('');
  const [balKey, setBalKey] = useState('');
  const [balCurrency, setBalCurrency] = useState('CNY');
  const [busyMsg, setBusyMsg] = useState('');
  const initialAi = adapter instanceof LocalStoragePetAdapter ? adapter.getStandaloneAiConfig() : { endpoint: '', model: '', apiKey: '' };
  const [aiEndpoint, setAiEndpoint] = useState(initialAi.endpoint);
  const [aiModel, setAiModel] = useState(initialAi.model);
  const [aiApiKey, setAiApiKey] = useState(initialAi.apiKey);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const caps = detectMobileSensorCapabilities();

  const patchPrefs = (updater: (cur: PetPreferences) => PetPreferences) => {
    void onSavePreferences(updater(preferences));
  };

  const handleSpawnPet = async () => {
    const name = newPetName.trim() || `小机械工 ${pets.length + 1}`;
    const packId = newPetPackId || packs[0]?.id;
    if (!packId) return;
    const created = await adapter.createPet({
      packId,
      name,
      personaPrompt: packs.find((p) => p.id === packId)?.manifest.defaultPersona ?? '',
      scale: 1,
      sleepPose: 'cube_tuck',
    });
    onPetsChanged([...pets, created]);
    setNewPetName('');
  };

  const handleCreatePack = async () => {
    const name = newPackName.trim();
    const slug = (newPackSlug.trim() || name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || `pack-${Date.now().toString(36)}`;
    if (!name) return;
    const created = await adapter.createPack({
      slug,
      name,
      description: '自定义视频/动图 Pet Pack',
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
    onPacksChanged([...packs, created]);
    setUploadPackId(created.id);
    setNewPackName('');
    setNewPackSlug('');
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || !uploadPackId) return;
    setBusyMsg('正在上传素材…');
    try {
      let latestPack: PetPackRecord | null = null;
      for (const file of Array.from(files)) {
        const res = await adapter.uploadPackAsset(uploadPackId, file, {
          bucket: uploadBucket,
          label: file.name.replace(/\.[^.]+$/, ''),
          weight: uploadWeight,
        });
        latestPack = res.pack;
      }
      if (latestPack) {
        onPacksChanged(packs.map((p) => (p.id === latestPack!.id ? latestPack! : p)));
      }
      setBusyMsg(`已导入 ${files.length} 段素材到「${uploadBucket}」`);
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : '上传失败');
    }
  };

  const handleAddBalanceProvider = async () => {
    if (!adapter.createBalanceProvider || !balName.trim() || !balKey.trim()) return;
    setBusyMsg('正在加密保存…');
    try {
      const created = await adapter.createBalanceProvider({
        name: balName.trim(),
        vendorKind: balVendor,
        endpointUrl: balEndpoint.trim() || undefined,
        apiKey: balKey.trim(),
        currency: balCurrency.trim() || 'CNY',
        thresholds: { lowRatio: 0.25, criticalRatio: 0.1, lowAmount: 20, criticalAmount: 5 },
        enabled: true,
      });
      onBalancesChanged([...balances, created]);
      setBalName('');
      setBalEndpoint('');
      setBalKey('');
      setBusyMsg('已安全加密登记');
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : '登记失败');
    }
  };

  return (
    <div className="pet-modal-backdrop" onClick={onClose}>
      <div className="pet-settings-modal" onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
        <div className="pet-drawer-header">
          <strong>DoFwd Pet 设置</strong>
          <button type="button" className="pet-icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="pet-tabs is-wrap">
          <button type="button" className={`pet-tab ${tab === 'pets' ? 'is-active' : ''}`} onClick={() => setTab('pets')}>多开宠物</button>
          <button type="button" className={`pet-tab ${tab === 'packs' ? 'is-active' : ''}`} onClick={() => setTab('packs')}>物种与素材包</button>
          <button type="button" className={`pet-tab ${tab === 'physics' ? 'is-active' : ''}`} onClick={() => setTab('physics')}>物理手感</button>
          <button type="button" className={`pet-tab ${tab === 'mobile' ? 'is-active' : ''}`} onClick={() => setTab('mobile')}>移动端效果</button>
          <button type="button" className={`pet-tab ${tab === 'voice' ? 'is-active' : ''}`} onClick={() => setTab('voice')}>语音与碎碎念</button>
          <button type="button" className={`pet-tab ${tab === 'balances' ? 'is-active' : ''}`} onClick={() => setTab('balances')}>余额与通知</button>
        </div>

        {busyMsg && <div className="pet-status-banner">{busyMsg}</div>}

        <div className="pet-settings-body">
          {tab === 'pets' && (
            <div className="pet-settings-section">
              <div className="pet-inline-form">
                <input
                  type="text"
                  value={newPetName}
                  placeholder="新宠物昵称"
                  onChange={(e) => setNewPetName(e.target.value)}
                />
                <PetSelect
                  value={newPetPackId}
                  options={packs.map((p) => ({ value: p.id, label: p.name }))}
                  onChange={setNewPetPackId}
                />
                <button type="button" className="pet-primary-btn" onClick={() => void handleSpawnPet()}>
                  <Plus size={14} /> 领养
                </button>
              </div>

              <div className="pet-item-list">
                {pets.map((pet) => (
                  <div key={pet.id} className="pet-setting-card">
                    <div className="pet-setting-card-head">
                      <input
                        type="text"
                        value={pet.name}
                        className="pet-card-name-input"
                        onBlur={(e) => {
                          const nextName = e.target.value.trim();
                          if (nextName && nextName !== pet.name) {
                            void adapter.updatePet(pet.id, { name: nextName }).then((updated) => {
                              onPetsChanged(pets.map((p) => (p.id === pet.id ? updated : p)));
                            });
                          }
                        }}
                        onChange={(e) => {
                          const v = e.target.value;
                          onPetsChanged(pets.map((p) => (p.id === pet.id ? { ...p, name: v } : p)));
                        }}
                      />
                      <button
                        type="button"
                        className="pet-icon-btn"
                        title={pet.visible ? '隐藏' : '显示'}
                        onClick={() => {
                          void adapter.updatePet(pet.id, { visible: !pet.visible }).then((updated) => {
                            onPetsChanged(pets.map((p) => (p.id === pet.id ? updated : p)));
                          });
                        }}
                      >
                        {pet.visible ? <Eye size={14} /> : <EyeOff size={14} />}
                      </button>
                      {pets.length > 1 && (
                        <button
                          type="button"
                          className="pet-icon-btn"
                          title="移除"
                          onClick={() => {
                            void adapter.deletePet(pet.id).then(() => {
                              onPetsChanged(pets.filter((p) => p.id !== pet.id));
                            });
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                    <div className="pet-setting-row">
                      <label>物种包</label>
                      <PetSelect
                        value={pet.packId}
                        options={packs.map((p) => ({ value: p.id, label: p.name }))}
                        onChange={(nextPackId) => {
                          void adapter.updatePet(pet.id, { packId: nextPackId }).then((updated) => {
                            onPetsChanged(pets.map((p) => (p.id === pet.id ? updated : p)));
                          });
                        }}
                      />
                    </div>
                    <div className="pet-setting-row">
                      <label>大小 ({pet.scale.toFixed(1)}×)</label>
                      <input
                        type="range"
                        min={0.5}
                        max={2.2}
                        step={0.1}
                        value={pet.scale}
                        onChange={(e) => {
                          const scale = Number(e.target.value);
                          onPetsChanged(pets.map((p) => (p.id === pet.id ? { ...p, scale } : p)));
                          void adapter.updatePet(pet.id, { scale });
                        }}
                      />
                    </div>
                    <div className="pet-setting-row">
                      <label>默认睡姿</label>
                      <PetSelect
                        value={pet.sleepPose}
                        options={[
                          { value: 'cube_tuck', label: '缩壳睡' },
                          { value: 'crouch', label: '蹲着睡' },
                          { value: 'prone', label: '趴着睡' },
                        ]}
                        onChange={(nextPose) => {
                          void adapter.updatePet(pet.id, { sleepPose: nextPose }).then((updated) => {
                            onPetsChanged(pets.map((p) => (p.id === pet.id ? updated : p)));
                          });
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'packs' && (
            <div className="pet-settings-section">
              <div className="pet-inline-form">
                <input
                  type="text"
                  value={newPackName}
                  placeholder="新物种包名称（如：小橘猫）"
                  onChange={(e) => setNewPackName(e.target.value)}
                />
                <input
                  type="text"
                  value={newPackSlug}
                  placeholder="英文标识 (可选)"
                  onChange={(e) => setNewPackSlug(e.target.value)}
                />
                <button type="button" className="pet-primary-btn" onClick={() => void handleCreatePack()}>
                  <Plus size={14} /> 新建
                </button>
              </div>

              <div className="pet-setting-card">
                <div className="pet-setting-card-head">
                  <strong>批量导入动画素材（透明 WebM / MP4 / GIF / PNG / WebP）</strong>
                </div>
                <div className="pet-setting-row">
                  <label>目标物种包</label>
                  <PetSelect
                    value={uploadPackId}
                    options={packs.map((p) => ({ value: p.id, label: `${p.name}${p.isBuiltin ? '（内置）' : ''}` }))}
                    onChange={setUploadPackId}
                  />
                </div>
                <div className="pet-setting-row">
                  <label>动画分桶</label>
                  <PetSelect
                    value={uploadBucket}
                    options={PET_ANIMATION_BUCKETS.map((b) => ({ value: b, label: BUCKET_LABELS[b] }))}
                    onChange={(next) => setUploadBucket(next as PetAnimationBucket)}
                  />
                </div>
                <div className="pet-setting-row">
                  <label>抽样权重 ({uploadWeight})</label>
                  <input type="number" min={0.1} max={100} step={0.5} value={uploadWeight} onChange={(e) => setUploadWeight(Number(e.target.value) || 1)} />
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
                  <Upload size={14} /> 选择一段或多段素材上传（单段上限 15MB）
                </button>
              </div>

              <div className="pet-item-list">
                {packs.map((pack) => {
                  const totalClips = Object.values(pack.manifest.animations ?? {}).reduce((s, arr) => s + arr.length, 0);
                  return (
                    <div key={pack.id} className="pet-setting-card">
                      <div className="pet-setting-card-head">
                        <strong>{pack.name}</strong>
                        <span className="pet-muted">{pack.rendererKind === 'procedural_walle' ? '矢量引擎' : '视频包'} · {totalClips} 段</span>
                        {!pack.isBuiltin && (
                          <button
                            type="button"
                            className="pet-icon-btn"
                            onClick={() => {
                              void adapter.deletePack(pack.id).then(() => {
                                onPacksChanged(packs.filter((p) => p.id !== pack.id));
                              });
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                      <p className="pet-muted">{pack.description}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'physics' && (
            <div className="pet-settings-section">
              <div className="pet-setting-row">
                <label>重力强度 ({preferences.physics.gravity})</label>
                <input
                  type="range" min={0} max={2000} step={40}
                  value={preferences.physics.gravity}
                  onChange={(e) => patchPrefs((c) => ({ ...c, physics: { ...c.physics, gravity: Number(e.target.value) } }))}
                />
              </div>
              <div className="pet-setting-row">
                <label>落地弹性 ({preferences.physics.bounce.toFixed(2)})</label>
                <input
                  type="range" min={0} max={0.95} step={0.05}
                  value={preferences.physics.bounce}
                  onChange={(e) => patchPrefs((c) => ({ ...c, physics: { ...c.physics, bounce: Number(e.target.value) } }))}
                />
              </div>
              <div className="pet-setting-row">
                <label>地面摩擦 ({preferences.physics.friction.toFixed(2)})</label>
                <input
                  type="range" min={0.75} max={0.99} step={0.01}
                  value={preferences.physics.friction}
                  onChange={(e) => patchPrefs((c) => ({ ...c, physics: { ...c.physics, friction: Number(e.target.value) } }))}
                />
              </div>
              <div className="pet-setting-row">
                <label>Q 弹挤压 ({preferences.physics.squashIntensity.toFixed(1)}×)</label>
                <input
                  type="range" min={0} max={1.5} step={0.1}
                  value={preferences.physics.squashIntensity}
                  onChange={(e) => patchPrefs((c) => ({ ...c, physics: { ...c.physics, squashIntensity: Number(e.target.value) } }))}
                />
              </div>
              <label className="pet-toggle-row">
                <span>宠物互撞弹性反弹</span>
                <input
                  type="checkbox"
                  checked={preferences.physics.collisionEnabled}
                  onChange={(e) => patchPrefs((c) => ({ ...c, physics: { ...c.physics, collisionEnabled: e.target.checked } }))}
                />
              </label>
              <label className="pet-toggle-row">
                <span>双击进入弹弓蓄力发射</span>
                <input
                  type="checkbox"
                  checked={preferences.physics.slingshotEnabled}
                  onChange={(e) => patchPrefs((c) => ({ ...c, physics: { ...c.physics, slingshotEnabled: e.target.checked } }))}
                />
              </label>
            </div>
          )}

          {tab === 'mobile' && (
            <div className="pet-settings-section">
              <div className="pet-info-box">
                <Smartphone size={14} />
                <div>
                  传感器仅在 <strong>HTTPS</strong> 或 <strong>localhost</strong> 安全上下文可用；iOS 需点击下方授权按钮；无振动 API 的设备（iOS / 桌面）会自动跳过震动反馈。
                  {!caps.secureContext && <div className="pet-warn-text">当前页面非安全上下文，传感器已自动停用。</div>}
                  {sensorStatus && <div className="pet-muted">{sensorStatus}</div>}
                </div>
              </div>
              <label className="pet-toggle-row">
                <span>倾斜手机改变重力方向</span>
                <input
                  type="checkbox"
                  checked={preferences.mobile.tiltGravityEnabled}
                  onChange={(e) => patchPrefs((c) => ({ ...c, mobile: { ...c.mobile, tiltGravityEnabled: e.target.checked } }))}
                />
              </label>
              <label className="pet-toggle-row">
                <span>摇一摇把宠物甩出去</span>
                <input
                  type="checkbox"
                  checked={preferences.mobile.shakeThrowEnabled}
                  onChange={(e) => patchPrefs((c) => ({ ...c, mobile: { ...c.mobile, shakeThrowEnabled: e.target.checked } }))}
                />
              </label>
              <label className="pet-toggle-row">
                <span>碰撞震动反馈（不支持时自动跳过）</span>
                <input
                  type="checkbox"
                  checked={preferences.mobile.hapticsEnabled}
                  onChange={(e) => patchPrefs((c) => ({ ...c, mobile: { ...c.mobile, hapticsEnabled: e.target.checked } }))}
                />
              </label>
              {caps.needsIosPermission && (
                <button
                  type="button"
                  className="pet-primary-btn"
                  onClick={() => {
                    void requestIosSensorPermission().then((ok) => {
                      setSensorStatus(ok ? '已获得 iOS 运动传感器授权' : '未获授权，请在系统设置中允许');
                    });
                  }}
                >
                  申请 iOS 传感器权限
                </button>
              )}
            </div>
          )}

          {tab === 'voice' && (
            <div className="pet-settings-section">
              <label className="pet-toggle-row">
                <span>启用语音朗读</span>
                <input
                  type="checkbox"
                  checked={preferences.voice.enabled}
                  onChange={(e) => patchPrefs((c) => ({ ...c, voice: { ...c.voice, enabled: e.target.checked } }))}
                />
              </label>
              <div className="pet-setting-row">
                <label>朗读引擎</label>
                <PetSelect
                  value={preferences.voice.ttsEngine}
                  options={[
                    { value: 'browser', label: '浏览器本地语音（免配）' },
                    { value: 'gateway', label: '公司模型网关语音（音色更自然）' },
                  ]}
                  onChange={(next) => patchPrefs((c) => ({ ...c, voice: { ...c.voice, ttsEngine: next as 'gateway' | 'browser' } }))}
                />
              </div>
              {preferences.voice.ttsEngine === 'gateway' && speechOptions.length > 0 && (
                <div className="pet-setting-row">
                  <label>网关语音模型</label>
                  <PetSelect
                    value={preferences.voice.modelId ?? speechOptions[0]?.id ?? ''}
                    options={speechOptions.map((opt) => ({ value: opt.id, label: opt.label }))}
                    onChange={(next) => patchPrefs((c) => ({ ...c, voice: { ...c.voice, modelId: next } }))}
                  />
                </div>
              )}
              <div className="pet-setting-row">
                <label>音量 ({Math.round(preferences.voice.volume * 100)}%)</label>
                <input
                  type="range" min={0} max={1} step={0.05}
                  value={preferences.voice.volume}
                  onChange={(e) => patchPrefs((c) => ({ ...c, voice: { ...c.voice, volume: Number(e.target.value) } }))}
                />
              </div>
              <div className="pet-setting-row">
                <label>语速 ({preferences.voice.rate.toFixed(1)}×)</label>
                <input
                  type="range" min={0.6} max={1.8} step={0.1}
                  value={preferences.voice.rate}
                  onChange={(e) => patchPrefs((c) => ({ ...c, voice: { ...c.voice, rate: Number(e.target.value) } }))}
                />
              </div>
              <label className="pet-toggle-row">
                <span>自动朗读对话回复</span>
                <input
                  type="checkbox"
                  checked={preferences.voice.speakReply}
                  onChange={(e) => patchPrefs((c) => ({ ...c, voice: { ...c.voice, speakReply: e.target.checked } }))}
                />
              </label>
              <label className="pet-toggle-row">
                <span>自动朗读碎碎念</span>
                <input
                  type="checkbox"
                  checked={preferences.voice.speakChatter}
                  onChange={(e) => patchPrefs((c) => ({ ...c, voice: { ...c.voice, speakChatter: e.target.checked } }))}
                />
              </label>
              <label className="pet-toggle-row">
                <span>启用定时碎碎念</span>
                <input
                  type="checkbox"
                  checked={preferences.chatter.enabled}
                  onChange={(e) => patchPrefs((c) => ({ ...c, chatter: { ...c.chatter, enabled: e.target.checked } }))}
                />
              </label>
              <div className="pet-setting-row">
                <label>碎碎念周期（分钟）</label>
                <input
                  type="number" min={1} max={240}
                  value={preferences.chatter.intervalMinutes}
                  onChange={(e) => patchPrefs((c) => ({ ...c, chatter: { ...c.chatter, intervalMinutes: Math.max(1, Number(e.target.value) || 12) } }))}
                />
              </div>
              <label className="pet-toggle-row">
                <span>睡觉时按周期说梦话</span>
                <input
                  type="checkbox"
                  checked={preferences.chatter.dreamTalkEnabled}
                  onChange={(e) => patchPrefs((c) => ({ ...c, chatter: { ...c.chatter, dreamTalkEnabled: e.target.checked } }))}
                />
              </label>
              <label className="pet-toggle-row">
                <span>开启机械互动音效</span>
                <input
                  type="checkbox"
                  checked={preferences.soundEffectsEnabled}
                  onChange={(e) => patchPrefs((c) => ({ ...c, soundEffectsEnabled: e.target.checked }))}
                />
              </label>

              {mode === 'standalone' && adapter instanceof LocalStoragePetAdapter && (
                <div className="pet-setting-card">
                  <strong>独立模式 AI 模型（可选 · 仅存当前浏览器）</strong>
                  <div className="pet-muted">配置任意 OpenAI 兼容端点后，独立模式即可解锁真实 AI 对话与碎碎念。</div>
                  <div className="pet-setting-row">
                    <label>接口地址</label>
                    <input
                      type="url"
                      value={aiEndpoint}
                      placeholder="https://api.deepseek.com/v1"
                      onChange={(e) => setAiEndpoint(e.target.value)}
                    />
                  </div>
                  <div className="pet-setting-row">
                    <label>模型名</label>
                    <input
                      type="text"
                      value={aiModel}
                      placeholder="deepseek-chat"
                      onChange={(e) => setAiModel(e.target.value)}
                    />
                  </div>
                  <div className="pet-setting-row">
                    <label>API Key</label>
                    <input
                      type="password"
                      value={aiApiKey}
                      placeholder="sk-…"
                      onChange={(e) => setAiApiKey(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="pet-primary-btn"
                    onClick={() => {
                      adapter.saveStandaloneAiConfig({
                        endpoint: aiEndpoint,
                        model: aiModel,
                        apiKey: aiApiKey,
                      });
                      setBusyMsg('已保存独立模式 AI 模型配置');
                    }}
                  >
                    保存本机模型配置
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'balances' && (
            <div className="pet-settings-section">
              <label className="pet-toggle-row">
                <span>任务完成 / 待审批 / 待回答时弹系统通知</span>
                <input
                  type="checkbox"
                  checked={preferences.notificationsEnabled}
                  onChange={(e) => {
                    const next = e.target.checked;
                    if (next && typeof Notification !== 'undefined' && Notification.permission === 'default') {
                      void Notification.requestPermission().catch(() => undefined);
                    }
                    patchPrefs((c) => ({ ...c, notificationsEnabled: next }));
                  }}
                />
              </label>

              {mode === 'desktop_transparent' && (
                <label className="pet-toggle-row">
                  <span>桌面置顶显示</span>
                  <input
                    type="checkbox"
                    checked={preferences.desktop.alwaysOnTop}
                    onChange={(e) => patchPrefs((c) => ({ ...c, desktop: { ...c.desktop, alwaysOnTop: e.target.checked } }))}
                  />
                </label>
              )}

              <div className="pet-setting-card">
                <div className="pet-setting-card-head">
                  <strong>当前预算与服务商余额</strong>
                  <button
                    type="button"
                    className="pet-secondary-btn"
                    onClick={() => {
                      void adapter.refreshBalances().then(onBalancesChanged);
                    }}
                  >
                    <RefreshCw size={13} /> 刷新
                  </button>
                </div>
                {balances.length === 0 ? (
                  <div className="pet-empty-hint">暂无可显示的预算或外部余额账户。</div>
                ) : (
                  balances.map((item) => (
                    <div key={item.id} className={`pet-balance-row tier-${item.tier}`}>
                      <div>
                        <strong>{item.name}</strong>
                        <div className="pet-muted">{item.message}{item.keyHint ? ` · ${item.keyHint}` : ''}</div>
                      </div>
                      {item.source === 'external_provider' && adapter.deleteBalanceProvider && (
                        <button
                          type="button"
                          className="pet-icon-btn"
                          onClick={() => {
                            void adapter.deleteBalanceProvider!(item.id).then(() => {
                              onBalancesChanged(balances.filter((b) => b.id !== item.id));
                            });
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>

              {adapter.supportsRemoteBalanceProviders && adapter.createBalanceProvider && (
                <div className="pet-setting-card">
                  <strong>登记自定义外部服务商余额（API Key 服务端 AES-256-GCM 加密存库）</strong>
                  <div className="pet-setting-row">
                    <label>名称</label>
                    <input type="text" value={balName} placeholder="如 DeepSeek 个人备用" onChange={(e) => setBalName(e.target.value)} />
                  </div>
                  <div className="pet-setting-row">
                    <label>类型</label>
                    <PetSelect
                      value={balVendor}
                      options={[
                        { value: 'deepseek', label: 'DeepSeek (/user/balance)' },
                        { value: 'custom_json', label: '自定义 JSON 余额接口' },
                      ]}
                      onChange={(next) => setBalVendor(next as 'deepseek' | 'openai_compatible' | 'custom_json')}
                    />
                  </div>
                  {balVendor !== 'deepseek' && (
                    <div className="pet-setting-row">
                      <label>查询地址</label>
                      <input type="url" value={balEndpoint} placeholder="https://example.com/api/balance" onChange={(e) => setBalEndpoint(e.target.value)} />
                    </div>
                  )}
                  <div className="pet-setting-row">
                    <label>API Key</label>
                    <input type="password" value={balKey} placeholder="sk-…" onChange={(e) => setBalKey(e.target.value)} />
                  </div>
                  <div className="pet-setting-row">
                    <label>币种</label>
                    <input type="text" value={balCurrency} onChange={(e) => setBalCurrency(e.target.value)} />
                  </div>
                  <button type="button" className="pet-primary-btn" onClick={() => void handleAddBalanceProvider()}>
                    加密保存并登记
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
