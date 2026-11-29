import { allowedHost, blobToken, loadManifest, saveManifest, loadLedger, saveLedger } from './_lib/studio-store.js';
import { mergeIntakeOnPush } from './_lib/intake-core.js';

export const config = { api: { bodyParser: { sizeLimit: '50mb' } } };

export default async function handler(req, res) {
  if (!allowedHost(req)) return res.status(404).end();
  const token = blobToken();
  if (!token) return res.status(503).json({ error: 'Private Studio sync storage is not configured.' });
  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method === 'GET') {
    try {
      const data = await loadManifest(token);
      if (!data) return res.status(200).json({ _syncedAt: 0, properties: [] });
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
      // Merge-safe Sync: put back chat-added items this device has never received.
      // If the merge step itself fails, fall back to the original behaviour (plain save).
      let merged = [];
      let ledger = null;
      const before = JSON.stringify(manifest);
      try {
        const [stored, led] = await Promise.all([loadManifest(token), loadLedger(token)]);
        ledger = led;
        if (ledger.entries && ledger.entries.length) merged = mergeIntakeOnPush(manifest, stored, ledger, Date.now());
        else delete manifest._seenIntakeIds;
      } catch (mergeError) {
        console.error('Studio intake merge skipped:', mergeError);
        merged = []; ledger = null;
        const original = JSON.parse(before);
        for (const k of Object.keys(manifest)) delete manifest[k];
        Object.assign(manifest, original);
        delete manifest._seenIntakeIds;
      }
      await saveManifest(manifest, token);
      if (ledger && ledger.entries && ledger.entries.length) {
        try { await saveLedger(ledger, token); } catch (e) { console.error('Studio intake ledger save failed:', e); }
      }
      return res.status(200).json({
        ok: true, updatedAt: Date.now(),
        intakeMerged: merged.map(m => m.itemId),
        intakeMergedProps: [...new Set(merged.map(m => m.propId))],
      });
    } catch (error) {
      console.error('Studio sync write failed:', error);
      return res.status(500).json({ error: 'Could not save Studio cloud data.' });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).end();
}
