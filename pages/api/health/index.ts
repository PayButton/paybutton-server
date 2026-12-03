import { NextApiRequest, NextApiResponse } from 'next'
import { getHealthReport } from 'services/healthService'

// Public and unauthenticated, for uptime monitors: 200 when every check passes,
// 503 otherwise, with a per-dependency breakdown in the body.
export default async (req: NextApiRequest, res: NextApiResponse): Promise<void> => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD')
    res.status(405).json({ statusCode: 405, message: 'method not allowed' })
    return
  }
  res.setHeader('Cache-Control', 'no-store')
  try {
    const report = await getHealthReport()
    res.status(report.status === 'ok' ? 200 : 503).json(report)
  } catch (err: any) {
    console.error(`[HEALTH] failed to build health report: ${err?.message as string}`)
    res.status(503).json({ status: 'down', checkedAt: Date.now() })
  }
}
