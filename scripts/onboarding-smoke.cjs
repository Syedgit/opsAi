// Run with node -r ts-node/register/transpile-only scripts/onboarding-smoke.cjs
// Read the UI locally and intercept every API call before it reaches the server.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { storeTypeOptions, StoreSetupSchema, suggestTasks } = require('../lib/tasks/storeSetup');
const { dashboardModules } = require('../lib/businessProfile');
const types = storeTypeOptions().map(t => ({ ...t, modules: dashboardModules(t.id, t.defaults.fuel) }));
const base = 'http://localhost:3000';
async function run(browser, width) {
  const p = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers:'block' });
  p.setDefaultTimeout(4000);
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  let saved;
  await p.route('**/*', route => {
    const r = route.request(), u = new URL(r.url());
    if (u.origin !== base) return route.abort();
    const reply = json => route.fulfill({ json });
    if (u.pathname === '/api/auth/me') return reply({ name:'Test' });
    if (u.pathname === '/api/onboarding/status') return reply({ success:true, needsOnboarding:true });
    if (u.pathname === '/api/onboarding/complete-store') {
      assert(!r.postDataJSON().ownerPhoneE164);
      return reply({success:true,storeId:'TEST'});
    }
    if (u.pathname === '/api/onboarding/whatsapp') {
      assert.equal(r.postDataJSON().action, 'status');
      return reply({connected:true, ending:'0142'});
    }
    if (u.pathname === '/api/stores/tasks' && u.searchParams.get('storeId') === 'TEST') {
      if (r.method() === 'GET') return reply({storeTypes:types});
      const body = r.postDataJSON();
      const setup = StoreSetupSchema.parse(body.setup);
      const suggestions = suggestTasks(setup).map(t => ({...t,...t.template}));
      if (body.action === 'setup_preview') return reply({suggestions});
      if (body.action === 'setup_apply') {
        saved = body;
        return reply({added:body.presetIds.length});
      }
    }
    if (u.pathname.startsWith('/api/') || r.method() !== 'GET') return route.abort();
    return route.continue();
  });
  async function check(name) {
    assert(await p.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1),name);
    if (process.env.SHOTS) await p.screenshot({path:process.env.SHOTS+'/'+name+'-'+width+'.png',fullPage:true});
  }
  await p.goto(base+'/onboarding');
  await p.fill('#storeName','Example Co');
  assert(await p.isHidden('#verifiedPhone'));
  await p.click('#submitBtn');
  await p.waitForSelector('[data-type]');
  assert.equal(await p.locator('[data-type]').count(),types.length);
  await check('categories');
  for (const t of types) {
    await p.click('[data-type="'+t.id+'"]');
    await p.click('#profileNext');
    await p.waitForSelector('#tasksPanel.active');
    if (t.id==='construction') await check('construction');
    if (t.id==='clinic') assert(!/cash|fuel|pump|7Clean/i.test(await p.innerText('#tasksBody')));
    if (t.id==='seven_eleven') assert.match(await p.innerText('#tasksBody'),/7-Eleven/);
    await p.click('#tasksBackBtn');
    await p.click('[data-change-family]');
  }
  await p.click('[data-type=handyman]');
  await p.fill('#opensAt','09:00');
  await p.click('#profileNext');
  await p.click('#tasksSaveBtn');
  await p.waitForSelector('#doneTitle');
  await p.click('#doneConnection .waLink summary');
  await p.getByText(/Owner number ending in 0142/).waitFor();
  assert(await p.isHidden('#doneConnection input'));
  assert.equal(saved.setup.shifts[0].start,'09:00');
  assert.equal(saved.presetIds.length,3);
  await p.reload();
  await p.fill('#storeName','Test');
  assert(await p.isHidden('#verifiedPhone'));
  await p.click('#submitBtn');
  await p.click('[data-type=construction]');
  await p.click('#profileNext');
  await p.check('#customize');
  await p.click('#tasksSaveBtn');
  await p.waitForSelector('#sampleInvoice');
  assert(await p.isHidden('#sampleCloseBlock'));
  assert.deepEqual(errors,[]);
  await p.close();
  console.log(width,types.length,'categories passed');
}
(async()=>{
  const b=await chromium.launch({channel:'chrome'});
  try {for(const width of [1440,390,320]) await run(b,width);}
  finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
