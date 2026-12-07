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

// Create a room in a property from chat (for example "Bathroom" when the property has
// none yet). The room gets a stand-in photograph that can be replaced in Studio.
// Mutates manifest and ledger. The room is remembered in the ledger so a Sync from a
// device that has not received it yet cannot drop it.
export function addIntakeRoom(manifest, ledger, input, now) {
  const props = (manifest.properties || []).filter(p => p && p._propId);
  const pr = resolveByName(props, input.property, p => p._propId, p => p.propName || '');
  let prop = pr.match;
  if (!prop && pr.matches && pr.matches.length > 1) {
    // Several properties share the name (an empty duplicate): use the one that has rooms.
    const withRooms = pr.matches.filter(p => (p.rooms || []).length > 0);
    if (withRooms.length === 1) prop = withRooms[0];
  }
  if (!prop) return { ok: false, code: 'property_unclear', candidates: pr.candidates };
  const name = String(input.room || input.name || '').trim();
  if (!name) return { ok: false, code: 'room_name_required' };
  const existing = (prop.rooms || []).find(r => norm(r.name) === norm(name));
  if (existing) return { ok: false, code: 'room_exists', property: prop.propName, room: existing.name, roomId: String(existing.id) };
  const image = String(input.image || '').trim();
  if (!/^https:\/\//.test(image)) return { ok: false, code: 'image_required' };

  const id = now + Math.random();                 // same id style as rooms made in the app
  const room = {
    id, name, type: String(input.type || name), aiLabeled: false, included: true,
    src: image, empty: null, after: null, brief: null, emptyCanvas: null,
    views: [{ src: image, empty: null, after: null, emptyCanvas: null }],
    v2Intake: { via: 'chat', at: now },
  };
  const key = String(id);
  prop.rooms = (prop.rooms || []).concat([room]);
  prop.sourcing = prop.sourcing || {};
  if (!prop.sourcing[key]) prop.sourcing[key] = [];
  const stamp = Math.max(now, (prop._savedAt || 0) + 1);
  touch(manifest, prop, stamp);
  if (manifest._propId === prop._propId) manifest.rooms = prop.rooms;
  if (Array.isArray(manifest._propIndex)) {
    const entry = manifest._propIndex.find(e => e.id === prop._propId);
    if (entry) entry.roomCount = prop.rooms.length;
  }

  ledger.rooms = ledger.rooms || [];
  ledger.rooms.push({ roomId: key, propId: prop._propId, addedAt: now, room, state: 'active', seenByPush: false });

  return { ok: true, room, property: prop.propName, propId: prop._propId, roomId: key, savedAt: stamp };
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

  // Rooms created from chat: a device that has never received the room gets it put
  // back; a device that received it and then deleted it keeps it deleted. Done before
  // the items so items added to such a room are put back with it.
  const ledgerItemIds = new Set(entries.map(e => String(e.itemId)));
  for (const e of ((ledger && ledger.rooms) || [])) {
    if (e.state !== 'active') continue;
    const prop = (incoming.properties || []).find(p => p && p._propId === e.propId);
    if (!prop) continue;
    const have = (prop.rooms || []).find(r => String(r.id) === String(e.roomId));
    if (have) {
      e.seenByPush = true;
      if (!have.v2Intake && e.room && e.room.v2Intake) have.v2Intake = e.room.v2Intake;   // the app drops this tag when it Syncs
      continue;
    }
    const deviceHadIt = hasSeenList ? seen.has('room:' + e.roomId) : e.seenByPush === true;
    if (deviceHadIt) { e.state = 'removed'; e.removedAt = now; continue; }
    const sp = storedProps.find(p => p && p._propId === e.propId);
    const current = sp ? (sp.rooms || []).find(r => String(r.id) === String(e.roomId)) : null;   // keeps a replaced photograph or rename
    prop.rooms = (prop.rooms || []).concat([current || e.room]);
    prop.sourcing = prop.sourcing || {};
    if (!prop.sourcing[e.roomId]) {
      // Hand-entered items already in the room; chat-added ones are handled below.
      const storedItems = (sp && sp.sourcing && sp.sourcing[e.roomId]) || [];
      prop.sourcing[e.roomId] = storedItems.filter(i => i && !ledgerItemIds.has(String(i.id)));
    }
    touch(incoming, prop, Math.max(baseStamp, (prop._savedAt || 0) + 1));
    if (incoming._propId === prop._propId) incoming.rooms = prop.rooms;
    merged.push({ roomId: e.roomId, propId: e.propId });
  }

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
