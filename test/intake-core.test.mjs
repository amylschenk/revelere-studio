import test from 'node:test';
import assert from 'node:assert/strict';
import { addIntakeItem, mergeIntakeOnPush, setItemImage } from '../api/_lib/intake-core.js';

const clone = x => JSON.parse(JSON.stringify(x));

function cloud() {
  const prop = {
    _propId: 'prop_big_bear_1', _savedAt: 1000, propName: 'Big Bear — 405 Sheridan Dr',
    rooms: [
      { id: 11.5, name: 'Living Room SIDE DOOR VIEW' },
      { id: 12.5, name: 'Master Suite' },
      { id: 13.5, name: 'Living Room FRONT DOOR VIEW' },
      { id: 14.5, name: 'General Items' },
    ],
    sourcing: { '12.5': [{ id: 'item_a', name: 'Chaise', link: 'https://x.test/chaise', status: 'pending', sourceType: 'user_added' }] },
  };
  return { _syncedAt: 1000, _propId: prop._propId, _propIndex: [{ id: prop._propId, updatedAt: 1000 }], properties: [prop], sourcing: prop.sourcing };
}
const allItems = m => Object.values(m.properties[0].sourcing).flat();

test('add: lands in the named room as pending, hand-entered type, with a ledger entry', () => {
  const m = cloud(); const led = { entries: [] };
  const r = addIntakeItem(m, led, { property: 'big bear', room: 'general items', name: 'Fire Blanket', link: 'https://x.test/fb', price: '39.99' }, 5000);
  assert.equal(r.ok, true); assert.equal(r.room, 'General Items');
  const it = m.properties[0].sourcing['14.5'][0];
  assert.equal(it.status, 'pending'); assert.equal(it.sourceType, 'user_added'); assert.equal(it.price, 39.99);
  assert.ok(m.properties[0]._savedAt >= 5000); assert.equal(m._propIndex[0].updatedAt, m.properties[0]._savedAt);
  assert.equal(m.sourcing, m.properties[0].sourcing);
  assert.equal(led.entries.length, 1);
});

test('add: unclear room returns candidates instead of guessing', () => {
  const r = addIntakeItem(cloud(), { entries: [] }, { property: 'Big Bear', room: 'Living Room', name: 'Lamp' }, 5000);
  assert.equal(r.ok, false); assert.equal(r.code, 'room_unclear'); assert.equal(r.candidates.length, 2);
});

test('add: unknown property returns the list of properties', () => {
  const r = addIntakeItem(cloud(), { entries: [] }, { property: 'Phoenix', room: 'Kitchen', name: 'Lamp' }, 5000);
  assert.equal(r.code, 'property_unclear'); assert.deepEqual(r.candidates, ['Big Bear — 405 Sheridan Dr']);
});

test('add: same link already in the property is reported as a duplicate', () => {
  const r = addIntakeItem(cloud(), { entries: [] }, { property: 'Big Bear', room: 'Master Suite', name: 'Other name', link: 'https://x.test/chaise' }, 5000);
  assert.equal(r.code, 'duplicate'); assert.equal(r.room, 'Master Suite');
});

test('ACCEPTANCE: stale device Syncs after a chat add — the item survives and the device keeps its own edits', () => {
  const stored = cloud(); const led = { entries: [] };
  const stale = clone(stored);                                   // second device copies the cloud BEFORE the chat add
  const add = addIntakeItem(stored, led, { property: 'Big Bear', room: 'Master Suite', name: 'Velvet Bench', link: 'https://x.test/bench' }, 5000);
  // second device makes its own edits offline, then Syncs its older copy
  stale.properties[0].sourcing['12.5'][0].status = 'accepted';
  stale.properties[0].sourcing['14.5'] = [{ id: 'item_dev2', name: 'Door Mat', status: 'pending', sourceType: 'user_added' }];
  stale.properties[0]._savedAt = 6000; stale._syncedAt = 6000; stale._seenIntakeIds = [];
  const merged = mergeIntakeOnPush(stale, stored, led, 6000);
  const names = allItems(stale).map(i => i.name).sort();
  assert.deepEqual(names, ['Chaise', 'Door Mat', 'Velvet Bench']);
  assert.equal(stale.properties[0].sourcing['12.5'][0].status, 'accepted');      // its edit is kept
  assert.deepEqual(merged, [{ itemId: add.item.id, propId: 'prop_big_bear_1' }]);
  assert.ok(stale.properties[0]._savedAt > 6000);                                 // newer than the device, so it pulls
  assert.equal('_seenIntakeIds' in stale, false);
});

test('same scenario from a device still running the old app (sends no seen list)', () => {
  const stored = cloud(); const led = { entries: [] };
  const stale = clone(stored);
  addIntakeItem(stored, led, { property: 'Big Bear', room: 'Master Suite', name: 'Velvet Bench' }, 5000);
  stale._syncedAt = 6000;
  assert.equal(mergeIntakeOnPush(stale, stored, led, 6000).length, 1);
  assert.equal(allItems(stale).length, 2);
});

test('a device that received the item and then removed it: it stays removed', () => {
  const stored = cloud(); const led = { entries: [] };
  const add = addIntakeItem(stored, led, { property: 'Big Bear', room: 'Master Suite', name: 'Velvet Bench' }, 5000);
  const dev = clone(stored);
  dev.properties[0].sourcing['12.5'] = dev.properties[0].sourcing['12.5'].filter(i => i.id !== add.item.id);
  dev._seenIntakeIds = [add.item.id]; dev._syncedAt = 7000;
  assert.equal(mergeIntakeOnPush(dev, stored, led, 7000).length, 0);
  assert.equal(allItems(dev).length, 1); assert.equal(led.entries[0].state, 'removed');
  // and a later stale device cannot bring it back
  const stale = cloud(); stale._seenIntakeIds = []; stale._syncedAt = 8000;
  assert.equal(mergeIntakeOnPush(stale, dev, led, 8000).length, 0);
});

test('an approval made on another device is what gets put back, not the original pending copy', () => {
  const stored = cloud(); const led = { entries: [] };
  const stale = clone(stored);
  const add = addIntakeItem(stored, led, { property: 'Big Bear', room: 'Master Suite', name: 'Velvet Bench' }, 5000);
  stored.properties[0].sourcing['12.5'].find(i => i.id === add.item.id).status = 'accepted';
  stale._seenIntakeIds = []; stale._syncedAt = 6000;
  mergeIntakeOnPush(stale, stored, led, 6000);
  assert.equal(allItems(stale).find(i => i.id === add.item.id).status, 'accepted');
});

test('normal Sync from an up-to-date device changes nothing', () => {
  const stored = cloud(); const led = { entries: [] };
  const add = addIntakeItem(stored, led, { property: 'Big Bear', room: 'Master Suite', name: 'Velvet Bench' }, 5000);
  const dev = clone(stored); dev._seenIntakeIds = [add.item.id]; dev._syncedAt = 6000;
  const before = JSON.stringify(dev.properties);
  assert.equal(mergeIntakeOnPush(dev, stored, led, 6000).length, 0);
  assert.equal(JSON.stringify(dev.properties), before); assert.equal(led.entries[0].seenByPush, true);
});

test('add: an empty duplicate property with the same name does not block the add', () => {
  const m = cloud(); m.properties.push({ _propId: 'prop_big_bear_dup', _savedAt: 1, propName: 'Big Bear — 405 Sheridan Dr', rooms: [], sourcing: {} });
  const r = addIntakeItem(m, { entries: [] }, { property: 'Big Bear', room: 'General Items', name: 'Fire Blanket' }, 5000);
  assert.equal(r.ok, true); assert.equal(r.propId, 'prop_big_bear_1');
});

test('set_image: attaches a picture to an existing item and bumps the property so devices pull it', () => {
  const m = cloud(); const led = { entries: [] };
  const a = addIntakeItem(m, led, { property: 'big bear', room: 'master suite', name: 'Kit' }, 5000);
  const before = m.properties[0]._savedAt;
  const r = setItemImage(m, led, { item: a.item.id, image: 'https://x.test/kit.jpg' }, 6000);
  assert.equal(r.ok, true); assert.equal(r.room, 'Master Suite');
  assert.equal(allItems(m).find(i => i.id === a.item.id).image, 'https://x.test/kit.jpg');
  assert.ok(m.properties[0]._savedAt > before);
  assert.equal(led.entries[0].item.image, 'https://x.test/kit.jpg');
  assert.equal(setItemImage(m, led, { item: 'nope', image: 'https://x.test/a.jpg' }, 7000).code, 'item_not_found');
  assert.equal(setItemImage(m, led, { item: a.item.id, image: 'javascript:1' }, 7000).code, 'image_required');
});

test('set_image: a device that still has the item without its picture cannot wipe the picture on Sync', () => {
  const m = cloud(); const led = { entries: [] };
  const a = addIntakeItem(m, led, { property: 'big bear', room: 'master suite', name: 'Kit' }, 5000);
  const device = clone(m);                                   // device pulled the item, no picture yet
  setItemImage(m, led, { item: a.item.id, image: 'https://x.test/kit.jpg' }, 6000);
  device._seenIntakeIds = [a.item.id];
  mergeIntakeOnPush(device, m, led, 7000);
  assert.equal(allItems(device).find(i => i.id === a.item.id).image, 'https://x.test/kit.jpg');
  // ...but a picture Amy chose herself on a device is kept
  const device2 = clone(m); allItems(device2).find(i => i.id === a.item.id).image = 'https://x.test/her-own.jpg';
  mergeIntakeOnPush(device2, m, led, 8000);
  assert.equal(allItems(device2).find(i => i.id === a.item.id).image, 'https://x.test/her-own.jpg');
});
