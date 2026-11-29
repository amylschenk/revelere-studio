import { get, put, head } from '@vercel/blob';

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

// useCache:false reads straight from storage. Without it a read made right after
// a write can return the previous version from the CDN cache, which would let a
// device pull an out-of-date copy or a merge run against stale data.
async function readJson(pathname, token) {
  // Version tag first, content second: if a write lands in between, the tag is older
  // than the content, so a later conditional write is refused and retried (never lost).
  let etag = null;
  try { const meta = await head(pathname, { token }); etag = (meta && meta.etag) || null; }
  catch (e) { etag = null; }                      // not found yet
  const blob = await get(pathname, { access: 'private', token, useCache: false });
  if (!blob || blob.statusCode !== 200) return { data: null, etag: null };
  return { data: await new Response(blob.stream).json(), etag };
}

async function writeJson(pathname, data, token, ifMatch) {
  const options = {
    access: 'private', token, contentType: 'application/json',
    addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60,
  };
  if (ifMatch) options.ifMatch = ifMatch;      // refuse the write if someone else wrote first
  await put(pathname, Buffer.from(JSON.stringify(data), 'utf8'), options);
}

export function isWriteConflict(error) {
  return !!error && (error.name === 'BlobPreconditionFailedError' || /precondition/i.test(String(error.message || '')));
}

// Returns { data, etag }. etag is null when the data came from the production seed.
export async function loadManifest(token) {
  const own = await readJson(MANIFEST_PATH, token);
  if (own.data || IS_PROD) return own;
  const seed = await readJson(PROD_MANIFEST, token);                  // read-only seed for previews
  return { data: seed.data, etag: null };
}
export async function saveManifest(data, token, ifMatch) { await writeJson(MANIFEST_PATH, data, token, ifMatch); }
export async function loadLedger(token) { const r = await readJson(LEDGER_PATH, token); return r.data || { entries: [] }; }
export async function saveLedger(data, token) { await writeJson(LEDGER_PATH, data, token); }
