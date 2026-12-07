const test = require('node:test');
const assert = require('node:assert/strict');
const { getYouTubePostMetrics } = require('../src/services/social-post-metrics');

const user = { sub: 'fixture-owner' };
const videoId = 'abcdefghijk';
const getCredential = async (platform, candidate) => {
  assert.equal(platform, 'google');
  assert.equal(candidate, user);
  return { token: { access_token: 'fixture-only' } };
};
function provideFixture(video, channels = [{ id: 'my-channel' }]) {
  return async (url, options) => {
    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(options.headers.Authorization, 'Bearer fixture-only');
    assert.ok(!url.toString().includes('fixture-only'));
    if (url.pathname.endsWith('/channels')) {
      assert.equal(url.searchParams.get('mine'), 'true');
      return { ok: true, json: async () => ({ items: channels }) };
    }
    assert.equal(url.searchParams.get('id'), videoId);
    return { ok: true, json: async () => ({ items: [video] }) };
  };
}

test('collects an owned post while keeping unavailable CTR distinct from zero', async () => {
  const fetcher = provideFixture({
    id: videoId, snippet: { channelId: 'my-channel', publishedAt: '2026-12-05T10:20:30Z' },
    statistics: { viewCount: '1234', likeCount: '0' }
  });
  const result = await getYouTubePostMetrics(user, { videoId }, { getCredential, fetcher });
  assert.deepEqual(result.metrics, {
    views: 1234, likes: 0, comments: null, thumbnailImpressions: null,
    thumbnailCtr: null, outboundClicks: null
  });
  assert.equal(result.period, 'lifetime');
  assert.ok(!JSON.stringify(result).includes('fixture-only'));
});

test('rejects a video from a different channel and invalid IDs', async () => {
  const fetcher = provideFixture({ id: videoId, snippet: { channelId: 'different-channel' } });
  await assert.rejects(getYouTubePostMetrics(user, { videoId }, { getCredential, fetcher }), { status: 404 });
  await assert.rejects(getYouTubePostMetrics(user, { videoId: 'https://example.org' }, {
    getCredential: async () => assert.fail('Invalid ID must not access credentials')
  }), { status: 400 });
});

test('provider permission errors do not disclose credentials or response contents', async () => {
  await assert.rejects(getYouTubePostMetrics(user, { videoId }, {
    getCredential, fetcher: async () => ({ status: 403, json: async () => assert.fail('do not consume error body') })
  }), { status: 409, message: 'YouTube channel access or API permissions need attention' });
});

test('TikTok reads an owned video by string ID and requires the analytics scope', async () => {
  const { getTikTokPostMetrics } = require('../src/services/social-post-metrics');
  const videoId = '7040000000000000001';
  const getCredential = async (platform) => {
    assert.equal(platform, 'tiktok');
    return { scope: 'user.info.basic,video.list', token: { access_token: 'fixture-tiktok-token' } };
  };
  const fetcher = async (endpoint, options) => {
    assert.equal(endpoint.origin, 'https://open.tiktokapis.com');
    assert.equal(endpoint.pathname, '/v2/video/query/');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), { filters: { video_ids: [videoId] } });
    assert.equal(options.headers.Authorization, 'Bearer fixture-tiktok-token');
    return { ok: true, json: async () => ({
      error: { code: 'ok' }, data: { videos: [{ id: videoId, like_count: 0, view_count: 12, share_count: 3 }] }
    }) };
  };
  const snapshot = await getTikTokPostMetrics(user, { videoId }, { getCredential, fetcher });
  assert.equal(snapshot.providerPostId, videoId);
  assert.deepEqual(snapshot.metrics, {
    views: 12, likes: 0, comments: null, shares: 3, thumbnailImpressions: null,
    thumbnailCtr: null, outboundClicks: null
  });
  await assert.rejects(getTikTokPostMetrics(user, { videoId }, {
    getCredential: async () => ({ scope: 'video.publish', token: { access_token: 'fixture-only' } }),
    fetcher: async () => assert.fail('Never call the provider without read scope')
  }), { status: 409 });
  await assert.rejects(getTikTokPostMetrics(user, { videoId: 'v_pub_url~fixture' }, {
    getCredential: async () => assert.fail('Content Posting publish ID is not a video ID')
  }), { status: 400 });
});

test('requires both dates before accessing an owner credential', async () => {
  await assert.rejects(getYouTubePostMetrics(user, { videoId, startDate: '2026-02-30' }, {
    getCredential: async () => assert.fail('Invalid dates must fail locally')
  }), { status: 400 });
});

test('reads a daily report only after checking the channel and video', async () => {
  const endpoints = [];
  const fetcher = async (url, options) => {
    endpoints.push(url.pathname);
    if (url.hostname === 'youtubeanalytics.googleapis.com') {
      assert.equal(url.searchParams.get('filters'), 'video==' + videoId);
      assert.equal(url.searchParams.get('ids'), 'channel==MINE');
      return { ok: true, json: async () => ({ rows: [] }) };
    }
    return provideFixture({ id: videoId, snippet: { channelId: 'my-channel' } })(url, options);
  };
  const result = await getYouTubePostMetrics(user, { videoId, startDate: '2026-12-01', endDate: '2026-12-02' }, { getCredential, fetcher });
  assert.deepEqual(endpoints, ['/youtube/v3/channels', '/youtube/v3/videos', '/v2/reports']);
  assert.deepEqual(result.dailyReport.rows, []);
});

test('account counters bind to the TikTok open_id and preserve missing values', async () => {
  const { getTikTokAccountMetrics } = require('../src/services/social-post-metrics');
  const fixture = {
    getCredential: async () => ({ scope: 'user.info.basic,user.info.stats', token: { access_token: 'fixture', open_id: 'account' } }),
    fetcher: async () => ({ ok: true, json: async () => ({ error: { code: 'ok' }, data: { user: { open_id: 'account', follower_count: 0 } } }) })
  };
  assert.deepEqual((await getTikTokAccountMetrics(user, fixture)).metrics, { followers: 0, following: null, likes: null, videos: null });
  await assert.rejects(getTikTokAccountMetrics(user, { ...fixture, getCredential: async () => ({
    scope: 'user.info.stats', token: { access_token: 'fixture', open_id: 'another-account' }
  }) }), { status: 409 });
});
