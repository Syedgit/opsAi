// Run with Playwright and Chrome available. Intercept all API traffic, including chat.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const base = 'http://127.0.0.1:3000';
const stores = ['Second shop', 'Harbor Market'].map((storeName, i) => ({
  storeName,
  storeId: 'S00' + (i + 1),
  role: 'OWNER',
  modules: {},
}));
const agents = {
  leadName: 'Zar',
  supervisor: { id: 'supervisor', role: 'Operations lead' },
  catalog: [
    { id: 'finance', name: 'Jules', role: 'Finance', enabled: true },
    { id: 'staff', name: 'Sam', role: 'Scheduling', enabled: true },
    { id: 'close', name: 'Mira', role: 'Close', enabled: true },
    { id: 'followup', name: 'Lee', role: 'Follow-up', enabled: false },
  ],
};
const fixture = {
  invoices: [
    {
      id: 'a1',
      data: {
        vendor: 'Orchard Supply',
        invoice_number: '1042',
        amount: 500,
        remaining: 420,
        due_date: '2026-12-15',
        payments: [{ date: '2026-12-10', amount: 80 }],
      },
    },
  ],
  sales: [{ date: '2026-12-13', cash: 920, credit: 3900, deposit: 920 }],
  expenses: [{ data: { description: 'Supplies', amount: 28 } }],
  schedules: [
    {
      data: {
        week_start: '2026-12-13',
        employees: [{ name: 'Casey', shifts: [{ day: 'Monday', start: '08:00', end: '16:00' }] }],
      },
    },
  ],
};
async function test(browser, width) {
  const p = await browser.newPage({
    viewport: { width, height: width < 761 ? 844 : 920 },
    serviceWorkers: 'block',
  });
  p.setDefaultTimeout(15000);
  const errors = [],
    calls = [];
  p.on('pageerror', (err) => errors.push(err.message));
  let mode = 'bill';
  let denied = false, reportMode = 'ready';
  await p.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    if (u.origin !== base) return route.abort();
    if (!u.pathname.startsWith('/api/'))
      return req.method() === 'GET' ? route.continue() : route.abort();
    const key = u.searchParams.get('type');
    const send = (json) => route.fulfill({ json });
    switch (u.pathname) {
      case '/api/auth/me':
        return send({ user: { id: 'test-owner' } });
      case '/api/stores':
        return send({ stores: mode === 'staff' ? stores.map(s => ({ ...s, role: 'STAFF' })) : stores });
      case '/api/stores/tasks':
        return send({ canEdit: mode !== 'staff', today: '2026-12-15', agents,
          runs: [{ title: 'Cooler check', status: 'OPEN', escalated: ['bill', 'task'].includes(mode) }] });
      case '/api/stores/dashboard':
        return send({ storeId: u.searchParams.get('storeId'), today: { sales: 1, invoices: 3 }, pending: 2, needsReview: 1 });
      case '/api/stores/data':
        if (mode === 'staff') errors.push('Staff financial request');
        if (mode === 'task') return send({ invoices: [{ data: { remaining: 55, due_date: '2026-12-17' } }] });
        if (mode === 'missing') return send({ invoices: [{ data: { amount: 444, due_date: '2026-12-15' } }] });
        if (mode === 'sales') return send({ invoices: [{ data: { remaining: 0, due_date: '2026-12-13' } }] });
        if (denied) return route.fulfill({ status: 403, json: {} });
        return send({ [key]: fixture[key] });
      case '/api/stores/summary':
        if (mode === 'staff' || mode === 'forbidden') errors.push('Unexpected financial report');
        if (mode === 'missing') return send({ report: { storeId: 'S001', days: [] } });
        if (u.searchParams.get('period') === 'custom') {
          assert.equal(u.searchParams.get('to'), '2026-12-14');
          return send({ report: { storeId: 'S001', days: [7,8,9,10,11,12,13,14].map(n => ({
            day: '2026-12-' + String(n).padStart(2, '0'), closes: n === 8 ? 0 : 1, sales: n === 14 ? 700 : 1000,
          })) } });
        }
        if (reportMode === 'wrong') return send({ report: { storeId: 'S002', totals: { sales: 999 } } });
        if (reportMode === 'empty') return send({ report: { totals: {}, days: [] } });
        return send({
          report: { label: 'This week', days: [680, 820, 610, 1250, 900, 560, 0].map((sales, i) => ({
            day: '2026-12-' + (14 + i), sales, closes: i === 6 ? 0 : 1, expenses: i === 0 ? 28 : 0, deposits: i === 2 ? 920 : 0,
          })), totals: { sales: 4820, expenses: 28, deposits: 920 } },
        });
      case '/api/stores/ask':
        calls.push(req.postDataJSON());
        if (calls.at(-1).agentId === 'close') return send({ answer: 'Sales are recorded. One invoice is due and one task is still open.' });
        if (calls.length === 1)
          return send({
            answer: 'One invoice is due today.',
            context:
              'open_invoices({}) → ' +
              JSON.stringify({
                openInvoices: [{ vendor: 'Orchard Supply', invoiceNumber: '1042', remaining: 420 }],
              }),
          });
        return send({
          answer:
            calls.at(-1).question === 'what is expiring'
              ? 'No sample dates.'
              : 'You paid $80 on Dec 10. The remaining balance is $420.',
        });
      default:
        errors.push(u.pathname);
        return route.abort();
    }
  });
  const shot = async (name) => {
    if (process.env.SHOTS)
      await p.screenshot({
        path: process.env.SHOTS + '/' + name + '-' + width + '.png',
        animations: 'disabled',
      });
  };
  const menu = async () => {
    if (width <= 1050) await p.click('#showNav');
  };
  const tool = async (key) => {
    await menu();
    await p.click('#workspaceNav [data-tool="' + key + '"]');
  };
  const ta = p.locator('#crewForm textarea');
  const ask = async (text) => {
    await ta.fill(text);
    await p.click('#crewSend');
  };
  try {
    await p.goto(base + '/crew?storeId=S002', { waitUntil: 'domcontentloaded' });
    await ta.waitFor();
    await p.locator('.open-picks button').first().waitFor();
    assert.equal(await p.locator('[data-agent="followup"]').count(), 0);
    await p.getByText('2 pending →').waitFor();
    await p.getByText('$420.00 due today · Orchard Supply', { exact: false }).waitFor();
    assert.equal(calls.length, 0);
    await shot('chat');
    await p.click('.focusAsk');
    assert.match(await ta.inputValue(), /2026-12-15/);
    assert.equal(calls.length, 0);
    await ta.fill('Unsent');
    await p.click('.focusAsk');
    assert.equal(await ta.inputValue(), 'Unsent');
    await ta.fill('');
    await p.click('.focusReview');
    await p.locator('.receipt').waitFor();
    await p.click('#invoiceTag');
    await p.click('#closeTool');
    await p.click('.focusDismiss');
    assert(await p.locator('#focusInsight').isHidden());
    await tool('summary');
    await p.getByText(/No close/).waitFor();
    await p.locator('[data-field="expenses"]').click();
    await p.locator('.dailyChart button').first().click();
    assert.match(await p.locator('.dayDetail').innerText(), /28.00/);
    await p.locator('[data-field="sales"]').click();
    await p.locator('.dailyChart button').nth(3).click();
    await shot('report');
    await p.click('#closeTool');
    await ask('Which bills are due today?');
    await p.click('.replyLink');
    await p.locator('.receipt').waitFor();
    await ask('Has anything been paid?');
    await p.getByText(/You paid/).waitFor();
    assert(calls[1].history.some((turn) => turn.text.includes('1042')));
    await shot('invoice');
    await p.getByText('Ask about payments').click();
    assert.match(await ta.inputValue(), /payments/);
    await ta.fill('');
    assert.equal(calls.length, 2);
    for (const selector of [
      '#crewPhotoBtn',
      '#crewMic',
      '#crewSend',
      '#invoiceTag',
      '#closeTool',
    ]) {
      const box = await p.locator(selector).boundingBox();
      assert(
        box &&
          box.x >= 0 &&
          box.x + box.width <= width + 1 &&
          box.y + box.height <= p.viewportSize().height + 1,
        selector
      );
    }
    await p.click('#invoiceTag');
    await p.click('.backList');
    await p.click('.invoiceRow');
    await p.locator('#invoiceTag').waitFor();
    await p.click('#invoiceTag');
    await ta.fill('Keep this draft');
    await p.locator('#crewPhoto').setInputFiles('public/icon-192.png');
    await p.locator('#crewPhotoPending').waitFor();
    for (const [key, text] of Object.entries({
      sales: '$920.00',
      tasks: 'Cooler check',
      expenses: 'Supplies',
      schedules: 'Casey',
      summary: '$4,820.00',
    })) {
      await tool(key);
      await p.locator('#toolBody').getByText(text, { exact: true }).first().waitFor();
      if (key === 'expenses') await p.getByText('Compare cost').click();
      assert.equal(await ta.inputValue(), 'Keep this draft');
      assert(await p.locator('#crewForm').isVisible());
    }
    assert(await p.locator('#crewPhotoPending').isVisible());
    await p.click('#crewPhotoPending button');
    await p.click('#closeTool');
    await menu();
    await p.click('#workspaceNav [data-agent=close]');
    assert.equal(await p.locator('.shortcuts button').count(), 6);
    const beforeNavigation = calls.length;
    for (const [command, title] of [
      ['Mira, open sales', 'Sales'], ['Show me invoices', 'Invoices'], ['Open tasks', 'Tasks'],
      ['Go to expenses', 'Expenses'], ['Show my schedule', 'Schedule'], ['Open reports', 'Reports'],
    ]) {
      await ask(command);
      await p.locator('#toolTitle').filter({ hasText: title }).waitFor();
      assert.equal(await p.locator('#topLead').getAttribute('data-agent'), 'close');
      assert(await ta.isVisible());
      await p.click('#closeTool');
    }
    assert.equal(calls.length, beforeNavigation);
    await ask('Show me sales, invoices and tasks for today');
    await p.locator('.replyLink[data-tool=sales]').waitFor();
    await p.locator('.replyLink[data-tool=invoices]').waitFor();
    await p.locator('.replyLink[data-tool=tasks]').click();
    await p.locator('#toolBody').getByText('Cooler check').waitFor();
    assert.equal(calls.at(-1).agentId, 'close');
    assert.equal(calls.at(-1).storeId, 'S002');
    await shot('mira-tasks');
    await p.click('#closeTool');
    denied = true;
    await tool('invoices');
    await p.getByText(/Access restricted/).waitFor();
    await p.click('#closeTool');
    await menu();
    await p.click('#workspaceNav [data-agent=finance]');
    assert.equal(await ta.inputValue(), '');
    await ask('what is expiring');
    await p.getByText('No sample dates.').waitFor();
    assert.equal(calls.at(-1).agentId, 'finance');
    assert(!calls.at(-1).history.some((t) => t.text.includes('1042')));
    await menu();
    await p.click('#workspaceNav [data-agent=supervisor]');
    assert.equal(await ta.inputValue(), 'Keep this draft');
    await menu();
    mode = 'task';
    await p.selectOption('#storeSelect', 'S001');
    await p.waitForURL('**/crew?storeId=S001');
    await ta.waitFor();
    assert.equal(await ta.inputValue(), '');
    assert.equal(await p.locator('.msg.you').count(), 0);
    await p.getByText('Second shop · Today').waitFor();
    await p.locator('.focusReview').filter({ hasText: 'Overdue' }).waitFor();
    reportMode = 'wrong';
    await tool('summary');
    await p.getByText('Could not load this view.').waitFor();
    assert(!(await p.locator('#toolBody').innerText()).includes('999'));
    reportMode = 'empty';
    await p.getByText('Retry', { exact: true }).click();
    await p.getByText('Daily figures unavailable.').waitFor();
    assert(!(await p.locator('#toolBody').innerText()).includes('$0.00'));
    await p.click('#closeTool');
    await p.getByText('2 pending →').click();
    await p.locator('.msg.you').waitFor();
    assert.match(calls.at(-1).question, /List each draft/);
    assert.equal(calls.at(-1).storeId, 'S001');
    mode = 'sales';
    await p.reload();
    await p.locator('.focusReview').filter({ hasText: '30% below' }).waitFor();
    await shot('sales-insight');
    for (mode of ['missing', 'forbidden']) {
      const response = p.waitForResponse(r => r.url().includes(mode === 'missing' ? '/api/stores/summary?' : '/api/stores/data?'));
      await p.reload();
      await (await response).finished();
      await ta.waitFor();
      assert(await p.locator('#focusInsight').isHidden());
      assert(await ta.isEditable());
    }
    mode = 'staff';
    await p.reload();
    await p.locator('.blocked').waitFor();
    assert(await p.locator('#focusInsight').isHidden());
    assert.deepEqual(errors, []);
    console.log(width, 'passed');
  } catch (e) {
    await shot('failure');
    console.log(errors, (await p.locator('body').innerText()).slice(-350));
    throw e;
  } finally {
    await p.close();
  }
}
(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const width of [1440, 390, 900]) await test(browser, width);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
