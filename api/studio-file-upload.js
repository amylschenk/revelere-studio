import { put } from '@vercel/blob';
import { randomUUID } from 'node:crypto';

export const config = { api: { bodyParser: { sizeLimit: '30mb' } } };

function allowedHost(req) {
  const host = req.headers.host || '';
  return host === 'revelere-studio.vercel.app' || /^revelere-studio-[a-z0-9-]+-revelere\.vercel\.app$/.test(host) || host === 'revelere-studio-revelere.vercel.app';
}

export default async function handler(req, res) {
  if (!allowedHost(req)) return res.status(404).end();
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).end(); }
  const token = process.env.STUDIO_V2_PRIVATE_BLOB_TOKEN;
  if (!token) return res.status(503).json({ error: 'Private Studio image storage is not configured.' });

  const dataUrl = req.body?.dataUrl;
  const match = typeof dataUrl === 'string' && dataUrl.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return res.status(400).json({ error: 'Expected a supported image data URL.' });

  try {
    const mime = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 20 * 1024 * 1024) return res.status(413).json({ error: 'Image exceeds 20 MB.' });
    const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[mime];
    const pathname = `studio-v2/images/${Date.now().toString(36)}-${randomUUID()}.${extension}`;
    await put(pathname, buffer, { access: 'private', token, contentType: mime, addRandomSuffix: false });
    const host = req.headers.host === 'revelere-studio.vercel.app' ? 'revelere-studio.vercel.app' : req.headers.host;
    return res.status(200).json({ url: `https://${host}/api/studio-file?path=${encodeURIComponent(pathname)}` });
  } catch (error) {
    console.error('Studio image upload failed:', error);
    return res.status(500).json({ error: 'Could not save the image to private Studio storage.' });
  }
}
