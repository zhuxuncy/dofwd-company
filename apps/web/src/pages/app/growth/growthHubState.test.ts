import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mapCampaignToCreatorPlatform,
  resolveGrowthHubView,
} from './growthHubState.ts';

test('owner resolves default and explicit legacy tab params', () => {
  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'publish',
      requestedTab: null,
      canPublish: true,
      canViewChannels: true,
      canViewAnalytics: true,
    }),
    { tab: 'publish', insightsSubView: 'marketing', tabQueryParam: 'publish' },
  );

  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'channels',
      requestedTab: null,
      canPublish: true,
      canViewChannels: true,
      canViewAnalytics: true,
    }),
    { tab: 'channels', insightsSubView: 'marketing', tabQueryParam: 'channels' },
  );

  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'publish',
      requestedTab: 'campaigns',
      canPublish: true,
      canViewChannels: true,
      canViewAnalytics: true,
    }),
    { tab: 'publish', insightsSubView: 'marketing', tabQueryParam: 'publish' },
  );

  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'channels',
      requestedTab: 'marketing',
      canPublish: true,
      canViewChannels: true,
      canViewAnalytics: true,
    }),
    { tab: 'insights', insightsSubView: 'marketing', tabQueryParam: 'marketing' },
  );

  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'channels',
      requestedTab: 'cost',
      canPublish: true,
      canViewChannels: true,
      canViewAnalytics: true,
    }),
    { tab: 'insights', insightsSubView: 'cost', tabQueryParam: 'cost' },
  );

  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'publish',
      requestedTab: 'product',
      canPublish: true,
      canViewChannels: true,
      canViewAnalytics: true,
    }),
    { tab: 'insights', insightsSubView: 'product', tabQueryParam: 'product' },
  );
});

test('channel_ops and finance_readonly never land on unauthorized publish tab', () => {
  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'publish',
      requestedTab: null,
      canPublish: false,
      canViewChannels: true,
      canViewAnalytics: true,
    }),
    { tab: 'channels', insightsSubView: 'marketing', tabQueryParam: 'channels' },
  );

  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'publish',
      requestedTab: 'publish',
      canPublish: false,
      canViewChannels: false,
      canViewAnalytics: true,
    }),
    { tab: 'insights', insightsSubView: 'marketing', tabQueryParam: 'marketing' },
  );

  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'channels',
      requestedTab: 'cost',
      canPublish: false,
      canViewChannels: true,
      canViewAnalytics: true,
    }),
    { tab: 'insights', insightsSubView: 'cost', tabQueryParam: 'cost' },
  );
});

test('operator and reviewer preserve publish default and degrade unauthorized tabs', () => {
  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'publish',
      requestedTab: 'channels',
      canPublish: true,
      canViewChannels: false,
      canViewAnalytics: false,
    }),
    { tab: 'publish', insightsSubView: 'marketing', tabQueryParam: 'publish' },
  );

  assert.deepEqual(
    resolveGrowthHubView({
      routeDefaultTab: 'channels',
      requestedTab: null,
      canPublish: true,
      canViewChannels: false,
      canViewAnalytics: true,
    }),
    { tab: 'insights', insightsSubView: 'marketing', tabQueryParam: 'marketing' },
  );
});

test('mapCampaignToCreatorPlatform maps known platforms and returns null for landing pages', () => {
  assert.equal(mapCampaignToCreatorPlatform('xiaohongshu', 'xiaohongshu'), 'xiaohongshu');
  assert.equal(mapCampaignToCreatorPlatform('short_video', 'douyin'), 'douyin');
  assert.equal(mapCampaignToCreatorPlatform('wechat_article', 'wechat'), 'wechat_oa');
  assert.equal(mapCampaignToCreatorPlatform('short_post', 'social'), 'x');
  assert.equal(mapCampaignToCreatorPlatform('short_video', 'bilibili'), 'bilibili');
  assert.equal(mapCampaignToCreatorPlatform('landing_page', 'landing'), null);
  assert.equal(mapCampaignToCreatorPlatform('zhihu', 'zhihu'), null);
});
