import { allowedHost, blobToken, loadManifest, saveManifest, loadLedger, saveLedger, isWriteConflict, copyImageToStudio, ENV_LABEL } from './_lib/studio-store.js';
import { addIntakeItem, setItemImage } from './_lib/intake-core.js';

// Chat intake for Sourcing (M4). Reachable only on the Studio's own vercel.app
// hosts, which sit behind Vercel sign-in. GET with query parameters or POST with JSON.
//   ?action=rooms                      list properties and rooms
//   ?action=add&property=&room=&name=  add one item (optional: link, price, vendor,
//                                      image, category, notes, comm, force=1)
//   ?action=ledger                     items added through chat and their state
//   ?action=set-image&itemId=&src=     attach a prepared product photo to an item
//   (add also accepts imageSrc= to attach a prepared photo while adding)

export default async function handler(req, res) {
  if (!allowedHost(req)) return res.status(404).end();
  const token = blobToken();
  if (!token) return res.status(503).json({ error: 'Private Studio sync storage is not configured.' });
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET' && req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).end(); }

  const input = Object.assign({}, req.query || {}, (req.body && typeof req.body === 'object') ? req.body : {});
  const action = String(input.action || 'rooms');

  try {
    let { data: manifest, etag } = await loadManifest(token);
    if (!manifest || !Array.isArray(manifest.properties)) {
      return res.status(409).json({ ok: false, code: 'no_cloud_data', env: ENV_LABEL });
    }

    if (action === 'rooms') {
      return res.status(200).json({
        ok: true, env: ENV_LABEL, syncedAt: manifest._syncedAt || 0,
        properties: manifest.properties.filter(p => p && p._propId).map(p => ({
          id: p._propId, name: p.propName || '',
          rooms: (p.rooms || []).map(r => ({ id: String(r.id), name: r.name || '', items: ((p.sourcing || {})[String(r.id)] || []).length })),
        })),
      });
    }

    if (action === 'ledger') {
      const ledger = await loadLedger(token);
      return res.status(200).json({ ok: true, env: ENV_LABEL, entries: (ledger.entries || []).map(e => ({
        itemId: e.itemId, propId: e.propId, roomId: e.roomId, addedAt: e.addedAt, state: e.state, seenByPush: e.seenByPush, name: e.item && e.item.name,
      })) });
    }

    if (action === 'set-image') {
      const itemId = String(input.itemId || '');
      if (!itemId) return res.status(400).json({ ok: false, code: 'item_required' });
      let imageUrl;
      try { imageUrl = await copyImageToStudio(String(input.src || ''), token, req.headers.host || ''); }
      catch (e) { return res.status(400).json({ ok: false, code: e.code || 'image_failed', env: ENV_LABEL }); }
      let result = null; let ledger = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) ({ data: manifest, etag } = await loadManifest(token));
        ledger = await loadLedger(token);
        result = setItemImage(manifest, ledger, itemId, imageUrl, Date.now());
        if (!result.ok) return res.status(404).json(Object.assign({ env: ENV_LABEL }, result));
        try { await saveManifest(manifest, token, etag); break; }
        catch (writeError) { if (isWriteConflict(writeError) && attempt < 2) continue; throw writeError; }
      }
      await saveLedger(ledger, token);
      const check = (await loadManifest(token)).data;
      const prop = ((check && check.properties) || []).find(p => p._propId === result.propId);
      const saved = prop && ((prop.sourcing || {})[result.roomId] || []).find(i => String(i.id) === itemId);
      const present = !!(saved && saved.image === imageUrl);
      return res.status(present ? 200 : 500).json({ ok: present, verified: present, env: ENV_LABEL, property: result.property, room: result.room, name: result.name, image: imageUrl });
    }

    if (action === 'add') {
      if (input.imageSrc) {
        try { input.image = await copyImageToStudio(String(input.imageSrc), token, req.headers.host || ''); }
        catch (e) { return res.status(400).json({ ok: false, code: e.code || 'image_failed', env: ENV_LABEL }); }
      }
      let result = null; let ledger = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) ({ data: manifest, etag } = await loadManifest(token));   // cloud copy changed: read again
        ledger = await loadLedger(token);
        result = addIntakeItem(manifest, ledger, input, Date.now());
        if (!result.ok) return res.status(result.code === 'name_required' ? 400 : 409).json(Object.assign({ env: ENV_LABEL }, result));
        try { await saveManifest(manifest, token, etag); break; }
        catch (writeError) { if (isWriteConflict(writeError) && attempt < 2) continue; throw writeError; }
      }
      await saveLedger(ledger, token);
      // Read back so "saved" is reported only when the item is really in the cloud copy.
      const check = (await loadManifest(token)).data;
      const prop = ((check && check.properties) || []).find(p => p._propId === result.propId);
      const present = !!(prop && ((prop.sourcing || {})[result.roomId] || []).some(i => i.id === result.item.id));
      return res.status(present ? 200 : 500).json({
        ok: present, verified: present, env: ENV_LABEL,
        property: result.property, room: result.room, itemId: result.item.id,
        name: result.item.name, price: result.item.price, status: result.item.status,
      });
    }

    return res.status(400).json({ ok: false, code: 'unknown_action' });
  } catch (error) {
    console.error('Studio intake failed:', error);
    return res.status(500).json({ ok: false, code: 'server_error' });
  }
}
