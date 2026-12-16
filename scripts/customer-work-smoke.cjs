// Chrome + localhost assets only. No network APIs, auth secrets or database.
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { chromium } = require('playwright');
const { workAccess, workCommand, saveWork, listWork } = require('../lib/customerWork');
const { defaultSetup } = require('../lib/tasks/storeSetup');
const { customerWorkspace } = require('../lib/businessProfile');
const base = 'http://localhost:3000';
const stores = ['construction', 'handyman', 'barber', 'clinic', 'other'].map((storeType, i) => ({
  storeId: 'S90' + i, storeName: ['Elm Builders', 'Home Repair', 'Studio', 'Clinic', 'Service'][i],
  storeType, role: 'OWNER', customerWorkspace: customerWorkspace(storeType), modules: {},
}));
function memory() {
  const rows = [];
  function matches(row, where) {
    return Object.entries(where).every(([key, value]) => {
      if (key === 'AND') return value.every(w => matches(row, w));
      if (key === 'OR') return value.some(w => matches(row, w));
      if (key === 'payloadJson') return isDeepStrictEqual(value.path ? row[key][value.path[0]] : row[key], value.equals);
      return row[key] === value;
    });
  }
  return {
    rows,
    userStore: { findFirst({ where: { storeId, userId } }) {
      const store = stores.find(s => s.storeId === storeId);
      if (!store || userId === 'stranger') return null;
      return {
        role: userId === 'expired' ? 'OWNER' : userId,
        store: { active: true, setupJson: defaultSetup(store.storeType) },
        user: { isActive: true, planStatus: userId === 'expired' ? 'expired' : 'active' },
      };
    } },
    pendingActions: {
      findMany: ({ where }) => rows.filter(row => matches(row, where)),
      findFirst: ({ where }) => rows.find(row => matches(row, where)),
      create({ data }) {
        if (rows.some(r => r.actionId === data.actionId)) throw Object.assign(new Error('Duplicate'), { code: 'P2002' });
        rows.push(data);
      },
      updateMany({ where, data }) {
        const found = rows.filter(row => matches(row, where));
        found.forEach(row => Object.assign(row, data));
        return { count: found.length };
      },
    },
  };
}
const paper = () => ({
  storeId: 'S900', actionId: randomUUID(), type: 'UNKNOWN', status: 'CONFIRMED',
  payloadJson: { _kind: 'record', place: 'quote', title: 'Paint deck', party: 'Casey', amount: null },
});
async function scopeChecks() {
  const db = memory();
  for (const actor of ['STAFF', 'stranger', 'expired']) await assert.rejects(workAccess(db, actor, 'S900'), { status: 403 });
  await assert.rejects(workAccess(db, 'OWNER', 'S903'), { status: 403 });
  const first = await workAccess(db, 'OWNER', 'S900');
  const second = await workAccess(db, 'MANAGER', 'S901');
  const barber = await workAccess(db, 'OWNER', 'S902');
  assert.equal((await workAccess(db, 'OWNER', 'S904')).projects, true);
  const contact = { action: 'customer', requestId: randomUUID(), name: 'Casey', contact: '', notes: '' };
  const customer = await saveWork(db, first, workCommand.parse(contact));
  await assert.rejects(saveWork(db, first, contact), { code: 'P2002' });
  assert.deepEqual((await listWork(db, second)).items, []);
  const doc = paper();
  doc.payloadJson.amount = 170;
  doc.payloadJson.needs_review = ['amount'];
  db.rows.push(doc);
  assert.equal((await listWork(db, first)).sources[0].amount, null);
  const cmd = workCommand.parse({ action: 'quote', customerId: customer.id, sourceId: doc.actionId,
    requestId: randomUUID(), title: 'Paint deck', date: null, lines: [{ label: 'Finish', cents: 1010 }, { label: 'Labor', cents: 2090 }] });
  for (const cents of [null, undefined, -1, 1.1]) assert(!workCommand.safeParse({ ...cmd, lines: [{ label: 'Item', cents }] }).success);
  assert(!workCommand.safeParse({ ...cmd, date: '2026-02-29' }).success);
  await assert.rejects(saveWork(db, barber, cmd), { status: 403 });
  await assert.rejects(saveWork(db, second, cmd), { status: 404 });
  const other = await saveWork(db, second, contact);
  await assert.rejects(saveWork(db, second, { ...cmd, customerId: other.id }), { status: 409 });
  const quote = await saveWork(db, first, cmd);
  assert.equal(quote.totalCents, 3100);
  assert(!('history' in quote));
  assert.deepEqual((await listWork(db, first)).sources, []);
  await assert.rejects(saveWork(db, first, { ...cmd, requestId: randomUUID() }), { code: 'P2002' });
  const accept = { action: 'accept', id: quote.id, revision: 1, date: null };
  await assert.rejects(saveWork(db, second, accept), { status: 404 });
  await saveWork(db, first, accept);
  await assert.rejects(saveWork(db, first, accept), { status: 409 });
  assert.equal(db.rows.at(-1).payloadJson.history.length, 2);
  console.log('Role, store, amounts, duplicate, source and revision checks passed.');
}
async function check(browser, width) {
  const p = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  p.setDefaultTimeout(6000);
  const db = memory(), errors = [];
  db.rows.push(paper());
  let fail = 0;
  p.on('pageerror', e => errors.push(e.message));
  await p.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), storeId = url.searchParams.get('storeId');
    const send = (json, status = 200) => route.fulfill({ json, status });
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith('/api/')) return req.method() === 'GET' ? route.continue() : route.abort();
    switch (url.pathname) {
      case '/api/auth/me': return send({ user: { id: 'OWNER' } });
      case '/api/stores': return send({ stores });
      case '/api/stores/tasks': return send({ canEdit: true, today: '2026-12-15', runs: [], templates: [],
        agents: { leadName: 'Zar', catalog: [], supervisor: { id: 'supervisor', role: 'Operations' } } });
      case '/api/stores/dashboard': return send({ storeId, today: {}, pending: 0 });
      case '/api/stores/summary': return send({ report: { storeId, days: [], totals: {} } });
      case '/api/stores/data': return send({ invoices: [] });
      case '/api/stores/work': {
        if (fail) return send({}, fail);
        const scope = await workAccess(db, 'OWNER', storeId);
        if (req.method() === 'GET') return send(await listWork(db, scope));
        const item = await saveWork(db, scope, workCommand.parse(req.postDataJSON()));
        return send({ storeId, item });
      }
      default: errors.push(url.pathname); return route.abort();
    }
  });
  const click = name => p.getByRole('button', { name, exact: true }).click();
  const desk = p.locator('.serviceDesk');
  const visible = text => desk.getByText(text, { exact: true }).waitFor();
  const go = async id => {
    await p.goto(base + '/crew?storeId=' + id);
    await p.locator('#crewForm textarea').waitFor();
  };
  const fits = async () => assert(await p.locator('#toolBody').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  try {
    await go('S900');
    fail = 500;
    await p.locator('#openPicks [data-local]').click();
    await visible('Could not load this view.');
    fail = 403;
    await click('Retry');
    await visible('Access restricted');
    await p.click('#closeTool');
    fail = 0;
    await p.locator('#openPicks [data-local]').click();
    await visible('No quotes yet.');
    await desk.locator('summary').last().click();
    await desk.locator('details button').click();
    await visible('Estimate · Amount needed');
    await click('Cancel');
    await p.locator('#crewForm textarea').fill('Quote for Alex: Install sink $125.50');
    await p.click('#crewSend');
    await visible('Estimate · $125.50');
    await click('Cancel');
    await p.locator('#crewForm textarea').fill('Quote for Alex: Paint bathroom, materials $250, labor $800');
    await p.click('#crewSend');
    await visible('Estimate · $1,050.00');
    await fits();
    await click('+ Add customer');
    assert.equal(await desk.getByLabel('Customer name').inputValue(), 'Alex');
    await desk.getByLabel(/Notes/).fill('Private preference');
    await click('Save customer');
    await click('Review quote');
    await visible('Total · $1,050.00');
    assert.equal(db.rows.length, 2);
    await click('Save quote');
    await visible('Open quote');
    await fits();
    if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/estimate-${width}.png`, animations: 'disabled' });
    await p.emulateMedia({ media: 'print' });
    const printed = await p.locator('body').innerText();
    assert(printed.includes('$1,050.00') && !/Private preference|Create job|Log out|View customer history/.test(printed));
    await p.emulateMedia({ media: 'screen' });
    await click('Customer accepted → Create job');
    assert.equal(db.rows.at(-1).payloadJson.stage, 'quote');
    await click('Confirm');
    await click('Mark complete');
    await click('Confirm');
    await visible('Completed');
    await click('View customer history');
    await visible('Paint bathroom');
    await fits();
    assert.deepEqual(db.rows.slice(1).map(row => row.type), ['UNKNOWN', 'UNKNOWN']);
    await go('S902');
    assert.equal(await p.locator('#workspaceNav [data-tool=quotes]').count(), 0);
    await p.locator('#openPicks [data-local]').click();
    await visible('No customers yet.');
    await go('S903');
    assert.equal(await p.locator('#workspaceNav [data-tool=customers],#openPicks [data-local]').count(), 0);
    assert.deepEqual(errors, []);
    console.log(`${width}px: empty, error, denied, import, estimate, print, job and category checks passed.`);
  } finally { await p.close(); }
}
(async () => {
  await scopeChecks();
  const browser = await chromium.launch({ channel: 'chrome' });
  try { for (const width of [1440, 390]) await check(browser, width); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
