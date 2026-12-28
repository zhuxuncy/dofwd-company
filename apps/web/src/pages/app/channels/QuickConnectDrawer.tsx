import { useEffect, useState } from 'react';
import {
  apiRequest,
  type CreatorChannelAccountRecord,
  type CreatorPlatform,
} from '../../../api/client';
import { DetailDrawer } from '../../../components/DetailDrawer';
import { useToast } from '../../../components/ToastProvider';
import { CREATOR_PLATFORM_CONFIG, PLATFORM_CONFIG_MAP, PlatformLogo } from './PlatformLogos';

/**
 * Zero-jargon 1-step creator account onboarding drawer.
 * Creates the account in csv_webhook mode by default without popping a scary webhook secret banner;
 * after creation, the parent opens the progressive data ingestion drawer for the new account.
 */
export function QuickConnectDrawer({
  open,
  enterpriseId,
  initialPlatform,
  onClose,
  onCreated,
}: {
  open: boolean;
  enterpriseId: string;
  initialPlatform: CreatorPlatform;
  onClose: () => void;
  onCreated: (account: CreatorChannelAccountRecord) => void;
}) {
  const { notify } = useToast();
  const [platform, setPlatform] = useState<CreatorPlatform>(initialPlatform);
  const [displayName, setDisplayName] = useState('');
  const [accountHandle, setAccountHandle] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setPlatform(initialPlatform);
      setDisplayName('');
      setAccountHandle('');
    }
  }, [open, initialPlatform]);

  const currentMeta = PLATFORM_CONFIG_MAP[platform];

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = displayName.trim();
    if (!trimmedName) {
      notify('请填写账号名称', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        account: CreatorChannelAccountRecord;
        webhookSecretOnce: string;
      }>(`/api/enterprises/${enterpriseId}/channels/accounts`, {
        method: 'POST',
        body: JSON.stringify({
          platform,
          ingestTrack: 'csv_webhook',
          displayName: trimmedName,
          accountHandle: accountHandle.trim() || null,
        }),
      });
      notify(`已接入${currentMeta.label}账号「${res.account.displayName}」，接下来可导入或录入数据`, 'success');
      onCreated(res.account);
    } catch (err) {
      notify(err instanceof Error ? err.message : '接入账号失败', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <DetailDrawer
      open={open}
      title="接入创作者账号"
      subtitle="填个名称即可开始记录，稍后随时上传表格、快捷录入或开启自动同步。"
      onClose={onClose}
      footer={
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, width: '100%' }}>
          <button type="button" className="ui-btn ui-btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            form="ch-quick-connect-form"
            className="ui-btn ui-btn-primary"
            disabled={submitting || !displayName.trim()}
          >
            {submitting ? '正在接入…' : '立即接入'}
          </button>
        </div>
      }
    >
      <form id="ch-quick-connect-form" className="stack-lg" onSubmit={handleSubmit}>
        <div className="stack" style={{ gap: 8 }}>
          <span className="ui-label" style={{ gap: 0 }}>选择平台</span>
          <div className="ch-platform-picker" role="radiogroup" aria-label="选择内容平台">
            {CREATOR_PLATFORM_CONFIG.map((cfg) => {
              const selected = cfg.key === platform;
              return (
                <button
                  key={cfg.key}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`ch-picker-item ${selected ? 'is-selected' : ''}`}
                  onClick={() => setPlatform(cfg.key)}
                >
                  <PlatformLogo platform={cfg.key} size={26} />
                  <span className="ch-picker-label">{cfg.label}</span>
                </button>
              );
            })}
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 'var(--text-mini)', lineHeight: 1.5 }}>
            {currentMeta.recommendedMethodLabel}
          </p>
        </div>

        <label className="ui-label">
          账号名称
          <input
            className="ui-input"
            autoFocus
            required
            maxLength={100}
            placeholder={`例如：Airumo 官方${currentMeta.label}`}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </label>

        <label className="ui-label">
          <span>
            账号主页 / @Handle <span className="muted" style={{ fontWeight: 400 }}>（选填）</span>
          </span>
          <input
            className="ui-input"
            maxLength={120}
            placeholder={currentMeta.handlePlaceholder}
            value={accountHandle}
            onChange={(e) => setAccountHandle(e.target.value)}
          />
        </label>
      </form>
    </DetailDrawer>
  );
}
