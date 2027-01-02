import { ArrowRight } from 'lucide-react';
import { useNavigate } from 'react-router';
import type { OperatingStaffWorkforceProfile } from '../../../api/client';
import { DetailDrawer } from '../../../components/DetailDrawer';
import { Button, Feedback, Metric, Status } from '../../../design-system';

const ROLE_TITLES: Record<string, { name: string; desc: string }> = {
  coordinator: { name: '总控助手', desc: '负责自主编排任务、派单协调与综合汇报' },
  role_a01: { name: 'A01 总经理', desc: '负责跨轮经营复盘、策略取舍与全局汇总' },
  role_a02: { name: 'A02 战略研究', desc: '负责用户痛点、竞品与市场趋势调研' },
  role_a03: { name: 'A03 财务分析', desc: '负责预算管控与投入产出核算' },
  role_a04: { name: 'A04 创意内容', desc: '负责图文文案、长文与视觉卡片创作' },
  role_a05: { name: 'A05 增长渠道', desc: '负责渠道数据追踪、排期与分发复盘' },
  role_a06: { name: 'A06 商务拓展', desc: '负责线索跟进与对外合作对接' },
  role_a07: { name: 'A07 产品营销', desc: '负责真实产品体验核验与卖点梳理' },
  role_a08: { name: 'A08 客户成功', desc: '负责用户反馈沉淀与留存跟进' },
  role_a09: { name: 'A09 独立审查', desc: '负责红线质检、合规审查与争议仲裁' },
};

export function OperatingStaffProfileDrawer({
  open,
  enterpriseId,
  profile,
  onClose,
}: {
  open: boolean;
  enterpriseId: string;
  profile: OperatingStaffWorkforceProfile | null;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const meta = profile ? ROLE_TITLES[profile.roleKey] ?? { name: profile.roleKey, desc: '专业岗位' } : null;

  return (
    <DetailDrawer
      open={open && Boolean(profile)}
      title={meta ? `${meta.name} · 岗位档案` : '岗位档案'}
      subtitle={meta?.desc}
      onClose={onClose}
    >
      {profile && (
        <div className="df-ui df-stack">
          <Metric
            title="历史节点交付率"
            actual={profile.completedNodes}
            target={profile.totalNodes > 0 ? profile.totalNodes : null}
            unit="步"
            source="基于本企业真实执行节点统计"
          />

          <div className="df-panel-subtle">
            <dl className="df-facts">
              <div>
                <dt>在途状态</dt>
                <dd>
                  执行中 {profile.runningNodes} · 异常 {profile.failedNodes}
                </dd>
              </div>
              <div>
                <dt>A09 质检</dt>
                <dd>
                  {profile.qaReviewCount > 0
                    ? `共审查 ${profile.qaReviewCount} 次 · 通过 ${profile.qaApprovedCount} 次`
                    : '暂无样本'}
                </dd>
              </div>
              <div>
                <dt>平均质检分</dt>
                <dd>
                  {profile.avgQaScore !== null ? `${profile.avgQaScore} 分` : '暂无样本'}
                </dd>
              </div>
              <div>
                <dt>有效经验</dt>
                <dd>{profile.approvedMemoryCount} 条已审核记忆</dd>
              </div>
              <div>
                <dt>已启用技能</dt>
                <dd>{profile.enabledSkillsCount} 项</dd>
              </div>
            </dl>
          </div>

          <div className="df-stack" style={{ gap: 8 }}>
            <strong style={{ fontSize: 'var(--text-support)' }}>已挂载专业能力包</strong>
            {profile.capabilityPacks.length === 0 ? (
              <Feedback state="empty" title="该岗位暂未配置独立能力包">
                <span className="df-caption">直接沿用该岗位已启用的官方与自定义技能。</span>
              </Feedback>
            ) : (
              profile.capabilityPacks.map((pack) => (
                <div
                  key={pack.capabilityId}
                  className="df-panel-subtle df-row"
                  style={{ padding: '10px 12px' }}
                >
                  <div>
                    <strong style={{ fontSize: 'var(--text-support)', display: 'block' }}>
                      {pack.name}
                    </strong>
                    <span className="df-caption">
                      {pack.capabilityId} · 策略 R{pack.revision}
                    </span>
                  </div>
                  <Status kind={pack.enabled ? 'result' : 'brief'}>
                    {pack.enabled ? '已启用' : '已停用'}
                  </Status>
                </div>
              ))
            )}
          </div>

          <p className="df-caption">
            仅展示真实执行记录与审核样本，绝不虚构等级、经验值或评分。
          </p>

          <div className="df-inline">
            <Button
              variant="secondary"
              onClick={() => {
                onClose();
                navigate(`/app/c/${enterpriseId}/governance-hub`);
              }}
            >
              前往团队治理配置 <ArrowRight size={13} />
            </Button>
          </div>
        </div>
      )}
    </DetailDrawer>
  );
}
