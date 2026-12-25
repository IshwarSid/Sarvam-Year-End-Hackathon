export function getHealth(_req, res) {
  res.status(200).json({
    status: 'ok',
    service: 'noticediff-ai-server',
    timestamp: new Date().toISOString(),
  });
}
