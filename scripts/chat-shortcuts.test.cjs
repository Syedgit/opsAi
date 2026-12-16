// Pure browser logic, with no network, credentials or database.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const source = readFileSync(require.resolve('../public/workspace.js'), 'utf8');
const suggest = runInNewContext(source + '\nchatSuggestions', {});
const store = { storeId: 'A', storeType: 'gas_station', role: 'OWNER', modules: { fuel: true } };
const board = { canEdit: true, today: '2026-12-15', runs: [{ status: 'OPEN', escalated: true }] };
const day = { storeId: 'A', pending: 2, needsReview: 1 };
function labels(agent, s = store, b = board, d = day, books = true) {
  const result = Array.from(suggest(s, b, d, agent, books), row => row[0]);
  assert(result.length <= 3 && new Set(result).size === result.length);
  return result;
}
assert.equal(labels('close')[0], 'Fuel sales');
assert.equal(labels('finance')[0], 'Bills due');
assert.equal(labels('books')[0], 'Weekly report');
assert.equal(labels('followup')[0], 'Overdue tasks');
assert.deepEqual(labels('staff', { ...store, role: 'STAFF' }), []);
assert.deepEqual(labels('supervisor', store, { ...board, canEdit: false }), []);
assert.deepEqual(labels('supervisor', store, board, { ...day, storeId: 'B' }),
  ["Today's brief", 'Overdue tasks', 'Fuel sales']);
assert.deepEqual(labels('finance', store, board, null, false), ["Today's brief"]);
const personal = { ...store, storeType: 'personal', modules: { money: false, tasks: false } };
for (const id of ['supervisor', 'close', 'finance', 'books', 'staff', 'followup']) {
  assert.deepEqual(labels(id, personal, board, null), ["Today's plan"]);
}
for (const [date, active, expected] of [[14,true,false],[15,true,true],[18,true,true],[19,true,false],[16,false,false]]) {
  const templates = [{ active, fallback: 'label-exp:test', anchorDate: '2026-12-' + date }];
  assert.equal(labels('staff', store, { ...board, templates }).includes('Expiring soon'), expected);
}
