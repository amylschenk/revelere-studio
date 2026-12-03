// Pure logic for chat intake (M4) and merge-safe Sync. No storage or network here,
// so it can be unit-tested. Used by api/studio-intake.js and api/studio-sync.js.

export function norm(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Resolve a name or id against a list. Returns { match } or { candidates } (0 or 2+ hits).
export function resolveByName(list, query, getId, getName) {
  const q = String(query == null ? '' : query).trim();
  if (!q) return { candidates: list.map(getName) };
  const byId = list.filter(x => String(getId(x)) === q);
  if (byId.length === 1) return { match: byId[0] };
  const nq = norm(q);
  const exact = list.filter(x => norm(getName(x)) === nq);
  if (exact.length === 1) return { match: exact[0] };
  if (exact.length > 1) return { candidates: exact.map(getName), matches: exact };
  const tokens = nq.split(' ').filter(Boolean);
  const partial = list.filter(x => {
    const n = norm(getName(x));
    return tokens.every(t => n.includes(t));
  });
  if (partial.length === 1) return { match: partial[0] };
  return { candidates: (partial.length ? partial : list).map(getName), matches: partial };
}

export function makeItemId(now) {
  return 'item_' + now + '_' + Math.random().toString(36).slice(2, 7);
}

function findItem(prop, itemId) {
  for (const [roomId, items] of Object.entries(prop.sourcing || {})) {
    const hit = (items || []).find(i => String(i.id) === String(itemId));
    if (hit) return { roomId, item: hit };
  }
  return null;
}

function touch(manifest, prop, stamp) {
  prop._savedAt = stamp;
  manifest._syncedAt = Math.max(manifest._syncedAt || 0, stamp);
  if (Array.isArray(manifest._propIndex)) {
    const entry = manifest._propIndex.find(e => e.id === prop._propId);
    if (entry) entry.updatedAt = stamp;
  }
  // Top-level fields mirror the active property for older clients.
  if (manifest._propId === prop._propId) manifest.sourcing = prop.sourcing;
}

// Add one item to a room. Mutates manifest and ledger. Returns a result object.
export function addIntakeItem(manifest, ledger, input, now) {
  const props = (manifest.properties || []).filter(p => p && p._propId);
  const pr = resolveByName(props, input.property, p => p._propId, p => p.propName || '');
  let prop = pr.match;
  if (!prop && pr.matches && pr.matches.length > 1) {
    // Several properties share the name (for example an empty duplicate): use the
    // one that actually has the named room, if that settles it.
    const withRoom = pr.matches.filter(p => resolveByName(p.rooms || [], input.room, r => r.id, r => r.name || '').match);
    if (withRoom.length === 1) prop = withRoom[0];
  }
  if (!prop) return { ok: false, code: 'property_unclear', candidates: pr.candidates };
  const rr = resolveByName(prop.rooms || [], input.room, r => r.id, r => r.name || '');
  if (!rr.match) return { ok: false, code: 'room_unclear', property: prop.propName, candidates: rr.candidates };
  const room = rr.match;
  const name = String(input.name || '').trim();
  if (!name) return { ok: false, code: 'name_required' };

  const link = String(input.link || '').trim();
  if (!input.force) {
    for (const [rid, items] of Object.entries(prop.sourcing || {})) {
      const dup = (items || []).find(i => (link && i.link === link) || norm(i.name) === norm(name));
      if (dup) {
        const r = (prop.rooms || []).find(x => String(x.id) === String(rid));
        return { ok: false, code: 'duplicate', property: prop.propName, room: r ? r.name : rid, existing: dup.name };
      }
    }
  }

  const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
  const item = {
    id: makeItemId(now),
    category: String(input.category || 'Other'),
    name,
    vendor: String(input.vendor || ''),
    price: num(input.price),
    comm: num(input.comm),
    image: String(input.image || ''),
    link,
    status: 'pending',               // the usual Studio approval step is kept
    sourceType: 'user_added',        // same protection as a hand-entered item
    notes: String(input.notes || ''),
    rationale: 'Added from chat.',
    altSuggestions: [],
    v2Intake: { via: 'chat', at: now },
  };

  const key = String(room.id);
  prop.sourcing = prop.sourcing || {};
  prop.sourcing[key] = (prop.sourcing[key] || []).concat([item]);
  const stamp = Math.max(now, (prop._savedAt || 0) + 1);
  touch(manifest, prop, stamp);

  ledger.entries = ledger.entries || [];
  ledger.entries.push({ itemId: item.id, propId: prop._propId, roomId: key, addedAt: now, item, state: 'active', seenByPush: false });

  return { ok: true, item, property: prop.propName, propId: prop._propId, room: room.name, roomId: key, savedAt: stamp };
}

// Attach a picture to an item that is already in Sourcing (for example a product
// photo cropped from a screenshot when the store page cannot be read). Mutates
// manifest and ledger. The picture is remembered in the ledger so a Sync from a
// device that has not received it yet cannot wipe it out.
export function setItemImage(manifest, ledger, input, now) {
  const itemId = String(input.item || input.itemId || '').trim();
  const image = String(input.image || '').trim();
  if (!itemId) return { ok: false, code: 'item_required' };
  if (!/^https:\/\//.test(image)) return { ok: false, code: 'image_required' };
  for (const prop of (manifest.properties || []).filter(p => p && p._propId)) {
    const hit = findItem(prop, itemId);
    if (!hit) continue;
    const prev = String(hit.item.image || '');
    hit.item.image = image;
    touch(manifest, prop, Math.max(now, (prop._savedAt || 0) + 1));
    const entry = (ledger.entries || []).find(e => String(e.itemId) === itemId);
    if (entry && entry.item) entry.item.image = image;
    ledger.imagePatches = (ledger.imagePatches || []).filter(x => String(x.itemId) !== itemId);
    ledger.imagePatches.push({ itemId, propId: prop._propId, image, prev, at: now });
    const room = (prop.rooms || []).find(r => String(r.id) === String(hit.roomId));
    return { ok: true, item: hit.item, property: prop.propName, propId: prop._propId, room: room ? room.name : hit.roomId, roomId: hit.roomId };
  }
  return { ok: false, code: 'item_not_found' };
}

// Merge-safe Sync. `incoming` is what a device POSTed (it replaces the cloud copy).
// `stored` is the cloud copy before this POST. Items added through chat that the
// pushing device has never received are put back; items a device received and then
// removed stay removed. Mutates incoming and ledger. Returns what was merged.
export function mergeIntakeOnPush(incoming, stored, ledger, now) {
  const merged = [];
  const entries = (ledger && ledger.entries) || [];
  const hasSeenList = Array.isArray(incoming._seenIntakeIds);
  const seen = new Set((incoming._seenIntakeIds || []).map(String));
  const storedProps = (stored && stored.properties) || [];
  const baseStamp = Math.max(now, incoming._syncedAt || 0) + 1;

  for (const e of entries) {
    if (e.state !== 'active') continue;
    const prop = (incoming.properties || []).find(p => p && p._propId === e.propId);
    if (!prop) continue;                          // device does not carry this property
    if (findItem(prop, e.itemId)) { e.seenByPush = true; continue; }

    const deviceHadIt = hasSeenList ? seen.has(String(e.itemId)) : e.seenByPush === true;
    if (deviceHadIt) { e.state = 'removed'; e.removedAt = now; continue; }

    const roomExists = (prop.rooms || []).some(r => String(r.id) === String(e.roomId));
    if (!roomExists) continue;
    const sp = storedProps.find(p => p && p._propId === e.propId);
    const current = sp ? findItem(sp, e.itemId) : null;   // keep edits made elsewhere (e.g. approved)
    const item = current ? current.item : e.item;
    prop.sourcing = prop.sourcing || {};
    prop.sourcing[e.roomId] = (prop.sourcing[e.roomId] || []).concat([item]);
    touch(incoming, prop, Math.max(baseStamp, (prop._savedAt || 0) + 1));
    merged.push({ itemId: e.itemId, propId: e.propId });
  }
  // Pictures attached from chat: a device that still holds the item without the
  // picture (or with the picture it had before) gets the picture put back. A picture
  // the device changed to something else is left alone.
  for (const patch of ((ledger && ledger.imagePatches) || [])) {
    const prop = (incoming.properties || []).find(p => p && p._propId === patch.propId);
    const hit = prop ? findItem(prop, patch.itemId) : null;
    if (!hit) continue;
    const have = String(hit.item.image || '');
    if (have === patch.image || (have !== '' && have !== patch.prev)) continue;
    hit.item.image = patch.image;
    touch(incoming, prop, Math.max(baseStamp, (prop._savedAt || 0) + 1));
    if (!merged.some(m => m.itemId === patch.itemId)) merged.push({ itemId: patch.itemId, propId: patch.propId });
  }
  delete incoming._seenIntakeIds;                 // device bookkeeping, not stored
  return merged;
}
