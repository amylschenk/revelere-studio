import { allowedHost, blobToken, loadManifest, saveManifest, loadLedger, saveLedger, isWriteConflict } from './_lib/studio-store.js';
import { mergeIntakeOnPush } from './_lib/intake-core.js';

export const config = { api: { bodyParser: { sizeLimit: '50mb' } } };

export default async function handler(req, res) {
  if (!allowedHost(req)) return res.status(404).end();
  const token = blobToken();
  if (!token) return res.status(503).json({ error: 'Private Studio sync storage is not configured.' });
  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method === 'GET') {
    try {
      const { data } = await loadManifest(token);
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
      // The write is refused if the cloud copy changed since it was read (for example a
      // chat add landing at the same moment); in that case read again and redo the merge.
      // If the merge step itself fails, fall back to the original behaviour (plain save).
      const original = JSON.stringify(manifest);
      let merged = [];
      let saved = false;
      for (let attempt = 0; attempt < 3 && !saved; attempt++) {
        const work = JSON.parse(original);
        let ledger = null; let etag = null; merged = [];
        try {
          const [stored, led] = await Promise.all([loadManifest(token), loadLedger(token)]);
          ledger = led; etag = stored.etag;
          if ((ledger.entries && ledger.entries.length) || (ledger.imagePatches && ledger.imagePatches.length) || (ledger.rooms && ledger.rooms.length)) merged = mergeIntakeOnPush(work, stored.data, ledger, Date.now());
        } catch (mergeError) {
          console.error('Studio intake merge skipped:', mergeError);
          ledger = null; etag = null; merged = [];
          Object.assign(work, JSON.parse(original));
        }
        delete work._seenIntakeIds;
        try {
          await saveManifest(work, token, etag);
          saved = true;
        } catch (writeError) {
          if (isWriteConflict(writeError) && attempt < 2) continue;
          throw writeError;
        }
        if (ledger && ((ledger.entries && ledger.entries.length) || (ledger.rooms && ledger.rooms.length))) {
          try { await saveLedger(ledger, token); } catch (e) { console.error('Studio intake ledger save failed:', e); }
        }
      }
      return res.status(200).json({
        ok: true, updatedAt: Date.now(),
        intakeMerged: merged.filter(m => m.itemId).map(m => m.itemId),
        intakeMergedRooms: merged.filter(m => m.roomId).map(m => m.roomId),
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
