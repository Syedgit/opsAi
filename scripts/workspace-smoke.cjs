// Run with Playwright and Chrome available. Intercept all API traffic, including chat.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const base = 'http://127.0.0.1:3000';
const stores = ['Second shop', 'Harbor Market'].map((storeName, i) => ({
  storeName,
  storeId: 'S00' + (i + 1),
  role: 'OWNER',
  storeType: i ? 'seven_eleven' : 'office',
  modules: { inspection: Boolean(i) },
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
  let inspection = 'empty';
  let mode = 'bill', nightly = false, added = false;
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
      case '/api/stores/S002/whatsapp-group-provision':
        assert.equal(req.method(), 'GET');
        return send({canManage:true,autoProvisionEnabled:false,activeGroups:[]});
      case '/api/onboarding/whatsapp': {
        const body = req.postDataJSON();
        assert.equal(body.storeId, 'S002');
        if (body.action === 'status') return send({connected:false});
        assert.equal(body.phone, '+12025550142');
        if (body.action === 'start') return send({code:'example', expiresAt:Date.now()+300000, href:'https://wa.me/12025550144?text=Connect%20example'});
        assert.equal(body.action,'finish');
        return send({connected:true, ending:'0142'});
      }
      case '/api/auth/me':
        return send({ user: { id: 'test-owner' } });
      case '/api/stores':
        return send({ stores: mode === 'staff' ? stores.map(s => ({ ...s, role: 'STAFF' })) : stores });
      case '/api/stores/tasks':
        if (u.searchParams.get('view') === 'inspection') {
          if (u.searchParams.get('storeId') !== 'S002' || mode === 'staff' || req.method() !== 'GET' || u.searchParams.get('summary') !== '1') errors.push('Unexpected inspection request');
          if (inspection === 'wrong') return send({ storeId: 'S001', percent: 99, issues: [] });
          if (inspection === 'empty') return send({ storeId: 'S002', percent: null, issues: [], pending: 1, untracked: 8 });
          return send({ storeId: 'S002', today: '2026-12-15', previous: { date: '2026-09-08', percent: 68.1 }, percent: 86, earned: 430, possible: 500, atRisk: 70,
            critical: 1, repeats: 1, automatic: 0, pending: 2, untracked: 5, failures: 2,
            issues: [
              { id: 'FS6', title: 'Check milk dispenser labels', critical: true, repeat: true, days: 3, points: 50, reason: 'missed' },
              { id: 'PF6', title: 'Check bun dates', points: 20, reason: 'not done' },
            ], last: { date: '2026-10-13', percent: 72.9, lost: 306 } });
        }
        if (req.method() === 'POST') {
          const data = req.postDataJSON();
          if (u.searchParams.get('storeId') !== 'S002') errors.push('Wrong location');
          if (data.action === 'seven_nightly') nightly = data.enabled;
          else if (data.action === 'seven_labels') { added = true; return send({ message: 'Saved. Creamer 2 expires Dec 18.' }); }
          else errors.push('Unexpected write');
          return send({ success: true });
        }
        return send({ canEdit: mode !== 'staff', today: '2026-12-15', agents, plan: { features: { booksLookups: true } },
          seven: u.searchParams.get('storeId') === 'S002' && mode !== 'staff' ? {
            storeId: 'S002', nightly: nightly ? 'night' : null,
            labels: [{ name: 'Creamer 1', date: '2026-12-16', time: '09:30' }, ...(added ? [{ name: 'Creamer 2', date: '2026-12-18' }] : [])],
          } : undefined,
          templates: [...(nightly ? [{ id: 'night', active: true, scheduleText: '2am daily' }] : []), { active: true, fallback: 'label-exp:sample', anchorDate: '2026-12-16' }],
          runs: [{ title: 'Cooler check', assigned: ['Casey'], status: 'OPEN', escalated: ['bill', 'task'].includes(mode) }] });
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
    await p.goto(base + '/');
    await shot('invoice-hero');
    await p.locator('.appGrid button').first().waitFor();
    for (const name of ['WhatsApp', 'Gmail', 'Google Sheets', 'OpsAI app']) {
      await p.getByRole('button', {name, exact: true}).click();
      assert.equal(await p.locator('.core strong').innerText(), name);
    }
    await p.locator('#ecosystem').evaluate(el => el.scrollIntoView({block:'start',behavior:'instant'}));
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot('apps');
    await p.goto(base + '/crew?storeId=S002', { waitUntil: 'domcontentloaded' });
    await ta.waitFor();
    await p.locator('.open-picks button').first().waitFor();
    assert.equal(await p.locator('[data-agent="followup"]').count(), 0);
    const picks = () => p.locator('#openPicks button').evaluateAll(items => items.map(b => b.dataset.label));
    await p.locator('#openPicks [data-label="Review drafts"]').waitFor();
    assert.deepEqual(await picks(), ["Today's brief", 'Review drafts', 'Flagged items']);
    assert(await p.locator('.open-picks').evaluate(e => e.scrollWidth <= e.clientWidth + 1));
    await p.getByText('$420.00 due today · Orchard Supply', { exact: false }).waitFor();
    inspection = 'ready';
    await p.reload();
    await p.locator('.focusReview').filter({ hasText: '7Clean · Critical' }).waitFor();
    assert.match(await p.locator('.dailyInspection').innerText(), /86% estimated · 2 issues · 2 pending/);
    await shot('proactive');
    await p.click('.focusAsk');
    assert.match(await ta.inputValue(), /FS6.*3 of the last 14 days/);
    assert.equal(calls.length, 0);
    await ta.fill('');
    await p.click('.focusReview');
    await p.getByText(/Up 4.8 percentage points/).waitFor();
    await shot('plan');
    await p.getByText('Ask AI for a plan').click();
    assert.match(await ta.inputValue(), /FS6/);
    assert.equal(calls.length, 0);
    await ta.fill('');
    inspection = 'empty';
    await p.reload();
    await p.getByText('$420.00 due today · Orchard Supply', { exact: false }).waitFor();
    inspection = 'ready';
    assert.equal(calls.length, 0);
    await menu();
    const icons = p.locator('#channelDock a');
    assert.equal(await icons.count(), 4);
    for (const link of await icons.all()) {
      assert(await link.isVisible());
      assert.equal(new URL(await link.getAttribute('href'), base).searchParams.get('storeId'), 'S002');
      await link.locator('img').evaluate(img => img.decode());
    }
    await shot('channels');
    await icons.first().click();
    await p.getByText('Not connected', {exact:true}).waitFor();
    await p.waitForSelector('.waLink input');
    await p.getByText(/Automatic invite links are off/).waitFor();
    await shot('whatsapp');
    await p.click('#closeTool');
    for (const theme of ['Ocean', 'Mint', 'Iris']) {
      await p.click('#themeButton');
      await p.locator('#themeOptions [data-theme="' + theme + '"]').click();
      assert.equal(await p.locator('body').getAttribute('data-theme'), theme);
    }
    await p.click('#themeButton');
    await shot('theme');
    await p.keyboard.press('Escape');
    assert(await p.locator('#themeOptions').isHidden());
    await shot('chat');
    await p.click('#crewPhotoBtn');
    await shot('photo-options');
    await p.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {configurable:true, value:async () => {throw new Error('Denied');}});
    });
    await p.click('#openCamera');
    await p.getByText(/Camera unavailable/).waitFor();
    await p.evaluate(() => { delete navigator.mediaDevices.getUserMedia; });
    await p.click('#openCamera');
    await p.waitForSelector('#takePicture:enabled');
    const track = await p.locator('#captureDialog video').evaluateHandle(v => v.srcObject.getVideoTracks()[0]);
    await p.click('#takePicture');
    await p.waitForSelector('#crewPhotoPending');
    assert.equal(await track.evaluate(t => t.readyState), 'ended');
    await p.click('#crewPhotoClear');
    await p.evaluate(async () => {
      const png = await (await fetch('/icon-192.png')).blob();
      Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{read:async () => [new ClipboardItem({'image/png':png})]}});
    });
    await p.click('#crewPhotoBtn');
    await p.click('#pastePhoto');
    await p.waitForSelector('#crewPhotoPending');
    await p.click('#crewPhotoClear');
    await p.evaluate(() => { delete navigator.clipboard; });
    await ta.fill('Draft caption');
    await ta.evaluate(async input => {
      const png = await (await fetch('/icon-192.png')).blob();
      const data = new DataTransfer();
      data.items.add(new File([png], 'example.png', {type:'image/png'}));
      input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data, bubbles:true,cancelable:true}));
    });
    await p.waitForSelector('#crewPhotoPending');
    assert.equal(await ta.inputValue(), 'Draft caption');
    await p.click('#crewPhotoClear');
    await ta.fill('');
    await p.click('#crewPhotoBtn');
    const chooser = p.waitForEvent('filechooser');
    await p.click('#browsePhoto');
    await (await chooser).setFiles('public/icon-192.png');
    await p.waitForSelector('#crewPhotoPending');
    await p.click('#crewPhotoClear');
    assert.equal(calls.length, 0);
    if (process.env.CAPTURE_ONLY) {
      assert.deepEqual(errors, []);
      console.log(width, 'capture passed');
      return;
    }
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
    const toolNames = () => p.locator('#workspaceNav [data-tool]').allTextContents();
    const originalTools = await toolNames();
    await menu();
    await p.click('#settingsLink');
    await p.locator('.workspaceSettings').waitFor();
    assert.deepEqual(await toolNames(), originalTools);
    assert.equal(await ta.inputValue(), 'Keep this draft');
    assert(await p.locator('#crewPhotoPending').isVisible());
    assert.equal(new URL(p.url()).pathname, '/crew');
    assert.equal(await p.locator('.workspaceSettings a[href*="storeId=S002"]').count(), 10);
    assert.equal(await p.locator('.workspaceSettings a[href*="admin-shifts"]').count(), 1);
    await shot('settings');
    const beforeConnect = calls.length;
    await p.click('.waLink summary');
    await p.fill('.waLink input', '+12025550142');
    await p.click('.waLink button[type=submit]');
    await p.waitForSelector('.waLink a');
    if (width <= 760) {
      assert(await p.locator('.waLink canvas').isHidden());
      assert(await p.locator('.waLink a').isVisible());
    }
    assert(await p.locator('.waLink canvas').evaluate(c => c.width > 100 && c.getContext('2d').getImageData(20,20,1,1).data[0] < 100));
    await shot('connect');
    await p.getByText(/Owner number ending in 0142/).waitFor();
    assert.equal(await ta.inputValue(),'Keep this draft');
    assert.equal(calls.length, beforeConnect);
    await p.click('#crewPhotoPending button');
    await p.click('#closeTool');
    await menu();
    await p.click('#workspaceNav [data-agent=close]');
    assert.deepEqual(await picks(), ['Yesterday’s sales', 'Review drafts', 'Flagged items']);
    const beforeNavigation = calls.length;
    for (const [command, title] of [
      ['Mira, open sales', 'Sales'], ['Show me invoices', 'Invoices'], ['Open tasks', 'Tasks'],
      ['Go to expenses', 'Expenses'], ['Show my schedule', 'Schedule'], ['Open reports', 'Reports'], ['Open settings', 'Settings'],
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
    await p.getByText('Scheduled · Casey').waitFor();
    await p.locator('.readiness summary').click();
    await p.getByText('FS6 · Critical · Repeat · missed').waitFor();
    assert.match(await p.locator('.readiness').innerText(), /306 points lost/);
    assert.equal(new URL(await p.locator('.readiness a').getAttribute('href'), base).searchParams.get('storeId'), 'S002');
    assert(await p.locator('.readiness').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await shot('inspection');
    inspection = 'wrong';
    await p.getByText('Enable nightly check').click();
    await p.getByText('Pause nightly check').waitFor();
    await p.getByText('Retry inspection').waitFor();
    assert(!(await p.locator('.readiness').innerText()).includes('99%'));
    inspection = 'empty';
    await p.getByText('Retry inspection').click();
    await p.getByText('Awaiting checks').waitFor();
    assert(!(await p.locator('.readiness').innerText()).includes('0%'));
    inspection = 'ready';
    await p.getByText('Add labels').click();
    await p.getByLabel('Products and printed expiry dates').fill('Creamer 2 expires 2026-12-18');
    await p.getByText('Save labels').click();
    await p.getByText('Saved. Creamer 2 expires Dec 18.').waitFor();
    assert(await p.locator('.labelInventory').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await shot('mira-tasks');
    await p.click('#closeTool');
    denied = true;
    await tool('invoices');
    await p.getByText(/Access restricted/).waitFor();
    await p.click('#closeTool');
    await menu();
    await p.click('#workspaceNav [data-agent=finance]');
    assert.equal(await ta.inputValue(), '');
    assert.deepEqual(await picks(), ['Bills due', 'Expenses', 'Flagged items']);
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
    assert.equal(await p.locator('body').getAttribute('data-theme'), 'Iris');
    assert.equal(new URL(await p.locator('#channelDock a').first().getAttribute('href'), base).searchParams.get('storeId'), 'S001');
    await p.locator('.focusReview').filter({ hasText: 'Overdue' }).waitFor();
    await tool('tasks');
    await p.locator('#toolBody').getByText('Cooler check').waitFor();
    assert.equal(await p.locator('.labelInventory,.readiness,.dailyInspection').count(), 0);
    await p.click('#closeTool');
    reportMode = 'wrong';
    await tool('summary');
    await p.getByText('Could not load this view.').waitFor();
    assert(!(await p.locator('#toolBody').innerText()).includes('999'));
    reportMode = 'empty';
    await p.getByText('Retry', { exact: true }).click();
    await p.getByText('Daily figures unavailable.').waitFor();
    assert(!(await p.locator('#toolBody').innerText()).includes('$0.00'));
    await p.click('#closeTool');
    assert.equal((await picks())[0], 'Office brief');
    await p.locator('#openPicks [data-label="Review drafts"]').click();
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
    assert(await p.locator('#settingsLink').isHidden());
    assert.deepEqual(await picks(), []);
    assert.equal(await p.locator('#channelDock a').count(), 0);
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
  const browser = await chromium.launch({ channel: 'chrome', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    for (const width of [1440, 390, 900]) await test(browser, width);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
