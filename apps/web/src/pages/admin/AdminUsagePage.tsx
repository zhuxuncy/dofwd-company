import {
  AlertTriangle,
  Download,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  apiRequest,
  type AdminBudgetsResponse,
  type BillingSettlementRecord,
  type EnterpriseSummary,
  type ModelPricingCurrency,
  type ModelVendor,
  type ReferencePriceRecord,
  type SpendBudgetRecord,
  type UsageSummaryResponse,
  type VendorBalanceOverviewItem,
} from '../../api/client';
import { DashboardSkeleton } from '../../components/AppLoading';
import { AppPagination, useClientPagination } from '../../components/AppPagination';
import { AppCheckbox, AppSelect } from '../../components/form';
import { useToast } from '../../components/ToastProvider';
import {
  PricingWatchSection,
  RepriceModal,
  type RepriceModalDraft,
} from '../../components/usage/PricingWatchSection';
import {
  downloadCsvFile,
  formatMicro,
  formatTokens,
  microToInput,
  parseYuanToMicro,
  REQUEST_KIND_LABELS,
  SCOPE_LABELS,
  USAGE_RANGE_OPTIONS,
} from '../../components/usage/UsageFormatting';

type AdminUsageTab = 'overview' | 'settlements' | 'prices' | 'budgets';

function currentPeriodKey(): string {
  const sh = new Date(Date.now() + 8 * 3_600_000);
  return `${sh.getUTCFullYear()}-${String(sh.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function AdminUsagePage() {
  const { notify } = useToast();
  const [subTab, setSubTab] = useState<AdminUsageTab>('overview');
  const [range, setRange] = useState<'7d' | '30d' | 'month' | 'all'>('30d');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'platform' | 'personal'>('all');
  const [enterpriseFilter, setEnterpriseFilter] = useState('');

  const [enterprises, setEnterprises] = useState<EnterpriseSummary[]>([]);
  const [summary, setSummary] = useState<UsageSummaryResponse | null>(null);
  const [settlements, setSettlements] = useState<BillingSettlementRecord[]>([]);
  const [balances, setBalances] = useState<VendorBalanceOverviewItem[]>([]);
  const [prices, setPrices] = useState<ReferencePriceRecord[]>([]);
  const [budgets, setBudgets] = useState<AdminBudgetsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // Settlements & reconciliation state
  const [periodInput, setPeriodInput] = useState(currentPeriodKey);
  const [genBusy, setGenBusy] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [reconModal, setReconModal] = useState<{
    periodKey: string;
    vendor: string;
    currency: ModelPricingCurrency;
    localCostMicro: number;
    officialInput: string;
    note: string;
  } | null>(null);

  // Reference price modal
  const [priceModal, setPriceModal] = useState<{
    vendor: ModelVendor;
    modelPattern: string;
    requestKind: 'chat' | 'image' | 'video' | 'audio';
    currency: ModelPricingCurrency;
    inputPerMillion: string;
    outputPerMillion: string;
    cacheReadPerMillion: string;
    perImage: string;
    perSecond: string;
    note: string;
  } | null>(null);
  const [repriceDraft, setRepriceDraft] = useState<RepriceModalDraft | null>(null);
  const [watchRefresh, setWatchRefresh] = useState(0);

  // Budget editing modal
  const [budgetModal, setBudgetModal] = useState<{
    scopeType: 'platform_default' | 'platform_user';
    targetKey: string;
    label: string;
    cnyWarn: string;
    cnyCap: string;
    usdWarn: string;
    usdCap: string;
    blockOnCap: boolean;
    platformModelDisabled: boolean;
  } | null>(null);

  const byEnterprisePaging = useClientPagination(summary?.byEnterprise ?? [], {
    initialPageSize: 10,
    resetKey: `${range}:${scopeFilter}:${enterpriseFilter}`,
  });
  const byUserPaging = useClientPagination(summary?.byUser ?? [], {
    initialPageSize: 10,
    resetKey: `${range}:${scopeFilter}:${enterpriseFilter}`,
  });
  const byVendorModelPaging = useClientPagination(summary?.byVendorModel ?? [], {
    initialPageSize: 10,
    resetKey: `${range}:${scopeFilter}:${enterpriseFilter}`,
  });
  const balancesPaging = useClientPagination(balances, { initialPageSize: 10 });
  const pricesPaging = useClientPagination(prices, { initialPageSize: 10 });
  const budgetUsersPaging = useClientPagination(budgets?.users ?? [], { initialPageSize: 10 });

  async function loadSummary() {
    const params = new URLSearchParams({ range, scope: scopeFilter });
    if (enterpriseFilter) params.set('enterpriseId', enterpriseFilter);
    const res = await apiRequest<UsageSummaryResponse>(`/api/admin/usage/summary?${params.toString()}`);
    setSummary(res);
  }

  async function loadAll() {
    setLoading(true);
    try {
      const [entRes, sumRes, setRes, balRes, priceRes, budRes] = await Promise.all([
        apiRequest<{ enterprises: EnterpriseSummary[] }>('/api/admin/enterprises'),
        apiRequest<UsageSummaryResponse>(
          `/api/admin/usage/summary?range=${range}&scope=${scopeFilter}${enterpriseFilter ? `&enterpriseId=${enterpriseFilter}` : ''}`,
        ),
        apiRequest<{ items: BillingSettlementRecord[] }>('/api/admin/usage/settlements'),
        apiRequest<{ items: VendorBalanceOverviewItem[] }>('/api/admin/usage/balances'),
        apiRequest<{ items: ReferencePriceRecord[] }>('/api/admin/usage/reference-prices'),
        apiRequest<AdminBudgetsResponse>('/api/admin/usage/budgets'),
      ]);
      setEnterprises(entRes.enterprises);
      setSummary(sumRes);
      setSettlements(setRes.items);
      setBalances(balRes.items);
      setPrices(priceRes.items);
      setBudgets(budRes);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载用量与费用数据失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (!loading) {
      void loadSummary().catch((err) => notify(err instanceof Error ? err.message : '刷新统计失败', 'error'));
    }
  }, [range, scopeFilter, enterpriseFilter]);

  function handleExportCsv() {
    const params = new URLSearchParams({ range, scope: scopeFilter });
    if (enterpriseFilter) params.set('enterpriseId', enterpriseFilter);
    downloadCsvFile(`/api/admin/usage/export.csv?${params.toString()}`, `platform-usage-${range}.csv`);
  }

  async function handleGenerateSettlement() {
    setGenBusy(true);
    try {
      await apiRequest('/api/admin/usage/settlements/generate', {
        method: 'POST',
        body: JSON.stringify({ periodKey: periodInput.trim() }),
      });
      notify(`已生成或重算 ${periodInput} 结算单`, 'success');
      const setRes = await apiRequest<{ items: BillingSettlementRecord[] }>('/api/admin/usage/settlements');
      setSettlements(setRes.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : '生成结算单失败', 'error');
    } finally {
      setGenBusy(false);
    }
  }

  async function handleLockSettlement(periodKey: string) {
    try {
      await apiRequest(`/api/admin/usage/settlements/${periodKey}/lock`, { method: 'POST', body: '{}' });
      notify(`${periodKey} 结算单已封账锁定`, 'success');
      const setRes = await apiRequest<{ items: BillingSettlementRecord[] }>('/api/admin/usage/settlements');
      setSettlements(setRes.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : '封账失败', 'error');
    }
  }

  async function handleSaveRecon(e: React.FormEvent) {
    e.preventDefault();
    if (!reconModal) return;
    const officialMicro = parseYuanToMicro(reconModal.officialInput);
    if (officialMicro === null) {
      notify('请输入有效的官方实付金额', 'error');
      return;
    }
    try {
      await apiRequest(`/api/admin/usage/settlements/${reconModal.periodKey}/reconciliations`, {
        method: 'PUT',
        body: JSON.stringify({
          vendor: reconModal.vendor,
          currency: reconModal.currency,
          officialCostMicro: officialMicro,
          note: reconModal.note,
          source: 'manual',
        }),
      });
      notify('官方实付对账记录已保存', 'success');
      setReconModal(null);
      const setRes = await apiRequest<{ items: BillingSettlementRecord[] }>('/api/admin/usage/settlements');
      setSettlements(setRes.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存对账失败', 'error');
    }
  }

  async function handleSyncBalance(providerId: string) {
    setSyncingId(providerId);
    try {
      const res = await apiRequest<{ supported: boolean; message: string }>(
        `/api/admin/usage/balances/${providerId}/sync`,
        { method: 'POST', body: '{}' },
      );
      notify(res.message, res.supported ? 'success' : 'error');
      const balRes = await apiRequest<{ items: VendorBalanceOverviewItem[] }>('/api/admin/usage/balances');
      setBalances(balRes.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : '同步余额失败', 'error');
    } finally {
      setSyncingId(null);
    }
  }

  async function handleSavePrice(e: React.FormEvent) {
    e.preventDefault();
    if (!priceModal) return;
    try {
      await apiRequest('/api/admin/usage/reference-prices', {
        method: 'POST',
        body: JSON.stringify({
          vendor: priceModal.vendor,
          modelPattern: priceModal.modelPattern.trim(),
          requestKind: priceModal.requestKind,
          currency: priceModal.currency,
          pricingJson: {
            currency: priceModal.currency,
            inputPerMillion: Number(priceModal.inputPerMillion || 0),
            outputPerMillion: Number(priceModal.outputPerMillion || 0),
            cacheReadPerMillion: priceModal.cacheReadPerMillion.trim()
              ? Number(priceModal.cacheReadPerMillion)
              : null,
            perImage: priceModal.perImage.trim() ? Number(priceModal.perImage) : null,
            perSecond: priceModal.perSecond.trim() ? Number(priceModal.perSecond) : null,
            source: 'official',
          },
          note: priceModal.note.trim(),
        }),
      });
      notify('官方参考单价已保存（仅对后续新调用生效）', 'success');
      setPriceModal(null);
      const priceRes = await apiRequest<{ items: ReferencePriceRecord[] }>('/api/admin/usage/reference-prices');
      setPrices(priceRes.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存参考单价失败', 'error');
    }
  }

  async function handleDeletePrice(id: string) {
    try {
      await apiRequest(`/api/admin/usage/reference-prices/${id}`, { method: 'DELETE' });
      notify('已删除参考单价规则', 'success');
      const priceRes = await apiRequest<{ items: ReferencePriceRecord[] }>('/api/admin/usage/reference-prices');
      setPrices(priceRes.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除失败', 'error');
    }
  }

  function openBudgetModal(
    scopeType: 'platform_default' | 'platform_user',
    targetKey: string,
    label: string,
    current: SpendBudgetRecord | null,
  ) {
    setBudgetModal({
      scopeType,
      targetKey,
      label,
      cnyWarn: microToInput(current?.monthlyCnyWarnMicro),
      cnyCap: microToInput(current?.monthlyCnyCapMicro),
      usdWarn: microToInput(current?.monthlyUsdWarnMicro),
      usdCap: microToInput(current?.monthlyUsdCapMicro),
      blockOnCap: current?.blockOnCap ?? true,
      platformModelDisabled: current?.platformModelDisabled ?? false,
    });
  }

  async function handleSaveBudget(e: React.FormEvent) {
    e.preventDefault();
    if (!budgetModal) return;
    try {
      await apiRequest('/api/admin/usage/budgets', {
        method: 'PUT',
        body: JSON.stringify({
          scopeType: budgetModal.scopeType,
          targetKey: budgetModal.targetKey,
          monthlyCnyWarnMicro: parseYuanToMicro(budgetModal.cnyWarn),
          monthlyCnyCapMicro: parseYuanToMicro(budgetModal.cnyCap),
          monthlyUsdWarnMicro: parseYuanToMicro(budgetModal.usdWarn),
          monthlyUsdCapMicro: parseYuanToMicro(budgetModal.usdCap),
          blockOnCap: budgetModal.blockOnCap,
          platformModelDisabled: budgetModal.platformModelDisabled,
        }),
      });
      notify('平台月度限额已更新', 'success');
      setBudgetModal(null);
      const budRes = await apiRequest<AdminBudgetsResponse>('/api/admin/usage/budgets');
      setBudgets(budRes);
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存预算限额失败', 'error');
    }
  }

  const t = summary?.totals;
  const totalTokens = (t?.inputTokens ?? 0) + (t?.outputTokens ?? 0);
  const cacheHitRatio =
    (t?.inputTokens ?? 0) > 0 ? Math.round(((t?.cacheReadTokens ?? 0) / (t?.inputTokens ?? 1)) * 100) : 0;
  const maxTrendReqs = Math.max(1, ...(summary?.dailyTrend.map((d) => d.requestCount) ?? [1]));

  return (
    <div className="stack-lg">
      <div className="co-hero-row">
        <div>
          <h1 className="co-hero-title">用量与费用</h1>
          <p className="co-hero-sub">
            平台模型实际成本与用户自带 Key 估算严格分账，人民币与美元分列统计不做汇率折算；不含任何用户正文或密钥。
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="ui-btn ui-btn-sm" onClick={() => void loadAll()}>
            <RefreshCw size={14} /> 刷新
          </button>
          <button type="button" className="ui-btn ui-btn-sm ui-btn-primary" onClick={handleExportCsv}>
            <Download size={14} /> 导出 CSV
          </button>
        </div>
      </div>

      <div className="usage-toolbar">
        <div className="seg-tabs">
          {USAGE_RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              className={`seg-tab ${range === opt.key ? 'active' : ''}`}
              onClick={() => setRange(opt.key)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <AppSelect
            size="sm"
            aria-label="筛选模型来源"
            style={{ width: 'auto', minWidth: '10.5rem' }}
            value={scopeFilter}
            onChange={(v) => setScopeFilter(v as 'all' | 'platform' | 'personal')}
            options={[
              { value: 'all', label: '全部来源（分列显示）' },
              { value: 'platform', label: '仅平台模型' },
              { value: 'personal', label: '仅个人自带 Key' },
            ]}
          />
          <AppSelect
            size="sm"
            aria-label="筛选 AI 公司"
            style={{ width: 'auto', minWidth: '8.5rem' }}
            value={enterpriseFilter}
            onChange={setEnterpriseFilter}
            options={[
              { value: '', label: '全部 AI 公司' },
              ...enterprises.map((ent) => ({ value: ent.id, label: ent.name })),
            ]}
          />
        </div>
      </div>

      <div className="metric-strip">
        <div className="metric-cell">
          <span className="metric-label">平台模型消耗（实际成本）</span>
          <span className="metric-value mono">{formatMicro(t?.platformCnyMicro ?? 0, 'CNY')}</span>
          <span className="metric-hint mono">美元分列：{formatMicro(t?.platformUsdMicro ?? 0, 'USD')}</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">个人自带 Key（估算成本）</span>
          <span className="metric-value mono">{formatMicro(t?.personalCnyMicro ?? 0, 'CNY')}</span>
          <span className="metric-hint mono">美元分列：{formatMicro(t?.personalUsdMicro ?? 0, 'USD')}</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">调用次数 / 生图张数</span>
          <span className="metric-value">{t?.requestCount ?? 0}</span>
          <span className="metric-hint">
            成功 {t?.succeededCount ?? 0} · 失败 {t?.failedCount ?? 0} · 生图 {t?.imageCount ?? 0} 张
          </span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">Token 总量</span>
          <span className="metric-value">{formatTokens(totalTokens)}</span>
          <span className="metric-hint">
            缓存命中 {cacheHitRatio}%
            {(t?.unpricedCount ?? 0) > 0 ? ` · ${t?.unpricedCount} 条未定价` : ''}
          </span>
        </div>
      </div>

      <div className="seg-tabs usage-subtabs" style={{ alignSelf: 'flex-start' }}>
        <button type="button" className={`seg-tab ${subTab === 'overview' ? 'active' : ''}`} onClick={() => setSubTab('overview')}>
          总览与排行
        </button>
        <button type="button" className={`seg-tab ${subTab === 'settlements' ? 'active' : ''}`} onClick={() => setSubTab('settlements')}>
          定期结算与对账
        </button>
        <button type="button" className={`seg-tab ${subTab === 'prices' ? 'active' : ''}`} onClick={() => setSubTab('prices')}>
          官方参考单价表（{prices.length}）
        </button>
        <button type="button" className={`seg-tab ${subTab === 'budgets' ? 'active' : ''}`} onClick={() => setSubTab('budgets')}>
          平台预算与限额
        </button>
      </div>

      {loading ? (
        <DashboardSkeleton kpis={4} showChart rows={5} label="正在汇总全平台用量与账单数据…" />
      ) : subTab === 'overview' && summary ? (
        <div className="stack-lg">
          <div className="ui-card stack" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 'var(--text-section)' }}>每日调用趋势</strong>
              <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                按 Asia/Shanghai 自然日统计
              </span>
            </div>
            {summary.dailyTrend.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>当前筛选区间暂无调用记录。</p>
            ) : (
              <div className="usage-trend-list">
                {summary.dailyTrend.map((d) => {
                  const pct = Math.max(4, Math.round((d.requestCount / maxTrendReqs) * 100));
                  return (
                    <div key={d.day} className="usage-trend-row">
                      <span className="mono muted" style={{ fontSize: 'var(--text-caption)' }}>{d.day}</span>
                      <div className="usage-bar-track">
                        <div className="usage-bar-fill usage-bar-ok" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="mono" style={{ fontSize: 'var(--text-caption)', textAlign: 'right' }}>
                        {d.requestCount} 次 · {formatMicro(d.platformCnyMicro + d.personalCnyMicro, 'CNY')}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="grid-2" style={{ gap: 16 }}>
            <div className="ui-card stack" style={{ gap: 12 }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>按 AI 公司排行</h2>
              {summary.byEnterprise.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>暂无数据</p>
              ) : (
                <div className="studio-table-wrap">
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>AI 公司</th>
                        <th>次数</th>
                        <th>平台 ¥ / $</th>
                        <th>个人 ¥ / $</th>
                      </tr>
                    </thead>
                    <tbody>
                      {byEnterprisePaging.pagedItems.map((row) => (
                        <tr key={row.enterpriseId}>
                          <td><strong>{row.enterpriseName}</strong></td>
                          <td>{row.requestCount}</td>
                          <td className="mono">
                            {formatMicro(row.platformCnyMicro, 'CNY')} / {formatMicro(row.platformUsdMicro, 'USD')}
                          </td>
                          <td className="mono muted">
                            {formatMicro(row.personalCnyMicro, 'CNY')} / {formatMicro(row.personalUsdMicro, 'USD')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <AppPagination
                    page={byEnterprisePaging.page}
                    pageSize={byEnterprisePaging.pageSize}
                    total={byEnterprisePaging.total}
                    onPageChange={byEnterprisePaging.setPage}
                    onPageSizeChange={byEnterprisePaging.setPageSize}
                  />
                </div>
              )}
            </div>

            <div className="ui-card stack" style={{ gap: 12 }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>按用户账号排行</h2>
              {summary.byUser.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>暂无数据</p>
              ) : (
                <div className="studio-table-wrap">
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>用户</th>
                        <th>次数</th>
                        <th>平台 ¥ / $</th>
                        <th>个人 ¥ / $</th>
                      </tr>
                    </thead>
                    <tbody>
                      {byUserPaging.pagedItems.map((row) => (
                        <tr key={row.userId}>
                          <td>
                            <strong>{row.displayName}</strong>
                            <div className="muted" style={{ fontSize: 11 }}>{row.email}</div>
                          </td>
                          <td>{row.requestCount}</td>
                          <td className="mono">
                            {formatMicro(row.platformCnyMicro, 'CNY')} / {formatMicro(row.platformUsdMicro, 'USD')}
                          </td>
                          <td className="mono muted">
                            {formatMicro(row.personalCnyMicro, 'CNY')} / {formatMicro(row.personalUsdMicro, 'USD')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <AppPagination
                    page={byUserPaging.page}
                    pageSize={byUserPaging.pageSize}
                    total={byUserPaging.total}
                    onPageChange={byUserPaging.setPage}
                    onPageSizeChange={byUserPaging.setPageSize}
                  />
                </div>
              )}
            </div>
          </div>

          <div className="ui-card stack" style={{ gap: 12 }}>
            <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>按厂商与模型拆解</h2>
            {summary.byVendorModel.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>暂无数据</p>
            ) : (
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>厂商 / 模型</th>
                      <th>来源</th>
                      <th>能力</th>
                      <th>次数</th>
                      <th>Token / 生图</th>
                      <th>人民币 ¥</th>
                      <th>美元 $</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byVendorModelPaging.pagedItems.map((row, idx) => (
                      <tr key={`${row.vendor}-${row.model}-${row.providerScope}-${row.requestKind}-${idx}`}>
                        <td>
                          <strong>{row.model}</strong>
                          <div className="muted" style={{ fontSize: 11 }}>{row.vendor}</div>
                        </td>
                        <td>
                          <span className={`ui-badge ${row.providerScope === 'platform' ? 'badge-brand' : 'badge-muted'}`}>
                            {SCOPE_LABELS[row.providerScope] ?? row.providerScope}
                          </span>
                        </td>
                        <td>{REQUEST_KIND_LABELS[row.requestKind] ?? row.requestKind}</td>
                        <td>{row.requestCount}</td>
                        <td className="mono">
                          {row.requestKind === 'image'
                            ? `${row.imageCount} 张`
                            : `${formatTokens(row.inputTokens + row.outputTokens)}`}
                        </td>
                        <td className="mono">{formatMicro(row.cnyMicro, 'CNY')}</td>
                        <td className="mono">{formatMicro(row.usdMicro, 'USD')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <AppPagination
                  page={byVendorModelPaging.page}
                  pageSize={byVendorModelPaging.pageSize}
                  total={byVendorModelPaging.total}
                  onPageChange={byVendorModelPaging.setPage}
                  onPageSizeChange={byVendorModelPaging.setPageSize}
                />
              </div>
            )}
          </div>
        </div>
      ) : subTab === 'settlements' ? (
        <div className="stack-lg">
          <div className="ui-card stack" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>官方账户余额同步（平台模型）</h2>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 'var(--text-caption)' }}>
                  DeepSeek、Kimi 支持通过 API Key 直连拉取余额快照；千问、OpenAI、Claude、Gemini 等请在官方控制台核对账单后在下方结算单录入。
                </p>
              </div>
            </div>
            {balances.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>暂未配置平台共享模型。</p>
            ) : (
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>平台模型通道</th>
                      <th>厂商</th>
                      <th>最新余额</th>
                      <th>较上次变动</th>
                      <th>同步时间</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {balancesPaging.pagedItems.map((b) => (
                      <tr key={b.providerId}>
                        <td>
                          <strong>{b.name}</strong>
                          <div className="muted mono" style={{ fontSize: 11 }}>{b.defaultModel}</div>
                        </td>
                        <td>{b.vendor}</td>
                        <td className="mono">
                          {b.latestSnapshot
                            ? formatMicro(b.latestSnapshot.totalBalanceMicro, b.latestSnapshot.currency)
                            : '未同步'}
                        </td>
                        <td className="mono muted">
                          {b.deltaMicro !== null && b.latestSnapshot
                            ? formatMicro(b.deltaMicro, b.latestSnapshot.currency)
                            : '-'}
                        </td>
                        <td className="muted">
                          {b.latestSnapshot
                            ? new Date(b.latestSnapshot.fetchedAt).toLocaleString()
                            : '-'}
                        </td>
                        <td>
                          {b.supportsBalanceApi ? (
                            <button
                              type="button"
                              className="ui-btn ui-btn-sm"
                              disabled={syncingId === b.providerId}
                              onClick={() => void handleSyncBalance(b.providerId)}
                            >
                              <RefreshCw size={13} /> {syncingId === b.providerId ? '同步中…' : '同步官方余额'}
                            </button>
                          ) : (
                            <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                              需在官方控制台核对
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <AppPagination
                  page={balancesPaging.page}
                  pageSize={balancesPaging.pageSize}
                  total={balancesPaging.total}
                  onPageChange={balancesPaging.setPage}
                  onPageSizeChange={balancesPaging.setPageSize}
                />
              </div>
            )}
          </div>

          <div className="ui-card stack" style={{ gap: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>月度定期结算单与封账</h2>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 'var(--text-caption)' }}>
                  Worker 跨月自动生成上月草稿结算单；确认各厂商官方实付金额无误后点击封账锁定，锁定后不可重算或修改。
                </p>
              </div>
              <div className="row usage-inline-controls" style={{ gap: 8 }}>
                <input
                  type="month"
                  className="ui-input"
                  aria-label="结算月份"
                  value={periodInput}
                  onChange={(e) => setPeriodInput(e.target.value)}
                />
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  disabled={genBusy}
                  onClick={() => void handleGenerateSettlement()}
                >
                  {genBusy ? '生成中…' : '生成 / 重算当期'}
                </button>
              </div>
            </div>

            {settlements.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>暂无月度结算单，请先选择月份点击生成。</p>
            ) : (
              <div className="stack" style={{ gap: 12 }}>
                {settlements.map((s) => (
                  <div key={s.id} className="ui-card-subtle stack" style={{ gap: 10 }}>
                    <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <div className="row" style={{ gap: 8 }}>
                        <strong className="mono" style={{ fontSize: 'var(--text-reading)' }}>{s.periodKey}</strong>
                        <span className={`ui-badge ${s.status === 'locked' ? 'badge-active' : 'badge-draft'}`}>
                          {s.status === 'locked' ? '已封账锁定' : '草稿待对账'}
                        </span>
                      </div>
                      <div className="row" style={{ gap: 8 }}>
                        <span className="secondary mono" style={{ fontSize: 'var(--text-caption)' }}>
                          平台：{formatMicro(s.summaryJson.totals.platformCnyMicro, 'CNY')} / {formatMicro(s.summaryJson.totals.platformUsdMicro, 'USD')}
                        </span>
                        {s.status !== 'locked' && (
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-primary"
                            onClick={() => void handleLockSettlement(s.periodKey)}
                          >
                            <Lock size={13} /> 封账锁定
                          </button>
                        )}
                      </div>
                    </div>

                    {s.reconciliationsJson.length === 0 ? (
                      <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                        当期无平台计费消耗记录。
                      </span>
                    ) : (
                      <div className="studio-table-wrap">
                        <table className="studio-table">
                          <thead>
                            <tr>
                              <th>厂商</th>
                              <th>币种</th>
                              <th>平台统计</th>
                              <th>官方实付</th>
                              <th>差额（官方 - 本地）</th>
                              <th>备注</th>
                              <th>操作</th>
                            </tr>
                          </thead>
                          <tbody>
                            {s.reconciliationsJson.map((r) => (
                              <tr key={`${r.vendor}-${r.currency}`}>
                                <td><strong>{r.vendor}</strong></td>
                                <td>{r.currency}</td>
                                <td className="mono">{formatMicro(r.localCostMicro, r.currency)}</td>
                                <td className="mono">{formatMicro(r.officialCostMicro, r.currency)}</td>
                                <td className="mono" style={{ color: r.diffMicro !== 0 ? 'var(--status-danger)' : undefined }}>
                                  {formatMicro(r.diffMicro, r.currency)}
                                </td>
                                <td className="muted">{r.note || '-'}</td>
                                <td>
                                  {s.status !== 'locked' ? (
                                    <button
                                      type="button"
                                      className="ui-btn ui-btn-sm"
                                      onClick={() =>
                                        setReconModal({
                                          periodKey: s.periodKey,
                                          vendor: r.vendor,
                                          currency: r.currency,
                                          localCostMicro: r.localCostMicro,
                                          officialInput: microToInput(r.officialCostMicro),
                                          note: r.note,
                                        })
                                      }
                                    >
                                      录入实付
                                    </button>
                                  ) : (
                                    <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>已锁定</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : subTab === 'prices' ? (
        <div className="stack-lg">
          <PricingWatchSection
            prices={prices}
            onOpenReprice={(draft) => setRepriceDraft(draft)}
            onDataChanged={loadAll}
            refreshSignal={watchRefresh}
          />
          <div className="ui-card stack" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>官方参考单价表</h2>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 'var(--text-caption)' }}>
                  当模型未填写自定义单价时自动套用此表；如需按官方生效时间修正已有流水，请点击行内「调价并修账」。
                </p>
              </div>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                onClick={() =>
                  setPriceModal({
                    vendor: 'deepseek',
                    modelPattern: '',
                    requestKind: 'chat',
                    currency: 'CNY',
                    inputPerMillion: '0',
                    outputPerMillion: '0',
                    cacheReadPerMillion: '',
                    perImage: '',
                    perSecond: '',
                    note: '',
                  })
                }
              >
                <Plus size={14} /> 新增参考价
              </button>
            </div>
            <div className="studio-table-wrap">
              <table className="studio-table">
                <thead>
                  <tr>
                    <th>厂商</th>
                    <th>模型 / 前缀通配</th>
                    <th>类型</th>
                    <th>币种</th>
                    <th>参考单价</th>
                    <th>说明</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pricesPaging.pagedItems.map((p) => (
                    <tr key={p.id}>
                      <td><strong>{p.vendor}</strong></td>
                      <td className="mono">{p.modelPattern}</td>
                      <td>{REQUEST_KIND_LABELS[p.requestKind] ?? p.requestKind}</td>
                      <td>{p.currency}</td>
                      <td className="mono">
                        {p.requestKind === 'image'
                          ? `${p.currency === 'CNY' ? '¥' : '$'}${p.pricingJson.perImage ?? 0} / 张`
                          : p.requestKind === 'video'
                            ? `${p.currency === 'CNY' ? '¥' : '$'}${p.pricingJson.perSecond ?? 0} / 秒`
                            : `入 ${p.pricingJson.inputPerMillion} · 出 ${p.pricingJson.outputPerMillion}${p.pricingJson.cacheReadPerMillion !== undefined && p.pricingJson.cacheReadPerMillion !== null ? ` · 缓 ${p.pricingJson.cacheReadPerMillion}` : ''}`}
                      </td>
                      <td className="muted">{p.note || '-'}</td>
                      <td>
                        <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm"
                            onClick={() => {
                              const nowLocal = new Date();
                              nowLocal.setMinutes(nowLocal.getMinutes() - nowLocal.getTimezoneOffset());
                              setRepriceDraft({
                                vendor: p.vendor,
                                modelPattern: p.modelPattern,
                                requestKind: p.requestKind,
                                currency: p.currency,
                                inputPerMillion: String(p.pricingJson.inputPerMillion ?? 0),
                                outputPerMillion: String(p.pricingJson.outputPerMillion ?? 0),
                                cacheReadPerMillion:
                                  p.pricingJson.cacheReadPerMillion !== null && p.pricingJson.cacheReadPerMillion !== undefined
                                    ? String(p.pricingJson.cacheReadPerMillion)
                                    : '',
                                perImage:
                                  p.pricingJson.perImage !== null && p.pricingJson.perImage !== undefined
                                    ? String(p.pricingJson.perImage)
                                    : '',
                                perSecond:
                                  p.pricingJson.perSecond !== null && p.pricingJson.perSecond !== undefined
                                    ? String(p.pricingJson.perSecond)
                                    : '',
                                effectiveFromLocal: nowLocal.toISOString().slice(0, 16),
                                note: '',
                              });
                            }}
                          >
                            调价并修账
                          </button>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            aria-label={`编辑 ${p.modelPattern}`}
                            onClick={() =>
                              setPriceModal({
                                vendor: p.vendor,
                                modelPattern: p.modelPattern,
                                requestKind: p.requestKind,
                                currency: p.currency,
                                inputPerMillion: String(p.pricingJson.inputPerMillion ?? 0),
                                outputPerMillion: String(p.pricingJson.outputPerMillion ?? 0),
                                cacheReadPerMillion:
                                  p.pricingJson.cacheReadPerMillion !== null && p.pricingJson.cacheReadPerMillion !== undefined
                                    ? String(p.pricingJson.cacheReadPerMillion)
                                    : '',
                                perImage:
                                  p.pricingJson.perImage !== null && p.pricingJson.perImage !== undefined
                                    ? String(p.pricingJson.perImage)
                                    : '',
                                perSecond:
                                  p.pricingJson.perSecond !== null && p.pricingJson.perSecond !== undefined
                                    ? String(p.pricingJson.perSecond)
                                    : '',
                                note: p.note,
                              })
                            }
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            aria-label={`删除 ${p.modelPattern}`}
                            onClick={() => void handleDeletePrice(p.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <AppPagination
                page={pricesPaging.page}
                pageSize={pricesPaging.pageSize}
                total={pricesPaging.total}
                onPageChange={pricesPaging.setPage}
                onPageSizeChange={pricesPaging.setPageSize}
              />
            </div>
          </div>
        </div>
      ) : budgets ? (
        <div className="stack-lg">
          <div className="ui-card stack" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>全平台默认月度限额（仅针对平台模型）</h2>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 'var(--text-caption)' }}>
                  超过硬上限时自动拦截平台模型调用（返回 429），绝不影响用户自带的个人 API Key。
                </p>
              </div>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                onClick={() =>
                  openBudgetModal('platform_default', 'global', '全平台默认月度限额', budgets.platformDefault)
                }
              >
                编辑默认限额
              </button>
            </div>
            <div className="grid-2" style={{ gap: 12 }}>
              <div className="ui-card-subtle">
                <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>人民币（CNY）月度规则</div>
                <div className="mono" style={{ marginTop: 6 }}>
                  预警：{budgets.platformDefault?.monthlyCnyWarnMicro != null ? formatMicro(budgets.platformDefault.monthlyCnyWarnMicro, 'CNY') : '未设置'}
                  {' · '}
                  硬上限：{budgets.platformDefault?.monthlyCnyCapMicro != null ? formatMicro(budgets.platformDefault.monthlyCnyCapMicro, 'CNY') : '不限'}
                </div>
              </div>
              <div className="ui-card-subtle">
                <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>美元（USD）月度规则</div>
                <div className="mono" style={{ marginTop: 6 }}>
                  预警：{budgets.platformDefault?.monthlyUsdWarnMicro != null ? formatMicro(budgets.platformDefault.monthlyUsdWarnMicro, 'USD') : '未设置'}
                  {' · '}
                  硬上限：{budgets.platformDefault?.monthlyUsdCapMicro != null ? formatMicro(budgets.platformDefault.monthlyUsdCapMicro, 'USD') : '不限'}
                </div>
              </div>
            </div>
          </div>

          <div className="ui-card stack" style={{ gap: 12 }}>
            <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>按用户覆盖限额与停用平台模型</h2>
            <div className="studio-table-wrap">
              <table className="studio-table">
                <thead>
                  <tr>
                    <th>用户</th>
                    <th>平台模型状态</th>
                    <th>CNY 月上限</th>
                    <th>USD 月上限</th>
                    <th>超限策略</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {budgetUsersPaging.pagedItems.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <strong>{u.displayName}</strong>
                        <div className="muted" style={{ fontSize: 11 }}>{u.email}</div>
                      </td>
                      <td>
                        {u.budget?.platformModelDisabled ? (
                          <span className="ui-badge badge-danger">已停用平台模型</span>
                        ) : (
                          <span className="ui-badge badge-active">正常可用</span>
                        )}
                      </td>
                      <td className="mono">
                        {u.budget?.monthlyCnyCapMicro != null
                          ? formatMicro(u.budget.monthlyCnyCapMicro, 'CNY')
                          : '跟随默认'}
                      </td>
                      <td className="mono">
                        {u.budget?.monthlyUsdCapMicro != null
                          ? formatMicro(u.budget.monthlyUsdCapMicro, 'USD')
                          : '跟随默认'}
                      </td>
                      <td>{u.budget ? (u.budget.blockOnCap ? '超限拦截' : '仅预警') : '跟随默认'}</td>
                      <td>
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm"
                          onClick={() =>
                            openBudgetModal('platform_user', u.id, `用户 · ${u.displayName}`, u.budget)
                          }
                        >
                          调整
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <AppPagination
                page={budgetUsersPaging.page}
                pageSize={budgetUsersPaging.pageSize}
                total={budgetUsersPaging.total}
                onPageChange={budgetUsersPaging.setPage}
                onPageSizeChange={budgetUsersPaging.setPageSize}
              />
            </div>
          </div>
        </div>
      ) : null}

      {/* Retrospective reprice modal (REQ-018) */}
      {repriceDraft && (
        <RepriceModal
          draft={repriceDraft}
          onChange={setRepriceDraft}
          onClose={() => setRepriceDraft(null)}
          onApplied={async () => {
            await loadAll();
            setWatchRefresh((v) => v + 1);
          }}
        />
      )}

      {/* Official reconciliation modal */}
      {reconModal && (
        <div className="modal-backdrop" onClick={() => setReconModal(null)} role="dialog" aria-modal="true" aria-label="录入官方实付金额">
          <form className="modal-panel modal-sm" onSubmit={handleSaveRecon} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-reading)' }}>
                对账 · {reconModal.periodKey} · {reconModal.vendor}（{reconModal.currency}）
              </h2>
              <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="关闭" onClick={() => setReconModal(null)}>
                <X size={16} />
              </button>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>
              当前平台统计：{formatMicro(reconModal.localCostMicro, reconModal.currency)}
            </p>
            <label className="ui-label">
              官方控制台实付金额（{reconModal.currency === 'CNY' ? '元' : 'USD'}）
              <input
                className="ui-input mono"
                type="number"
                step="0.0001"
                min="0"
                required
                value={reconModal.officialInput}
                onChange={(e) => setReconModal({ ...reconModal, officialInput: e.target.value })}
              />
            </label>
            <label className="ui-label">
              核对备注（可选）
              <input
                className="ui-input"
                placeholder="例如：阿里云 12 月百炼账单含赠金抵扣"
                value={reconModal.note}
                onChange={(e) => setReconModal({ ...reconModal, note: e.target.value })}
              />
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setReconModal(null)}>取消</button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary">保存对账</button>
            </div>
          </form>
        </div>
      )}

      {/* Reference price modal */}
      {priceModal && (
        <div className="modal-backdrop" onClick={() => setPriceModal(null)} role="dialog" aria-modal="true" aria-label="编辑官方参考单价">
          <form className="modal-panel modal-sm" onSubmit={handleSavePrice} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-reading)' }}>维护官方参考单价</h2>
              <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="关闭" onClick={() => setPriceModal(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="grid-2" style={{ gap: 10 }}>
              <label className="ui-label">
                厂商
                <AppSelect
                  value={priceModal.vendor}
                  onChange={(v) => setPriceModal({ ...priceModal, vendor: v as ModelVendor })}
                  options={[
                    { value: 'deepseek', label: 'deepseek' },
                    { value: 'qwen', label: 'qwen' },
                    { value: 'openai', label: 'openai' },
                    { value: 'kimi', label: 'kimi' },
                    { value: 'minimax', label: 'minimax' },
                    { value: 'anthropic', label: 'anthropic' },
                    { value: 'gemini', label: 'gemini' },
                    { value: 'custom', label: 'custom' },
                  ]}
                />
              </label>
              <label className="ui-label">
                计费类型
                <AppSelect
                  value={priceModal.requestKind}
                  onChange={(v) => setPriceModal({ ...priceModal, requestKind: v as 'chat' | 'image' | 'video' | 'audio' })}
                  options={[
                    { value: 'chat', label: '文本（每百万 Token）' },
                    { value: 'image', label: '图片（每张）' },
                    { value: 'video', label: '视频（每秒）' },
                    { value: 'audio', label: '语音' },
                  ]}
                />
              </label>
            </div>
            <div className="grid-2" style={{ gap: 10 }}>
              <label className="ui-label">
                模型 ID / 通配前缀
                <input
                  className="ui-input mono"
                  required
                  placeholder="例如 qwen-image-*"
                  value={priceModal.modelPattern}
                  onChange={(e) => setPriceModal({ ...priceModal, modelPattern: e.target.value })}
                />
              </label>
              <label className="ui-label">
                币种
                <AppSelect
                  value={priceModal.currency}
                  onChange={(v) => setPriceModal({ ...priceModal, currency: v as ModelPricingCurrency })}
                  options={[
                    { value: 'CNY', label: 'CNY（人民币）' },
                    { value: 'USD', label: 'USD（美元）' },
                  ]}
                />
              </label>
            </div>
            {priceModal.requestKind === 'image' ? (
              <label className="ui-label">
                每张图片单价
                <input
                  className="ui-input mono"
                  type="number"
                  step="0.0001"
                  min="0"
                  required
                  value={priceModal.perImage}
                  onChange={(e) => setPriceModal({ ...priceModal, perImage: e.target.value })}
                />
              </label>
            ) : priceModal.requestKind === 'video' ? (
              <label className="ui-label">
                每秒视频单价
                <input
                  className="ui-input mono"
                  type="number"
                  step="0.0001"
                  min="0"
                  required
                  value={priceModal.perSecond}
                  onChange={(e) => setPriceModal({ ...priceModal, perSecond: e.target.value })}
                />
              </label>
            ) : (
              <div className="grid-2" style={{ gap: 10 }}>
                <label className="ui-label">
                  输入（/百万 Token）
                  <input
                    className="ui-input mono"
                    type="number"
                    step="0.0001"
                    min="0"
                    required
                    value={priceModal.inputPerMillion}
                    onChange={(e) => setPriceModal({ ...priceModal, inputPerMillion: e.target.value })}
                  />
                </label>
                <label className="ui-label">
                  输出（/百万 Token）
                  <input
                    className="ui-input mono"
                    type="number"
                    step="0.0001"
                    min="0"
                    required
                    value={priceModal.outputPerMillion}
                    onChange={(e) => setPriceModal({ ...priceModal, outputPerMillion: e.target.value })}
                  />
                </label>
                <label className="ui-label">
                  缓存命中（可选）
                  <input
                    className="ui-input mono"
                    type="number"
                    step="0.0001"
                    min="0"
                    value={priceModal.cacheReadPerMillion}
                    onChange={(e) => setPriceModal({ ...priceModal, cacheReadPerMillion: e.target.value })}
                  />
                </label>
              </div>
            )}
            <label className="ui-label">
              说明（可选）
              <input
                className="ui-input"
                value={priceModal.note}
                onChange={(e) => setPriceModal({ ...priceModal, note: e.target.value })}
              />
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setPriceModal(null)}>取消</button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary">保存参考价</button>
            </div>
          </form>
        </div>
      )}

      {/* Platform budget modal */}
      {budgetModal && (
        <div className="modal-backdrop" onClick={() => setBudgetModal(null)} role="dialog" aria-modal="true" aria-label="设置平台预算限额">
          <form className="modal-panel modal-sm" onSubmit={handleSaveBudget} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-reading)' }}>{budgetModal.label}</h2>
              <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="关闭" onClick={() => setBudgetModal(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="alert-box" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <AlertTriangle size={15} />
              <span style={{ fontSize: 'var(--text-caption)' }}>
                仅作用于「平台模型」，留空表示不设限，绝不拦截用户个人自带 API Key。
              </span>
            </div>
            <div className="grid-2" style={{ gap: 10 }}>
              <label className="ui-label">
                人民币月预警线（¥）
                <input className="ui-input mono" type="number" step="0.01" min="0" placeholder="留空不限" value={budgetModal.cnyWarn} onChange={(e) => setBudgetModal({ ...budgetModal, cnyWarn: e.target.value })} />
              </label>
              <label className="ui-label">
                人民币月硬上限（¥）
                <input className="ui-input mono" type="number" step="0.01" min="0" placeholder="留空不限" value={budgetModal.cnyCap} onChange={(e) => setBudgetModal({ ...budgetModal, cnyCap: e.target.value })} />
              </label>
              <label className="ui-label">
                美元月预警线（$）
                <input className="ui-input mono" type="number" step="0.01" min="0" placeholder="留空不限" value={budgetModal.usdWarn} onChange={(e) => setBudgetModal({ ...budgetModal, usdWarn: e.target.value })} />
              </label>
              <label className="ui-label">
                美元月硬上限（$）
                <input className="ui-input mono" type="number" step="0.01" min="0" placeholder="留空不限" value={budgetModal.usdCap} onChange={(e) => setBudgetModal({ ...budgetModal, usdCap: e.target.value })} />
              </label>
            </div>
            <AppCheckbox
              size="sm"
              checked={budgetModal.blockOnCap}
              onChange={(checked) => setBudgetModal({ ...budgetModal, blockOnCap: checked })}
              label="达到硬上限时拦截新平台模型调用（返回 429）"
              style={{ fontSize: 'var(--text-caption)' }}
            />
            {budgetModal.scopeType === 'platform_user' && (
              <AppCheckbox
                size="sm"
                checked={budgetModal.platformModelDisabled}
                onChange={(checked) => setBudgetModal({ ...budgetModal, platformModelDisabled: checked })}
                label="停用该用户的平台模型使用权（不影响个人自带 Key）"
                style={{ fontSize: 'var(--text-caption)', color: 'var(--status-danger)' }}
              />
            )}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setBudgetModal(null)}>取消</button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary">保存限额</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
