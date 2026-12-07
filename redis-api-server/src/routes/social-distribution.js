const express = require('express');
const requireAuth = require('../middleware/requireAuth');
const socialDistribution = require('../services/social-distribution');
const socialPostMetrics = require('../services/social-post-metrics');

const router = express.Router();

function asyncRoute(handler) {
  return (req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      res.status(err.status || 500).json({
        error: err?.message || 'Social distribution request failed',
        ...(err?.details ? { details: err.details } : {})
      });
    });
  };
}

router.use((req, res, next) => requireAuth(req, res, next));

router.use('/metrics', (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  const owner = process.env.SOCIAL_ANALYTICS_OWNER_SUB;
  if (process.env.DISABLE_AUTH === 'true' || !owner || req.user?.sub !== owner) return res.sendStatus(403);
  return next();
});

router.get('/metrics/youtube/:videoId', asyncRoute(async (req, res) => {
  const snapshot = await socialPostMetrics.getYouTubePostMetrics(req.user, { videoId: req.params.videoId, startDate: req.query.startDate, endDate: req.query.endDate });
  res.json(snapshot);
}));

router.get('/metrics/tiktok/account', asyncRoute(async (req, res) => {
  res.json(await socialPostMetrics.getTikTokAccountMetrics(req.user));
}));

router.get('/metrics/tiktok/:videoId', asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const snapshot = await socialPostMetrics.getTikTokPostMetrics(req.user, { videoId: req.params.videoId });
  res.json(snapshot);
}));

router.get('/settings', asyncRoute(async (req, res) => {
  const settings = await socialDistribution.getSettings(req.user);
  res.json(settings);
}));

router.put('/settings', asyncRoute(async (req, res) => {
  const settings = await socialDistribution.saveSettings(req.user, req.body || {});
  res.json(settings);
}));

router.get('/deliveries', asyncRoute(async (req, res) => {
  const result = await socialDistribution.listDeliveries(req.user, {
    limit: req.query?.limit
  });
  res.json(result);
}));

router.post('/deliveries/:deliveryId/send', asyncRoute(async (req, res) => {
  const delivery = await socialDistribution.sendDeliveryForUser(req.user, req.params.deliveryId, {
    force: req.body?.force !== false
  });
  res.json({ delivery });
}));

router.delete('/deliveries/:deliveryId', asyncRoute(async (req, res) => {
  const result = await socialDistribution.deleteDeliveryForUser(req.user, req.params.deliveryId);
  res.json(result);
}));

module.exports = router;
