import { get, put } from '@vercel/blob';

export const config = { api: { bodyParser: { sizeLimit: '50mb' } } };

const MANIFEST_PATH = 'studio-v2/manifest.json';
const APP_HOST = 'revelere-studio.vercel.app';

function allowedHost(req) {
  const host = req.headers.host || '';
  return host === APP_HOST || /^revelere-studio-[a-z0-9-]+-revelere\.vercel\.app$/.test(host) || host === 'revelere-studio-revelere.vercel.app';
}

export default async function handler(req, res) {
  if (!allowedHost(req)) return res.status(404).end();
  const token = process.env.STUDIO_V2_PRIVATE_BLOB_TOKEN;
  if (!token) return res.status(503).json({ error: 'Private Studio sync storage is not configured.' });
  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method === 'GET') {
    try {
      const blob = await get(MANIFEST_PATH, { access: 'private', token });
      if (!blob || blob.statusCode !== 200) return res.status(200).json({ _syncedAt: 0, properties: [] });
      const data = await new Response(blob.stream).json();
      return res.status(200).json(data);
    } catch (error) {
      console.error('Studio sync read failed:', error);
      return res.status(500).json({ error: 'Could not load Studio cloud data.' });
    }
  }

  if (req.method === 'POST') {
    try {
      const manifest = req.body;
      if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.properties)) {
        return res.status(400).json({ error: 'Invalid Studio sync payload.' });
      }
      await put(MANIFEST_PATH, Buffer.from(JSON.stringify(manifest), 'utf8'), {
        access: 'private', token, contentType: 'application/json',
        addRandomSuffix: false, allowOverwrite: true,
      });
      return res.status(200).json({ ok: true, updatedAt: Date.now() });
    } catch (error) {
      console.error('Studio sync write failed:', error);
      return res.status(500).json({ error: 'Could not save Studio cloud data.' });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).end();
}
