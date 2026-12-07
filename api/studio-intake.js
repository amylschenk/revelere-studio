import { allowedHost, blobToken, loadManifest, saveManifest, loadLedger, saveLedger, isWriteConflict, ENV_LABEL } from './_lib/studio-store.js';
import { put } from '@vercel/blob';
import { randomUUID } from 'node:crypto';
import { addIntakeItem, setItemImage, addIntakeRoom } from './_lib/intake-core.js';

// Chat intake for Sourcing (M4). Reachable only on the Studio's own vercel.app
// hosts, which sit behind Vercel sign-in. GET with query parameters or POST with JSON.
//   ?action=rooms                      list properties and rooms
//   ?action=add&property=&room=&name=  add one item (optional: link, price, vendor,
//                                      image, category, notes, comm, force=1)
//   ?action=set_image&item=<itemId>&image=<https url>
//                                      attach a picture to an item already in Sourcing.
//                                      A picture staged in this repo's intake-images
//                                      branch is copied into private Studio storage.
//   ?action=add_room&property=&room=&image=<https url>[&type=]
//                                      create a room (with a stand-in photograph that can be
//                                      replaced in Studio) when the property does not have it yet
//   ?action=ledger                     items added through chat and their state

// Pictures staged for intake live at this address. They are copied into private
// Studio storage so the item never depends on GitHub afterwards.
const STAGED = /^https:\/\/raw\.githubusercontent\.com\/amylschenk\/revelere-studio\/[\w.\/-]+\.(?:jpe?g|png|webp)$/i;

async function storeStagedImage(url, req, token) {
  const r = await fetch(url, { redirect: 'error' });
  if (!r.ok) throw new Error('staged image not found (' + r.status + ')');
  const buffer = Buffer.from(await r.arrayBuffer());
  if (buffer.length > 8 * 1024 * 1024) throw new Error('staged image too large');
  const mime = buffer[0] === 0xff && buffer[1] === 0xd8 ? 'image/jpeg'
    : buffer.subarray(0, 4).toString('latin1') === '\x89PNG' ? 'image/png'
    : buffer.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null;
  if (!mime) throw new Error('staged file is not a supported image');
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[mime];
  const pathname = `studio-v2/images/${Date.now().toString(36)}-${randomUUID()}.${ext}`;
  await put(pathname, buffer, { access: 'private', token, contentType: mime, addRandomSuffix: false });
  return `https://${req.headers.host}/api/studio-file?path=${encodeURIComponent(pathname)}`;
}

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
      })), rooms: (ledger.rooms || []).map(e => ({ roomId: e.roomId, propId: e.propId, addedAt: e.addedAt, state: e.state, seenByPush: e.seenByPush, name: e.room && e.room.name })) });
    }

    if (action === 'add') {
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

    if (action === 'set_image') {
      let image = String(input.image || '').trim();
      if (STAGED.test(image)) {
        try { image = await storeStagedImage(image, req, token); }
        catch (e) { console.error('Studio intake image copy failed:', e); return res.status(502).json({ ok: false, code: 'image_copy_failed', env: ENV_LABEL }); }
      }
      let result = null; let ledger = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) ({ data: manifest, etag } = await loadManifest(token));
        ledger = await loadLedger(token);
        result = setItemImage(manifest, ledger, Object.assign({}, input, { image }), Date.now());
        if (!result.ok) return res.status(result.code === 'item_not_found' ? 404 : 400).json(Object.assign({ env: ENV_LABEL }, result));
        try { await saveManifest(manifest, token, etag); break; }
        catch (writeError) { if (isWriteConflict(writeError) && attempt < 2) continue; throw writeError; }
      }
      await saveLedger(ledger, token);
      const check = (await loadManifest(token)).data;
      const all = ((check && check.properties) || []).flatMap(p => Object.values(p.sourcing || {}).flat());
      const saved = all.find(i => i && i.id === result.item.id);
      const present = !!(saved && saved.image === image);
      return res.status(present ? 200 : 500).json({
        ok: present, verified: present, env: ENV_LABEL,
        property: result.property, room: result.room, itemId: result.item.id, name: result.item.name, image,
      });
    }

    if (action === 'add_room') {
      let image = String(input.image || '').trim();
      if (STAGED.test(image)) {
        try { image = await storeStagedImage(image, req, token); }
        catch (e) { console.error('Studio intake image copy failed:', e); return res.status(502).json({ ok: false, code: 'image_copy_failed', env: ENV_LABEL }); }
      }
      let result = null; let ledger = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) ({ data: manifest, etag } = await loadManifest(token));
        ledger = await loadLedger(token);
        result = addIntakeRoom(manifest, ledger, Object.assign({}, input, { image }), Date.now());
        if (!result.ok) return res.status(result.code === 'room_exists' || result.code === 'property_unclear' ? 409 : 400).json(Object.assign({ env: ENV_LABEL }, result));
        try { await saveManifest(manifest, token, etag); break; }
        catch (writeError) { if (isWriteConflict(writeError) && attempt < 2) continue; throw writeError; }
      }
      await saveLedger(ledger, token);
      const check = (await loadManifest(token)).data;
      const prop = ((check && check.properties) || []).find(p => p._propId === result.propId);
      const present = !!(prop && (prop.rooms || []).some(r => String(r.id) === result.roomId));
      return res.status(present ? 200 : 500).json({
        ok: present, verified: present, env: ENV_LABEL,
        property: result.property, room: result.room.name, roomId: result.roomId, image,
      });
    }

    return res.status(400).json({ ok: false, code: 'unknown_action' });
  } catch (error) {
    console.error('Studio intake failed:', error);
    return res.status(500).json({ ok: false, code: 'server_error' });
  }
}
