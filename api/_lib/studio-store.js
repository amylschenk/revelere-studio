import { get, put } from '@vercel/blob';

// Production keeps the original path. Preview deployments read production data
// once as a starting point and write only under their own prefix, so testing a
// preview can never change the live Studio's cloud copy.
const IS_PROD = process.env.VERCEL_ENV === 'production';
export const ENV_LABEL = IS_PROD ? 'production' : 'preview';
const PROD_MANIFEST = 'studio-v2/manifest.json';
const MANIFEST_PATH = IS_PROD ? PROD_MANIFEST : 'studio-v2-preview/manifest.json';
const LEDGER_PATH = IS_PROD ? 'studio-v2/intake-ledger.json' : 'studio-v2-preview/intake-ledger.json';

export function allowedHost(req) {
  const host = req.headers.host || '';
  return host === 'revelere-studio.vercel.app'
    || /^revelere-studio-[a-z0-9-]+-revelere\.vercel\.app$/.test(host)
    || host === 'revelere-studio-revelere.vercel.app';
}

export function blobToken() { return process.env.STUDIO_V2_PRIVATE_BLOB_TOKEN; }

async function readJson(pathname, token) {
  const blob = await get(pathname, { access: 'private', token });
  if (!blob || blob.statusCode !== 200) return null;
  return await new Response(blob.stream).json();
}

async function writeJson(pathname, data, token) {
  await put(pathname, Buffer.from(JSON.stringify(data), 'utf8'), {
    access: 'private', token, contentType: 'application/json',
    addRandomSuffix: false, allowOverwrite: true,
  });
}

export async function loadManifest(token) {
  let data = await readJson(MANIFEST_PATH, token);
  if (!data && !IS_PROD) data = await readJson(PROD_MANIFEST, token);   // read-only seed
  return data;
}
export async function saveManifest(data, token) { await writeJson(MANIFEST_PATH, data, token); }
export async function loadLedger(token) { return (await readJson(LEDGER_PATH, token)) || { entries: [] }; }
export async function saveLedger(data, token) { await writeJson(LEDGER_PATH, data, token); }
