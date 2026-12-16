// Run against PREVIEW_PORT=31997 npm run preview. Never reads live data.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { pathToRegexp } = require('path-to-regexp-updated');
const base = 'http://127.0.0.1:31997';
const rules = require('../vercel.json').headers.filter(r => r.headers.some(h => h.key === 'X-Frame-Options'));
function policy(path) {
  const match = rules.filter(r => pathToRegexp(r.source).test(path));
  assert.equal(match.length, 1);
  return match[0].headers.find(h => h.key === 'X-Frame-Options').value;
}
for (const path of ['/crew', '/login', '/api/stores', '/signup', '/']) assert.equal(policy(path), 'DENY');
async function test(browser, width) {
  const p = await browser.newPage({ viewport:{width,height:900}, serviceWorkers:'block' });
  const errors = [];
  p.setDefaultTimeout(6500);
  p.on('pageerror', e => errors.push(e.message));
  p.on('popup', () => errors.push('new tab'));
  let unavailable = false, disabled = false;
  await p.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin === base && u.pathname === '/api/onboarding/whatsapp') return disabled ? route.fulfill({json:{connected:false,linkingReady:false}}) : unavailable ? route.fulfill({status:403,json:{error:'Access denied'}}) : route.fulfill({json:{connected:true,ending:'0142'}});
    if (u.origin === base && u.pathname.endsWith('/whatsapp-group-provision')) return route.fulfill({json:{
      canManage:true,activeGroups:[{whatsappGroupId:'demo'}],
      provision:{status:'LINKED',whatsappGroupId:'demo',inviteLink:'https://chat.whatsapp.com/example'}
    }});
    if (u.origin !== base || req.method() !== 'GET') return route.abort();
    if (req.resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    await route.fulfill({response, headers:{...response.headers(),'x-frame-options':policy(u.pathname)}});
  });
  const menu = async () => { if (width <= 1050) await p.click('#showNav'); };
  const clickNav = async sel => { await menu(); await p.click(sel); };
  const chat = p.locator('#crewForm textarea');
  const shot = async name => {
    if (process.env.SHOTS) await p.screenshot({path:process.env.SHOTS+'/'+name+'-'+width+'.png',animations:'disabled'});
  };
  const frame = p.frameLocator('#workspaceEditor');
  async function check(selector) {
    await frame.locator(selector).first().waitFor();
    assert.equal(await frame.locator('#opsaiRail,#opsaiTabBar').count(), 0);
    assert.equal(await chat.inputValue(), 'Draft stays here');
    assert(await chat.isVisible());
    assert.equal(p.url(), base+'/crew?storeId=S001');
    assert.equal(p.context().pages().length,1);
    assert.equal(await frame.locator('#storeSelect:visible').count(),0);
  }
  try {
    await p.goto(base+'/crew?storeId=S001');
    await chat.fill('Draft stays here');
    await clickNav('#settingsLink');
    await p.click('.workspaceSettings a[href*="admin-store"]');
    await check('#admin-store.is-open');
    await shot('business-editor');
    await p.click('#editorBack');
    await p.locator('.workspaceSettings').waitFor();
    await p.click('.workspaceSettings a[href*="billing"]');
    await check('#planCard');
    await p.click('#editorBack');
    await p.click('.workspaceSettings a[href*="onboarding"]');
    await check('#setupPanel');
    await p.click('#closeTool');
    await clickNav('[data-destination=team]');
    await check('.admin-home');
    await frame.locator('a[href*="admin-vendors"]').first().click();
    await check('#admin-vendors.is-open');
    await p.click('#editorBack');
    await check('.admin-home');
    await frame.locator('a[href*="admin-people"]').first().click();
    await check('#admin-people.is-open');
    await p.click('#editorBack');
    await check('.admin-home');
    await p.click('#closeTool');
    await clickNav('[data-destination=more]');
    await check('a[href*="/crew"]');
    await frame.locator('a[href*="/today"]').first().click();
    await check('main#app');
    await p.click('#editorBack');
    await check('a[href*="/crew"]');
    await frame.locator('a[href*="/crew"]').first().click();
    await p.locator('#toolPanel').waitFor({state:'hidden'});
    await clickNav('[data-destination=dashboard]');
    await check('#dashboardPage');
    assert(await frame.locator('#menuToggle').isHidden());
    await shot('dashboard-editor');
    await frame.locator('#editorInbox').click();
    await check('#inboxPage');
    await p.click('#closeTool');
    for (const [index, selector] of ['#admin-people.is-open','#content .card','#content .card','#dashboardPage'].entries()) {
      if (width <= 1050) await menu();
      await p.locator('#channelDock a').nth(index).click();
      if (index === 0) {
        await p.getByText(/Owner number ending in 0142/).waitFor();
        await p.getByText('Copy invite link', {exact:true}).waitFor();
        await p.click('.workspaceSettings a[href*="admin-people"]');
      }
      await check(selector);
      await p.click('#closeTool');
    }
    disabled = true;
    await menu();
    await p.locator('#channelDock a').first().click();
    await p.getByText('Setup unavailable', {exact:true}).waitFor();
    assert.equal(await p.locator('.waLink input').count(), 0);
    await shot('link-disabled');
    disabled = false;
    await p.click('#closeTool');
    unavailable = true;
    await menu();
    await p.locator('#channelDock a').first().click();
    await p.getByText('Unable to verify').waitFor();
    assert.equal(await p.locator('.waLink input').count(), 0);
    unavailable = false;
    await p.getByText('Start again', {exact:true}).click();
    await p.getByText(/Owner number ending in 0142/).waitFor();
    await p.click('#closeTool');
    for(const [key, selector] of Object.entries({sales:'#salesPage', invoices:'#invoicesPage',expenses:'#expensesPage',summary:'#summaryPage',tasks:'#admin-tasks.is-open',schedules:'#admin-shifts.is-open'})) {
      await clickNav('[data-tool="'+key+'"]');
      await p.click('#fullTool');
      await check(selector);
      await p.click('#closeTool');
    }
    assert.deepEqual(errors,[]);
    console.log(width,'passed');
  } catch(e) {
    await shot('editor-failure');
    console.log(width,errors,p.frames().map(f=>f.url()),(await p.locator('#toolBody').innerText()).slice(0,120));
    if (p.frames()[1]) console.log((await p.frames()[1].locator('body').innerText()).slice(0,250));
    throw e;
  } finally { await p.close(); }
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome'});
  try { for(const width of [1440,390,900]) await test(browser,width); }
  finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
