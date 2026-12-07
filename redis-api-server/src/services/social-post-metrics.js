const YOUTUBE_BASE = 'https://www.googleapis.com/youtube/v3/';

function requestError(status, message) {
  return Object.assign(new Error(message), { status });
}

function count(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (!/^\d+$/.test(String(value))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

async function getYouTubePostMetrics(user, options, dependencies = {}) {
  const videoId = typeof options?.videoId === 'string' ? options.videoId.trim() : '';
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    throw requestError(400, 'A YouTube video ID is required');
  }
  const { startDate, endDate } = options || {};
  const withReport = startDate !== undefined || endDate !== undefined;
  if (withReport) {
    const valid = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
      Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
    if (!valid(startDate) || !valid(endDate) || startDate > endDate || Date.parse(endDate) - Date.parse(startDate) >= 366 * 86400000) {
      throw requestError(400, 'Provide a valid inclusive startDate and endDate within 366 days');
    }
  }
  const getCredential = dependencies.getCredential || require('./social-auth').getPostingCredential;
  const fetcher = dependencies.fetcher || global.fetch;
  const credential = await getCredential('google', user);
  if (!credential?.token?.access_token) throw requestError(409, 'Connect the owning YouTube channel first');

  async function get(resource, params) {
    const endpoint = new URL(resource, YOUTUBE_BASE);
    endpoint.search = new URLSearchParams(params).toString();
    try {
      const response = await fetcher(endpoint, {
        headers: { Authorization: 'Bearer ' + credential.token.access_token },
        signal: AbortSignal.timeout(5000)
      });
      if (response.status === 401 || response.status === 403) {
        throw requestError(409, 'YouTube channel access or API permissions need attention');
      }
      if (!response.ok) throw requestError(502, 'YouTube metrics are temporarily unavailable');
      return await response.json();
    } catch (error) {
      if (error?.status === 409) throw error;
      throw requestError(502, 'YouTube metrics are temporarily unavailable');
    }
  }

  const ownership = await get('channels', { part: 'id', mine: 'true', maxResults: '50' });
  const channelIds = new Set((ownership?.items || []).map(({ id }) => id).filter(Boolean));
  if (!channelIds.size) throw requestError(409, 'Connect the owning YouTube channel first');
  const result = await get('videos', { part: 'snippet,statistics', id: videoId });
  const video = result?.items?.find((item) => item.id === videoId && channelIds.has(item.snippet?.channelId));
  if (!video) throw requestError(404, 'Video not found on the connected YouTube channel');

  return {
    ...(withReport ? { dailyReport: await get('https://youtubeanalytics.googleapis.com/v2/reports', {
      ids: 'channel==MINE', filters: 'video==' + videoId, dimensions: 'day', startDate, endDate,
      metrics: 'views,engagedViews,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,dislikes,comments,shares,videosAddedToPlaylists,videosRemovedFromPlaylists,subscribersGained,subscribersLost',
      sort: 'day'
    }), reportPeriod: { startDate, endDate }, reportSource: 'youtube-analytics-api' } : {}),
    platform: 'youtube',
    providerPostId: videoId,
    publishedAt: video.snippet?.publishedAt || null,
    collectedAt: new Date().toISOString(),
    source: 'youtube-data-api',
    period: 'lifetime',
    metrics: {
      views: count(video.statistics?.viewCount),
      likes: count(video.statistics?.likeCount),
      comments: count(video.statistics?.commentCount),
      thumbnailImpressions: null,
      thumbnailCtr: null,
      outboundClicks: null
    }
  };
}

async function getTikTokPostMetrics(user, options, dependencies = {}) {
  const videoId = typeof options?.videoId === 'string' ? options.videoId.trim() : '';
  if (!/^\d{10,25}$/.test(videoId)) throw requestError(400, 'A published TikTok video ID is required');
  const getCredential = dependencies.getCredential || require('./social-auth').getPostingCredential;
  const fetcher = dependencies.fetcher || global.fetch;
  const credential = await getCredential('tiktok', user);
  if (!credential?.token?.access_token || !String(credential.scope || '').split(/[\s,]+/).includes('video.list')) {
    throw requestError(409, 'The TikTok connection needs video.list permission for analytics');
  }
  const endpoint = new URL('https://open.tiktokapis.com/v2/video/query/');
  endpoint.searchParams.set('fields', 'id,create_time,view_count,like_count,comment_count,share_count');
  let result;
  try {
    const response = await fetcher(endpoint, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + credential.token.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters: { video_ids: [videoId] } }),
      signal: AbortSignal.timeout(5000)
    });
    if (response.status === 401 || response.status === 403) {
      throw requestError(409, 'TikTok channel access or API permissions need attention');
    }
    if (!response.ok) throw requestError(502, 'TikTok metrics are temporarily unavailable');
    result = await response.json();
    if (result?.error?.code !== 'ok') throw requestError(502, 'TikTok metrics are temporarily unavailable');
  } catch (error) {
    if (error?.status === 409) throw error;
    throw requestError(502, 'TikTok metrics are temporarily unavailable');
  }
  // The provider only returns videos belonging to the authorized user.
  const video = result?.data?.videos?.find((item) => item.id === videoId);
  if (!video) throw requestError(404, 'Video not found on the connected TikTok account');
  const published = new Date(Number(video.create_time) * 1000);
  return {
    platform: 'tiktok',
    providerPostId: videoId,
    publishedAt: video.create_time && !Number.isNaN(published.getTime()) ? published.toISOString() : null,
    collectedAt: new Date().toISOString(),
    source: 'tiktok-display-api',
    period: 'lifetime',
    metrics: {
      views: count(video.view_count), likes: count(video.like_count),
      comments: count(video.comment_count), shares: count(video.share_count),
      thumbnailImpressions: null, thumbnailCtr: null, outboundClicks: null
    }
  };
}

async function getTikTokAccountMetrics(user, dependencies = {}) {
  const getCredential = dependencies.getCredential || require('./social-auth').getPostingCredential;
  const fetcher = dependencies.fetcher || global.fetch;
  const credential = await getCredential('tiktok', user);
  if (!credential?.token?.access_token || !String(credential.scope || '').split(/[\s,]+/).includes('user.info.stats')) {
    throw requestError(409, 'The TikTok connection needs user.info.stats for account analytics');
  }
  const endpoint = new URL('https://open.tiktokapis.com/v2/user/info/');
  endpoint.searchParams.set('fields', 'open_id,follower_count,following_count,likes_count,video_count');
  let profile;
  try {
    const response = await fetcher(endpoint, {
      headers: { Authorization: 'Bearer ' + credential.token.access_token },
      signal: AbortSignal.timeout(5000)
    });
    if (response.status === 429) throw requestError(429, 'TikTok account analytics rate limit reached');
    if (response.status === 401 || response.status === 403) throw requestError(409, 'TikTok account access needs attention');
    if (!response.ok) throw new Error('Provider failure');
    const payload = await response.json();
    if (payload.error?.code !== 'ok' || !payload.data?.user?.open_id) throw new Error('Invalid provider response');
    profile = payload.data.user;
  } catch (error) {
    if ([409, 429].includes(error.status)) throw error;
    throw requestError(502, 'TikTok account analytics temporarily unavailable');
  }
  const accountId = credential.token.open_id || credential.accountId;
  if (!accountId || profile.open_id !== accountId) throw requestError(409, 'TikTok account identity does not match');
  return {
    platform: 'tiktok', source: 'tiktok-display-api', period: 'lifetime',
    collectedAt: new Date().toISOString(),
    metrics: { followers: count(profile.follower_count), following: count(profile.following_count),
      likes: count(profile.likes_count), videos: count(profile.video_count) }
  };
}

module.exports = { getYouTubePostMetrics, getTikTokPostMetrics, getTikTokAccountMetrics };
