import { get } from '@vercel/blob';
import { Readable } from 'node:stream';

function allowedHost(req) {
  const host = req.headers.host || '';
  return host === 'revelere-studio.vercel.app' || /^revelere-studio-[a-z0-9-]+-revelere\.vercel\.app$/.test(host) || host === 'revelere-studio-revelere.vercel.app';
}

export default async function handler(req, res) {
  if (!allowedHost(req)) return res.status(404).end();
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).end(); }
  const token = process.env.STUDIO_V2_PRIVATE_BLOB_TOKEN;
  const pathname = req.query?.path;
  if (!token) return res.status(503).end();
  if (typeof pathname !== 'string' || !pathname.startsWith('studio-v2/images/')) return res.status(400).end();

  try {
    const blob = await get(pathname, { access: 'private', token });
    if (!blob || blob.statusCode !== 200) return res.status(404).end();
    res.statusCode = 200;
    res.setHeader('Content-Type', blob.blob.contentType || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return Readable.fromWeb(blob.stream).pipe(res);
  } catch (error) {
    console.error('Studio image read failed:', error);
    return res.status(500).end();
  }
}
