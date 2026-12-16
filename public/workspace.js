// Read-only questions. A suggestion never submits a change or a confirmation.
function chatSuggestions(store, board, day, agent, books) {
  if (!store || !['OWNER', 'MANAGER'].includes(store.role) || !(board?.canEdit || board?.canManageOwners)) return [];
  const type = store.storeType || board.setup?.storeType;
  const modules = { ...store.modules, ...board.modules };
  const money = modules.money !== false && books;
  const team = modules.schedules !== false && type !== 'personal';
  const tasks = modules.tasks !== false;
  const runs = tasks && Array.isArray(board.runs) ? board.runs.filter(r => r.status === 'OPEN') : [];
  const overdue = runs.some(r => r.escalated);
  const today = Date.parse(board.today);
  const expiring = tasks && Array.isArray(board.templates) && board.templates.some(t => {
    if (!t.active || !t.fallback?.startsWith('label-exp:')) return false;
    const delta = Date.parse(t.anchorDate) - today;
    return delta >= 0 && delta <= 3 * 86400000;
  });
  const current = day?.storeId === store.storeId ? day : null;
  const shop = ['seven_eleven', 'gas_station', 'convenience'].includes(type);
  const focus = {
    office: 'office priorities and team coverage',
    real_estate: 'showings and follow-ups',
    personal: 'my plan and reminders',
    shipping: 'counter tasks and shift coverage',
    appointments: 'appointments and preparation tasks',
    barber: 'chair preparation, booking checks and rebooking tasks',
    clinic: 'room readiness and supply checks, without patient information',
    handyman: 'service calls, quote follow-up tasks and work photos',
    construction: 'site readiness, estimate follow-up tasks and progress checks',
    gas_station: 'station operations and fuel sales',
    seven_eleven: 'store operations and inspection tasks',
    convenience: 'store operations and vendor bills',
  }[type] || 'business priorities';
  const choices = {
    brief: [({ personal: "Today's plan", office: 'Office brief', real_estate: 'Property brief', shipping: 'Counter brief', appointments: 'Booking brief' })[type] || "Today's brief", 'What needs attention', 'What needs attention today for ' + focus + '? Use only the records available.', 'summary'],
    pending: current?.pending > 0 && ['Review drafts', 'Waiting for review', 'What is waiting for OK? List each draft that still needs a yes.', 'invoices'],
    flagged: current?.needsReview > 0 && ['Flagged items', 'Check saved entries', 'Which saved entries are flagged for review?', 'tasks'],
    expiry: expiring && ['Expiring soon', 'Check product dates', 'What is expiring?', 'schedules'],
    tasks: runs.length && [overdue ? 'Overdue tasks' : 'Open tasks', 'Check unfinished work',
      overdue ? 'Which overdue tasks need attention today?' : 'Which tasks are still open today?', 'tasks'],
    shifts: team && ["Today's shifts", 'Check coverage', 'Who is scheduled to work today?', 'schedules'],
    sales: money && shop && ["Yesterday’s sales", 'Review the close', 'What were yesterday’s confirmed sales and deposits?', 'sales'],
    fuel: money && modules.fuel && ['Fuel sales', 'Gallons and commission', 'What were yesterday’s confirmed fuel gallons and commission?', 'sales'],
    bills: money && ['Bills due', 'Check balances', 'Which unpaid invoices are due this week?', 'invoices'],
    expenses: money && ['Expenses', 'This week’s costs', 'What expenses were recorded this week?', 'expenses'],
    report: money && ['Weekly report', 'Review performance', 'How did the business perform this week?', 'summary'],
    reminders: tasks && board.templates?.some(t => t.active && !t.fallback?.startsWith('label-exp:')) &&
      ['Reminders', 'Check the schedule', 'Which task reminders are active?', 'tasks'],
  };
  const priority = {
    supervisor: ['brief', 'pending', 'flagged', 'expiry', 'tasks', 'fuel', 'sales', 'shifts'],
    close: ['fuel', 'sales', 'pending', 'flagged', 'expiry', 'tasks', 'report', 'brief'],
    finance: ['bills', 'expenses', 'flagged', 'report', 'pending', 'brief'],
    books: ['report', 'bills', 'pending', 'flagged', 'expenses', 'brief'],
    staff: ['tasks', 'shifts', 'expiry', 'reminders', 'brief'],
    followup: ['tasks', 'expiry', 'pending', 'flagged', 'bills', 'reminders', 'brief'],
  };
  return (priority[agent] || priority.supervisor).map(key => choices[key]).filter(Boolean).slice(0, 3);
}

// Read-only companion to the existing crew thread. Full editors keep their original routes.
function createWorkspace({ switchAgent }) {
  const byId = (id) => document.getElementById(id);
  const panel = byId('toolPanel');
  const body = byId('toolBody');
  const nav = byId('workspaceNav');
  const mobile = matchMedia('(max-width: 760px)');
  const compact = matchMedia('(max-width: 1050px)');
  const tools = {
    customers: ['Customers', 'M15 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M3 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2 M18 6h5 M20.5 3.5v5'],
    quotes: ['Quotes', 'M5 3h14v18l-4-2-3 2-3-2-4 2z M9 8h6 M9 12h4'],
    jobs: ['Jobs', 'M3 7h18v13H3z M8 7V4h8v3 M3 12h18 M10 12v2h4v-2'],
    sales: ['Sales', 'M4 20v-6h3v6zm7 0V9h3v11zm7 0V4h3v16z'],
    invoices: ['Invoices', 'M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7m-7 4h5'],
    expenses: ['Expenses', 'M3 7h17v13H3z M3 7l14-4v4 M21 11h-6v5h6z'],
    tasks: ['Tasks', 'M9 4H4v16h16V9 M9 11l3 3 9-10'],
    schedules: ['Schedule', 'M3 5h18v16H3z M3 10h18 M7 3v4m10-4v4 M7 14h2m4 0h2'],
    summary: ['Reports', 'M10 3a9 9 0 1 0 11 11H10z M14 2v8h8a9 9 0 0 0-8-8z'],
  };
  const dollar = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const money = (n) => (Number.isFinite(n) ? dollar.format(n) : '—');
  const date = (value) => String(value || '').slice(0, 10);
  const icon = (key) =>
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + tools[key][1] + '"/></svg>';
  const available = new Set();
  let store, active, request, selected, lastFocus;

  function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  function button(label, click, cls) {
    const el = node('button', label, cls);
    el.type = 'button';
    el.onclick = click;
    return el;
  }
  function url(path, params = {}) {
    return path + '?' + new URLSearchParams({ storeId: store.storeId, ...params });
  }
  function workspaceLink(label, href) {
    const link = node('a', label + ' ›');
    link.href = href;
    return link;
  }
  function avatar(id) {
    const colors = {
      supervisor: '#ffdfb6',
      finance: '#dcd6ff',
      staff: '#c2e7ff',
      books: '#f8cccf',
      close: '#aee9da',
      followup: '#ffdf87',
    };
    const bg = colors[id] || '#c3eee3';
    const long = ['finance', 'close', 'followup'].includes(id);
    return (
      '<svg class="portrait" aria-hidden="true" viewBox="0 0 48 48">' +
      '<rect width="48" height="48" fill="' +
      bg +
      '"/>' +
      (long ? '<path fill="#342437" d="M8 38Q5 5 24 4Q43 5 40 38Z"/>' : '') +
      '<path fill="' +
      (long ? '#664895' : '#125d62') +
      '" d="M5 49Q7 35 24 35T43 49"/>' +
      '<path fill="#dc915d" d="M19 30h10v7q-5 6-10 0"/><rect x="12" y="9" width="24" height="26" rx="12" fill="#f6b67c"/>' +
      '<path fill="#39272a" d="M12 23Q6 12 14 9Q18 1 30 5Q41 6 36 23L32 14Q24 18 15 15Z"/>' +
      (id === 'supervisor'
        ? '<path fill="#39272a" d="M12 22q12 17 24 0Q35 36 24 36T12 22"/>'
        : '') +
      '<g fill="#30232b"><circle cx="19" cy="21" r="1.4"/><circle cx="29" cy="21" r="1.4"/></g>' +
      '<path fill="none" stroke="#883d30" stroke-width="1.4" d="M21 26q3 3 6 0"/>' +
      (['staff', 'books'].includes(id)
        ? '<g stroke="#192d42" fill="none"><circle cx="19" cy="21" r="4"/><circle cx="29" cy="21" r="4"/><path d="M23 21h2"/></g>'
        : '') +
      '</svg>'
    );
  }
  function drawer(open) {
    const show = open && compact.matches;
    document.body.classList.toggle('navOpen', show);
    byId('shade').hidden = !show;
    byId('showNav').setAttribute('aria-expanded', String(show));
    byId('rail').inert = compact.matches && !show;
    byId('conversation').inert = panel.inert = show;
    if (show) byId('hideNav').focus();
    else if (compact.matches) byId('showNav').focus();
  }
  // Only existing, same-origin editors can occupy the panel. Keep the conversation mounted.
  const initialEditor = new URLSearchParams(location.search).get('editor');
  const editors = new Map([
    ['/dashboard', 'Dashboard'], ['/tasks', 'Team & setup'], ['/more', 'More'],
    ['/today', 'Today'], ['/billing', 'Plan and usage'], ['/onboarding', 'Add a business'],
    ['/pricing', 'Pricing'],
  ]);
  const back = byId('editorBack');
  const trail = [];
  function resetEditor() {
    trail.length = 0;
    back.hidden = true;
    byId('fullTool').hidden = false;
    document.body.classList.remove('editing');
    body.querySelector('#workspaceEditor')?.remove();
  }
  function editor(destination, title, returning = false) {
    const target = new URL(destination, location.href);
    if (target.origin !== location.origin || !editors.has(target.pathname)) return;
    if (target.pathname === '/onboarding' && target.searchParams.has('setup')) target.searchParams.set('setup', store.storeId);
    if (['/dashboard', '/tasks', '/more', '/today'].includes(target.pathname)) {
      target.searchParams.set('storeId', store.storeId);
    }
    if (panel.hidden) lastFocus = document.activeElement;
    drawer(false);
    request?.abort();
    const previous = body.querySelector('#workspaceEditor');
    if (!returning && !panel.hidden) {
      if (previous) trail.push({ href: previous.src, title: previous.title });
      else if (active) trail.push({ key: active });
    }
    if (trail.length > 15) trail.shift();
    active = null;
    highlight();
    panel.hidden = false;
    document.body.classList.add('toolOpen', 'editing', 'expanded');
    const frame = node('iframe');
    frame.id = 'workspaceEditor';
    frame.title = title || editors.get(target.pathname);
    frame.dataset.store = store.storeId;
    byId('toolTitle').textContent = frame.title;
    byId('fullTool').hidden = true;
    back.hidden = !trail.length;
    byId('closeTool').focus();
    frame.openWorkspaceLink = (href, label) => {
      if (!frame.isConnected) return;
      const next = new URL(href, location.href);
      if (next.origin !== location.origin) return;
      const newStore = next.searchParams.get('storeId');
      if (newStore && newStore !== store.storeId) {
        if (target.pathname === '/onboarding') {
          const params = new URLSearchParams({ storeId: newStore });
          if (next.pathname === '/tasks') params.set('editor', next.searchParams.get('panel') === 'admin-shifts' ? 'shifts' : 'team');
          location.assign('/crew?' + params);
        }
        return;
      }
      if (next.pathname === '/crew') {
        const input = document.querySelector('#crewForm textarea');
        const q = next.searchParams.get('q');
        close();
        if (q && input && !input.value.trim() && !selected && byId('crewPhotoPending')?.hidden) {
          input.value = q.slice(0, input.maxLength);
          input.dispatchEvent(new Event('input'));
        }
        input?.focus();
      } else editor(next, label);
    };
    frame.onload = () => {
      if (!frame.isConnected || frame.contentDocument?.documentElement.classList.contains('workspaceEditor')) return;
      const error = node('p', 'This editor could not be loaded.');
      error.append(button('Retry', () => editor(target, title, true), 'replyLink'));
      body.replaceChildren(error);
    };
    frame.src = target.href;
    body.replaceChildren(frame);
  }
  back.onclick = () => {
    const prev = trail.pop();
    if (prev?.key) open(prev.key);
    else if (prev) editor(prev.href, prev.title, true);
    else close();
  };
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (!store || !link || event.defaultPrevented || link.hasAttribute('download')) return;
    const target = new URL(link.href);
    if (target.origin !== location.origin || !editors.has(target.pathname)) return;
    event.preventDefault();
    const name = link.id === 'fullTool' ? byId('toolTitle').textContent :
      link.dataset.tip || link.textContent.trim().replace(/\s*›$/, '');
    editor(target, name);
  });
  function highlight() {
    byId('settingsLink').setAttribute('aria-expanded', String(active === 'settings'));
    nav
      .querySelectorAll('[data-tool]')
      .forEach((el) => el.classList.toggle('chosen', el.dataset.tool === active));
  }
  function close() {
    resetEditor();
    request?.abort();
    if (body.querySelector('.serviceDesk')) body.replaceChildren();
    panel.hidden = true;
    document.body.classList.remove('toolOpen', 'expanded');
    active = null;
    highlight();
    if (lastFocus?.isConnected && !lastFocus.closest('[inert]')) lastFocus.focus();
    else document.querySelector('#crewForm textarea')?.focus();
  }
  function tag() {
    const el = byId('invoiceTag');
    if (!el) return;
    el.hidden = !selected;
    el.textContent = selected ? selected.label + '  ×' : '';
    el.title = 'Remove invoice from chat';
    el.onclick = () => {
      selected = null;
      tag();
    };
  }
  function line(label, value) {
    const el = node('div', null, 'fact');
    el.append(node('span', label), node('strong', value));
    return el;
  }
  function invoice(item) {
    const d = item.data || {};
    const vendor = d.vendor || 'Invoice';
    const number = d.invoice_number ? '#' + d.invoice_number : '';
    const total = d.amount;
    const remaining = d.remaining ?? d.invoice?.remainingDue;
    const balance = Number.isFinite(remaining)
      ? Math.max(0, remaining)
      : d.paid === 'Y'
        ? 0
        : d.paid === 'N' && Number.isFinite(total)
          ? total
          : null;
    return {
      vendor,
      number,
      total,
      balance,
      due: d.due_date || d.invoice?.payBy || d.invoice?.dueDate,
    };
  }
  // One read-only suggestion per visit. Only the owner sending a question invokes AI.
  let insight, insightRequest, insightVisible = false;
  function clearInsight() {
    insightRequest?.abort();
    insight = null;
    showInsight(false);
  }
  function showInsight(visible) {
    insightVisible = visible;
    const box = byId('focusInsight');
    if (!box) return;
    box.hidden = !visible || !insight;
    box.replaceChildren();
    if (box.hidden) return;
    const current = insight;
    const review = button(current.text + ' →', () => open(current.tool, current.ref), 'focusReview');
    review.title = 'Open ' + tools[current.tool][0];
    const ask = button('Ask AI', () => {
      const input = document.querySelector('#crewForm textarea');
      if (!input) return;
      if (input.value.trim() || !byId('crewPhotoPending')?.hidden || selected) {
        input.focus();
        ask.textContent = selected ? 'Remove invoice first' : 'Clear draft first';
        input.addEventListener('input', () => { ask.textContent = 'Ask AI'; }, { once: true });
        return;
      }
      ask.textContent = 'Ask AI';
      input.value = current.question;
      input.dispatchEvent(new Event('input'));
      input.focus();
    }, 'focusAsk');
    const dismiss = button('×', clearInsight, 'focusDismiss');
    dismiss.setAttribute('aria-label', 'Dismiss insight');
    box.append(review, ask, dismiss);
  }
  function isoTime(day) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NaN;
    const ms = Date.parse(day);
    return Number.isFinite(ms) && date(new Date(ms).toISOString()) === day ? ms : NaN;
  }
  let dailyInspection;
  function renderDailyInspection(brief) {
    if (!brief || !dailyInspection || dailyInspection.storeId !== store.storeId) return;
    brief.querySelector('.dailyInspection')?.remove();
    const parts = [];
    const { percent, failures, pending, automatic } = dailyInspection;
    if (Number.isFinite(percent)) parts.push(percent + '% estimated');
    if (automatic) parts.push('Auto-fail risk');
    if (failures) parts.push(failures + (failures === 1 ? ' issue' : ' issues'));
    if (pending) parts.push(pending + ' pending');
    if (!parts.length) return;
    brief.append(button('7Clean · ' + parts.join(' · ') + ' →', () => open('tasks'), 'dailyInspection'));
    brief.hidden = false;
  }
  function inspectionTrend(data) {
    const { previous, last } = data;
    if (!Number.isFinite(previous?.percent) || !Number.isFinite(last?.percent)) return '';
    const from = date(previous.date).slice(0, 7), to = date(last.date).slice(0, 7);
    if (!from || !to || from >= to) return '';
    const delta = Math.round((last.percent - previous.percent) * 10) / 10;
    const change = delta === 0 ? 'No change' : (delta > 0 ? 'Up ' : 'Down ') + Math.abs(delta) + ' percentage points';
    return from + ' → ' + to + ' · ' + change;
  }
  function inspectionFocus(data) {
    const issue = data?.issues?.[0];
    if (!issue || !issue.title) return null;
    const risk = issue.automatic ? 'Auto-fail risk' : issue.critical ? 'Critical' : issue.repeat ? 'Repeat' : 'Check';
    const history = issue.days >= 2 ? 'Flagged on ' + issue.days + ' of the last 14 days' :
      issue.lastFinding ? 'Also flagged at the last inspection' : issue.repeat ? 'Repeat finding' : '';
    const standard = /^[A-Z]{1,5}\d{1,4}$/.test(issue.id) ? 'standard ' + issue.id : 'the highest priority inspection issue';
    const facts = [risk, history, Number.isFinite(issue.points) && issue.points > 0 && issue.points + ' points at risk'].filter(Boolean);
    return {
      tool: 'tasks', urgent: issue.automatic || issue.critical, history,
      text: '7Clean · ' + risk + ' · ' + String(issue.title).slice(0, 65),
      question: 'Help me address 7Clean ' + standard + ' today (' + facts.join(', ') +
        '). Review the store’s task and inspection records. Suggest one corrective action and how the next shift can verify it. Advice only.',
    };
  }
  async function findInsight(board) {
    if (!['OWNER', 'MANAGER'].includes(store.role) || !board?.canEdit) return;
    const today = isoTime(board.today);
    if (!Number.isFinite(today)) return;
    const day = 86400000;
    const ago = n => new Date(today - n * day).toISOString().slice(0, 10);
    const controller = insightRequest = new AbortController();
    const { signal } = controller;
    const id = store.storeId;
    async function read(path, params) {
      try {
        const res = await fetch(url(path, params), { signal, cache: 'no-store' });
        if (!res.ok) return null;
        const data = await res.json();
        if (data.storeId && data.storeId !== id) return null;
        return data;
      } catch { return null; }
    }
    function publish(value) {
      if (signal.aborted || store.storeId !== id) return;
      insight = value;
      showInsight(insightVisible);
    }
    const seven = store.storeType === 'seven_eleven' && board.seven?.storeId === id &&
      available.has('tasks') && store.modules?.inspection !== false && board.modules?.inspection !== false;
    const check = seven ? await read('/api/stores/tasks', { view: 'inspection', summary: '1' }) : null;
    if (signal.aborted) return;
    if (id !== store.storeId) return;
    dailyInspection = check?.storeId === id && check.today === board.today && Array.isArray(check.issues) ? check : null;
    renderDailyInspection(document.querySelector('#messages .storeBrief'));
    const focus = inspectionFocus(dailyInspection);
    if (focus?.urgent) return publish(focus);
    const result = available.has('invoices') ? await read('/api/stores/data', { type: 'invoices' }) : null;
    if (signal.aborted) return;
    if (available.has('invoices') && !Array.isArray(result?.invoices)) {
      if (focus) publish(focus);
      return;
    }
    const bills = result?.invoices || [];
    const bill = bills.filter(row => row?.data && row.data.paid !== 'Y' &&
      Number.isFinite(row.data.remaining ?? row.data.invoice?.remainingDue))
      .map(invoice).filter(b => b.balance > 0 && isoTime(b.due) <= today + 3 * day)
      .sort((a, b) => a.due.localeCompare(b.due) || b.balance - a.balance)[0];
    const task = available.has('tasks') && Array.isArray(board.runs) &&
      board.runs.find(r => r?.status === 'OPEN' && r.escalated === true);
    if (focus && (!bill || isoTime(bill.due) > today)) return publish(focus);
    if (task && (!bill || isoTime(bill.due) > today)) {
      publish({ tool: 'tasks', text: 'Overdue · ' + String(task.title || 'Open task').slice(0, 65),
        question: 'Which open tasks are overdue today? What should I check first?' });
      return;
    }
    if (bill) {
      const due = isoTime(bill.due) < today ? 'overdue' : isoTime(bill.due) === today ? 'due today' : 'due ' + bill.due.slice(5);
      publish({ tool: 'invoices', ref: bill.number ? { vendor: bill.vendor, invoiceNumber: bill.number.slice(1) } : null,
        text: money(bill.balance) + ' ' + due + ' · ' + String(bill.vendor).slice(0, 48),
        question: 'Which unpaid invoices are due on ' + bill.due + '? Check the remaining balances and payments before recommending next steps.' });
      return;
    }
    if (!available.has('summary')) return;
    const data = await read('/api/stores/summary', { period: 'custom', from: ago(8), to: ago(1) });
    const report = data?.report;
    if (report?.storeId !== id || !Array.isArray(report.days)) return;
    const amounts = new Map(report.days.filter(d => d?.closes > 0 && Number.isFinite(d.sales) && d.sales > 0)
      .map(d => [d.day, d.sales]));
    const last = amounts.get(ago(1));
    const prior = Array.from({ length: 7 }, (_, i) => amounts.get(ago(i + 2))).filter(Number.isFinite);
    if (!last || prior.length < 4) return;
    const mean = prior.reduce((sum, value) => sum + value, 0) / prior.length;
    const delta = (last - mean) / mean;
    if (Math.abs(delta) < 0.2) return;
    const text = 'Yesterday’s sales ' + Math.round(Math.abs(delta) * 100) + '% ' +
      (delta > 0 ? 'above' : 'below') + ' the prior ' + prior.length + ' recorded days’ average';
    publish({ tool: 'summary', text, ref: { period: 'custom', from: ago(8), to: ago(1) },
      question: 'Yesterday’s sales were ' + money(last) + ' versus ' + money(mean) + ' on average across ' +
        prior.length + ' earlier closes. What do the records show? Separate confirmed facts from possible causes.' });
  }
  function promptButton(label, question, context = null) {
    return button(label, () => {
      const input = document.querySelector('#crewForm textarea');
      if (!input) return;
      if (!input.value.trim() && byId('crewPhotoPending')?.hidden) {
        selected = context;
        tag();
        input.value = question.slice(0, input.maxLength);
        input.dispatchEvent(new Event('input'));
      }
      input.focus();
    }, 'replyLink');
  }
  function receipt(item, back) {
    const bill = invoice(item);
    const label = [bill.vendor, bill.number || date(item.date)].filter(Boolean).join(' · ');
    const payments = item.data?.invoice?.payments || item.data?.payments || [];
    selected = {
      label,
      bill,
      id: item.id,
      payments: payments.slice(0, 10).map(({ amount, date }) => ({ amount, date })),
    };
    tag();
    const card = node('article', null, 'receipt');
    card.append(
      node('h3', bill.vendor),
      node('small', bill.number),
      node('div', money(bill.balance), 'balance'),
      node('p', 'Balance due'),
      line('Invoice total', money(bill.total))
    );
    for (const payment of payments) {
      if (Number.isFinite(payment.amount))
        card.append(line('Paid ' + date(payment.date), money(payment.amount)));
    }
    if (bill.due) card.append(line('Due', date(bill.due)));
    card.append(line('Balance due', money(bill.balance)));
    card.append(promptButton('Ask about payments', 'Which payments are recorded for this invoice, and what is still due?', selected));
    body.replaceChildren(button('← All invoices', back, 'backList'), card);
    body.scrollTop = 0;
    body.firstChild.focus();
  }
  function list(key, rows, reference) {
    const content = node('div', null, 'records');
    function show() {
      body.replaceChildren(content);
    }
    for (const item of rows) {
      const d = item.data || {};
      const card = node('article', null, 'record');
      if (key === 'invoices') {
        const bill = invoice(item);
        const pick = button(
          '',
          () =>
            receipt(item, () => {
              show();
              pick.focus();
            }),
          'record invoiceRow'
        );
        pick.append(
          line(bill.vendor, money(bill.balance)),
          node(
            'small',
            [bill.number, bill.due ? 'Due ' + date(bill.due) : date(item.date), 'View invoice →']
              .filter(Boolean)
              .join(' · ')
          )
        );
        content.append(pick);
        continue;
      }
      if (key === 'sales') {
        card.append(node('h3', d.report_date || date(item.date)));
        for (const [label, field] of [
          ['Cash', 'cash'],
          ['Credit', 'credit'],
          ['Store cash', 'storeCash'],
          ['Store credit', 'storeCredit'],
          ['Deposit', 'deposit'],
        ]) {
          if (Number.isFinite(item[field])) card.append(line(label, money(item[field])));
        }
        if (card.childElementCount === 1) card.append(node('small', 'Amounts unavailable'));
      } else if (key === 'expenses') {
        card.append(
          line(d.description || d.reason || d.category || 'Expense', money(d.amount)),
          node('small', date(item.date)),
          promptButton('Compare cost', 'How does this expense compare with similar recorded expenses? ' +
            JSON.stringify({ description: d.description || d.reason || d.category, date: date(item.date), amount: d.amount }))
        );
      } else if (key === 'tasks') {
        card.append(line(item.title, item.status));
        if (Array.isArray(item.assigned)) card.append(node('div', item.assigned.length ? 'Scheduled · ' + item.assigned.join(', ') : 'No schedule match · Team fallback'));
        if (item.completedBy) card.append(node('div', 'Completed by ' + item.completedBy));
        if (item.dueAt)
          card.append(
            node(
              'small',
              new Date(item.dueAt).toLocaleString('en-US', {
                timeZone: store.timezone || 'America/New_York',
              })
            )
          );
      } else if (key === 'schedules') {
        card.append(node('h3', 'Week of ' + (d.week_start || date(item.date))));
        for (const person of d.employees || []) {
          card.append(node('strong', person.name));
          for (const shift of person.shifts || [])
            card.append(line(shift.date || shift.day, shift.start + ' – ' + shift.end));
        }
      }
      content.append(card);
    }
    if (!rows.length) content.append(node('p', 'No records to show.'));
    show();
    // Match only a unique record in the current authorized response. Never use an
    // assistant-supplied ID as a URL or assume a vendor alone identifies a bill.
    if (reference) {
      const matches = rows.filter((row) => {
        const bill = invoice(row);
        return bill.vendor === reference.vendor && bill.number === '#' + reference.invoiceNumber;
      });
      if (matches.length === 1) receipt(matches[0], show);
    }
  }
  function trend(card, days) {
    if (!Array.isArray(days) || !days.length) {
      card.append(node('p', 'Daily figures unavailable.'));
      return;
    }
    const controls = node('div', null, 'metrics');
    const chart = node('div', null, 'dailyChart');
    const detail = node('p', '', 'dayDetail');
    detail.setAttribute('aria-live', 'polite');
    const metrics = { sales: 'Sales', expenses: 'Expenses', deposits: 'Deposits' };
    function draw(field) {
      chart.replaceChildren();
      for (const b of controls.children) b.setAttribute('aria-pressed', String(b.dataset.field === field));
      const values = days.map(d => field === 'sales' && d.closes === 0 && d.sales === 0 ? null : d[field]);
      const peak = Math.max(1, ...values.filter(Number.isFinite).map(Math.abs));
      days.forEach((day, i) => {
        const value = values[i];
        const caption = date(day.day) + ' · ' + metrics[field] + ' · ' +
          (Number.isFinite(value) ? money(value) : field === 'sales' && day.closes === 0 ? 'No close' : 'Unavailable');
        const bar = button('', () => {
          for (const el of chart.children) el.setAttribute('aria-pressed', String(el === bar));
          detail.textContent = caption;
        });
        bar.setAttribute('aria-label', caption);
        const mark = node('span');
        mark.style.height = Number.isFinite(value) ? Math.max(3, Math.abs(value) / peak * (mobile.matches ? 64 : 88)) + 'px' : '0';
        if (value < 0) mark.className = 'negative';
        bar.append(mark, node('small', date(day.day).slice(5).replace('-', '/')));
        chart.append(bar);
      });
      chart.lastChild.click();
    }
    for (const [field, label] of Object.entries(metrics)) {
      const btn = button(label, () => draw(field));
      btn.dataset.field = field;
      controls.append(btn);
    }
    draw('sales');
    card.append(controls, detail, chart);
  }
  function inspectionReadiness(signal) {
    const card = node('section', null, 'record readiness');
    card.setAttribute('aria-label', '7Clean readiness');
    const id = store.storeId;
    const report = workspaceLink('Full inspection', url('/tasks', { view: 'inspection' }));
    const endpoint = url('/api/stores/tasks', { view: 'inspection', summary: '1' });
    body.prepend(card);
    async function load() {
      card.replaceChildren(node('small', 'Checking 7Clean readiness…'));
      try {
        const res = await fetch(endpoint, { signal, cache: 'no-store' });
        if (signal.aborted) return;
        if (res.status === 401 || res.status === 403) { card.remove(); return; }
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (signal.aborted || id !== store.storeId) return;
        if (data.storeId !== id || !Array.isArray(data.issues)) throw new Error();
        const scored = Number.isFinite(data.percent);
        const heading = line('7Clean readiness', scored ? data.percent + '%' : 'Awaiting checks');
        const scope = scored ? 'Estimate · ' + data.earned + ' of ' + data.possible + ' tracked points' : 'No scored checks yet';
        card.replaceChildren(heading, node('small', scope));
        if (data.automatic) card.append(node('p', 'Automatic failure risk · ' + data.automatic, 'inspectionAlert'));
        if (scored || data.failures) {
          const metrics = node('div', null, 'inspectionMetrics');
          for (const [value, title] of [[data.atRisk, 'Points at risk'], [data.critical, 'Critical'], [data.repeats, 'Repeats']]) {
            const metric = node('div');
            metric.append(node('strong', value), node('small', title));
            metrics.append(metric);
          }
          card.append(metrics);
        }
        card.append(node('small', data.pending + ' pending · ' + data.untracked + ' untracked standards'));
        const focus = inspectionFocus(data);
        if (focus) {
          const next = node('div', null, 'inspectionNext');
          next.append(node('strong', 'Today · ' + data.issues[0].title));
          if (focus.history) next.append(node('small', focus.history));
          next.append(button('Ask AI for a plan', () => {
            const input = document.querySelector('#crewForm textarea');
            if (!input) return;
            if (!input.value.trim() && byId('crewPhotoPending')?.hidden && !selected) {
              input.value = focus.question;
              input.dispatchEvent(new Event('input'));
            }
            if (matchMedia('(max-width: 760px)').matches) close();
            input.focus();
          }, 'replyLink'));
          card.append(next);
        }
        if (data.issues.length) {
          const details = node('details');
          details.append(node('summary', 'Review priorities (' + data.issues.length + ' of ' + data.failures + ')'));
          for (const item of data.issues) {
            const row = node('div', null, 'inspectionIssue');
            const flags = [item.id, item.automatic ? 'Auto-fail' : item.critical && 'Critical', item.repeat && 'Repeat', item.reason].filter(Boolean);
            row.append(line(item.title, item.points ? item.points + ' pts' : ''), node('small', flags.join(' · ')));
            details.append(row);
          }
          card.append(details);
        }
        if (data.last) {
          const last = data.last;
          card.append(node('small', 'Last inspection · ' + date(last.date) + ' · ' + last.percent + '%' +
            (Number.isFinite(last.lost) ? ' · ' + last.lost + ' points lost' : '')));
        }
        const trend = inspectionTrend(data);
        if (trend) card.append(node('small', trend, 'inspectionTrend'));
        card.append(report);
      } catch {
        if (!signal.aborted) card.replaceChildren(node('small', '7Clean readiness unavailable.'), button('Retry inspection', load, 'replyLink'));
      }
    }
    load();
  }
  function labelInventory(data, signal, notice) {
    const { seven, today } = data;
    const card = node('article', null, 'record labelInventory');
    const labels = [...seven.labels].sort((a, b) => (a.date + (a.time || '23:59')).localeCompare(b.date + (b.time || '23:59')));
    const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
    card.append(line('Product labels', String(labels.length)));
    const message = node('small', notice || '');
    message.setAttribute('role', 'status');
    async function save(payload) {
      const controls = card.querySelectorAll('button,textarea');
      controls.forEach(el => el.disabled = true);
      message.textContent = 'Saving…';
      try {
        const res = await fetch(url('/api/stores/tasks'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal,
        });
        const result = await res.json();
        if (!res.ok) throw new Error(result.error || 'Could not save.');
        if (signal.aborted) return;
        if (payload.text && !/^(Saved\.|Updated\.|Already set\.)/.test(result.message)) {
          message.textContent = result.message;
          return;
        }
        await open('tasks', null, result.message || (payload.enabled ? 'Nightly check enabled.' : 'Nightly check paused.'));
      } catch (err) {
        if (!signal.aborted) message.textContent = err.message;
      } finally {
        controls.forEach(el => el.disabled = false);
      }
    }
    const nightly = data.templates.find(t => t.id === seven.nightly);
    card.append(node('small', nightly ? 'Nightly check · ' + nightly.scheduleText : 'Nightly check is off'));
    if (data.delivery?.alertsEnabled === false) card.append(node('small', 'WhatsApp task alerts are off in setup.'));
    const actions = node('div', null, 'labelActions');
    const form = node('div');
    form.hidden = true;
    const field = node('textarea');
    field.maxLength = 1500;
    field.rows = 4;
    field.placeholder = 'Creamer 1 expires ' + tomorrow + '\nCreamer 2 expires ' + tomorrow;
    field.setAttribute('aria-label', 'Products and printed expiry dates');
    const submit = button('Save labels', () => save({ action: 'seven_labels', text: field.value.trim() }), 'replyLink');
    submit.disabled = true;
    field.oninput = () => submit.disabled = !field.value.trim();
    form.append(node('small', 'One product per line. Number each container and include the year. Use AM or PM for times. On WhatsApp, caption a single sticker photo “label”.'), field, submit);
    actions.append(button('Add labels', () => {
      form.hidden = !form.hidden;
      if (!form.hidden) field.focus();
    }, 'replyLink'), button(nightly ? 'Pause nightly check' : 'Enable nightly check',
      () => save({ action: 'seven_nightly', enabled: !nightly }), 'replyLink'));
    card.append(actions, form, message);
    if (!labels.length) card.append(node('small', 'Add your first labels here or send them in chat.'));
    for (const label of labels) {
      const when = label.date < today ? 'Past date' : label.date === today ? 'Today' : label.date === tomorrow ? 'Tomorrow' : '';
      const row = line(label.name, [when, label.date, label.time].filter(Boolean).join(' · '));
      if (when) row.classList.add('labelDue');
      card.append(row);
    }
    body.prepend(card);
  }
  async function showGroupStatus(section, signal) {
    const message = node('small', 'Checking group…');
    section.append(message);
    try {
      const response = await fetch('/api/stores/' + encodeURIComponent(store.storeId) + '/whatsapp-group-provision', {
        signal, cache: 'no-store', credentials: 'same-origin',
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (signal.aborted || !data.canManage) throw new Error();
      const provision = data.provision;
      const linked = provision?.whatsappGroupId && data.activeGroups?.some(group => group.whatsappGroupId === provision?.whatsappGroupId);
      if (linked && provision?.status === 'LINKED' && /^https:\/\/chat\.whatsapp\.com\/[a-zA-Z0-9_-]+$/.test(provision.inviteLink)) {
        message.textContent = 'Group linked. Share the invitation with your team.';
        const copy = button('Copy invite link', async () => {
          try {
            await navigator.clipboard.writeText(provision.inviteLink);
            copy.textContent = 'Link copied';
          } catch {
            const field = node('input');
            field.readOnly = true;
            field.value = provision.inviteLink;
            field.setAttribute('aria-label', 'Group invite link');
            copy.replaceWith(field);
            field.select();
          }
        });
        copy.className = 'replyLink';
        section.append(node('br'), copy);
      } else if (data.activeGroups?.length) {
        message.textContent = 'Group linked. No invite link is available here.';
      } else if (provision?.status === 'PENDING_WEBHOOK') {
        message.textContent = 'Waiting for WhatsApp to return the invitation. Reopen this panel to check again.';
      } else if (!data.autoProvisionEnabled) {
        message.textContent = 'Automatic invite links are off. OpsAI needs Meta approval and Groups API setup to create them. You can still use direct chat.';
      } else {
        message.textContent = provision?.status === 'FAILED' ? 'Group creation failed. Review group settings to retry.' : 'Create an invitation in group settings.';
      }
    } catch {
      if (!signal.aborted) message.textContent = 'Group status unavailable. Open group settings to check again.';
    }
    if (!signal.aborted) section.append(workspaceLink('Group settings', url('/dashboard') + '#whatsappSetupCard'));
  }
  function whatsappPanel(signal) {
    const list = node('div', null, 'workspaceSettings');
    list.append(node('h3', store.storeName), node('small', 'Your direct chat'));
    if (store.role === 'OWNER') list.append(whatsappConnection(store.storeId, store.storeName, signal, true));
    else list.append(node('p', 'Only owners can connect their own number here.'));
    const people = node('section', null, 'record');
    people.append(node('h4', 'Team access'), node('small', 'Dashboard logins are for the app. Add staff phone numbers separately for WhatsApp.'),
      workspaceLink('People and permissions', url('/tasks', { view: 'setup', panel: 'admin-people' })));
    const group = node('section', null, 'record');
    group.append(node('h4', 'Business group'));
    list.append(people, group);
    body.replaceChildren(list);
    body.scrollTop = 0;
    showGroupStatus(group, signal);
  }
  function settingsPanel() {
    const setup = panel => url('/tasks', { view: 'setup', panel });
    const list = node('div', null, 'workspaceSettings');
    list.append(node('h3', store.storeName), node('small', 'Manage this business alongside your chat.'));
    function group(title, items) {
      const section = node('section', null, 'record');
      section.append(node('h4', title));
      for (const [name, href] of items.filter(Boolean)) section.append(workspaceLink(name, href));
      list.append(section);
    }
    if (store.role === 'OWNER') list.append(whatsappConnection(store.storeId, store.storeName, request.signal));
    group('Business', [
      ['Business profile', setup('admin-store')],
      ['People and permissions', setup('admin-people')],
      ['Vendors', setup('admin-vendors')],
      available.has('tasks') && ['Reminders', setup('admin-tasks')],
      available.has('schedules') && ['Shift schedules', setup('admin-shifts')],
      store.storeType === 'seven_eleven' && store.modules?.inspection && ['7Clean inspection', url('/tasks', { view: 'inspection' })],
    ]);
    group('Agents and apps', [
      ['AI assistant', setup('admin-crew')],
      ['WhatsApp group settings', url('/dashboard')],
      ['Gmail alerts', url('/tasks', { view: 'setup', focus: 'gmail' })],
      ['Google Sheets', url('/tasks', { view: 'setup', focus: 'tools', tool: 'sheets' })],
    ]);
    group('Account', [
      ['Subscription and usage', '/billing'],
      ['Add a business', '/onboarding?add=1'],
    ]);
    body.replaceChildren(list);
    body.scrollTop = 0;
  }
  async function open(key, reference, notice) {
    if (!available.has(key)) return;
    resetEditor();
    if (panel.hidden) lastFocus = document.activeElement;
    drawer(false);
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    active = key;
    highlight();
    panel.hidden = false;
    document.body.classList.add('toolOpen');
    document.body.classList.remove('expanded');
    const label = key === 'whatsapp' ? 'WhatsApp' : key === 'settings' ? 'Settings' : tools[key][0];
    byId('toolTitle').textContent = label;
    byId('closeTool').focus();
    const full = byId('fullTool');
    if (['customers', 'quotes', 'jobs'].includes(key)) {
      full.hidden = true;
      document.body.classList.add('expanded');
      return showCustomerWork({
        key, reference, store, body, node, button, signal, open,
        endpoint: url('/api/stores/work'), projects: available.has('quotes'),
      });
    }
    if (key === 'whatsapp') {
      full.hidden = true;
      if (mobile.matches) document.body.classList.add('expanded');
      whatsappPanel(signal);
      return;
    }
    if (key === 'settings') {
      full.textContent = 'Open dashboard settings ›';
      full.href = url('/dashboard', { page: 'settings' });
      settingsPanel();
      return;
    }
    full.textContent = 'Open ' + label.toLowerCase() + ' ›';
    full.href =
      key === 'tasks'
        ? url('/tasks', { view: 'setup', panel: 'admin-tasks' })
        : key === 'schedules'
          ? url('/tasks', { view: 'setup', panel: 'admin-shifts' })
          : url('/dashboard', { page: key });
    body.replaceChildren(node('p', 'Loading…'));
    const endpoint =
      key === 'tasks'
        ? url('/api/stores/tasks')
        : key === 'summary'
          ? url('/api/stores/summary', reference?.period === 'custom' ? reference : { period: 'week' })
          : url('/api/stores/data', { type: key });
    try {
      const res = await fetch(endpoint, { signal, cache: 'no-store' });
      if (signal.aborted) return;
      if (res.status === 401) {
        location.replace('/login');
        return;
      }
      if (res.status === 403) {
        body.replaceChildren(node('p', 'Access restricted for this business.'));
        return;
      }
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (signal.aborted) return;
      if (key === 'summary') {
        if (data.report.storeId && data.report.storeId !== store.storeId) throw new Error('Unexpected location');
        const { label, totals } = data.report;
        const card = node('article', null, 'record');
        card.append(
          node('h3', label || 'This week'),
          line('Sales', money(totals.sales)),
          line('Expenses', money(totals.expenses)),
          line('Deposits', money(totals.deposits))
        );
        trend(card, data.report.days);
        body.scrollTop = 0;
        if (totals.missingCloses) card.append(node('p', 'Missing closes: ' + totals.missingCloses));
        body.replaceChildren(card);
      } else {
        if (key === 'tasks' && data.seven && data.seven.storeId !== store.storeId) throw new Error('Unexpected location');
        list(key, key === 'tasks' ? data.runs : data[key], reference);
        if (key === 'tasks' && store.storeType === 'seven_eleven' && data.canEdit && data.seven) {
          labelInventory(data, signal, notice);
          if (store.modules?.inspection !== false && data.modules?.inspection !== false) inspectionReadiness(signal);
          body.scrollTop = 0;
        }
      }
    } catch (error) {
      if (!signal.aborted)
        body.replaceChildren(
          node('p', 'Could not load this view.'),
          button('Retry', () => open(key, reference), 'backList')
        );
    }
  }
  // Only explicit navigation commands bypass the chat model. Questions, edits,
  // confirmations and attachments continue through the normal agent pipeline.
  const destinations = new Map([
    ['customers', 'customers'], ['clients', 'customers'], ['quotes', 'quotes'], ['estimates', 'quotes'], ['jobs', 'jobs'],
    ['sales', 'sales'], ['sale', 'sales'], ['daily sales', 'sales'],
    ['invoice', 'invoices'], ['invoices', 'invoices'], ['bills', 'invoices'],
    ['expenses', 'expenses'], ['expense', 'expenses'],
    ['tasks', 'tasks'], ['task', 'tasks'], ['checklist', 'tasks'],
    ['schedule', 'schedules'], ['schedules', 'schedules'], ['shifts', 'schedules'],
    ['report', 'summary'], ['reports', 'summary'], ['summary', 'summary'],
    ['dashboard', 'dashboard'], ['team', 'team'], ['team & setup', 'team'],
    ['setup', 'team'], ['more', 'more'], ['settings', 'settings'],
  ]);
  function navigate(question, name) {
    if (available.has('quotes') && /^(?:new |draft |create )?(?:quote|estimate) for [^:\n]+:\s*\S/i.test(question.trim())) {
      open('quotes', { draft: question.trim() });
      return 'opened';
    }
    let command = question.trim().toLowerCase().replace(/\s+/g, ' ');
    const prefix = String(name || '').trim().toLowerCase();
    if (prefix && command.startsWith(prefix) && /^[, :]/.test(command.slice(prefix.length)))
      command = command.slice(prefix.length).replace(/^[, :]+/, '');
    const match = command.match(/^(?:(?:can|could|would) you )?(?:please )?(?:open|show(?: me)?|go to|take me to|pull up|switch to) (?:the |my )?(.+?)(?: screen| tab| page| panel)?(?: please)?[.!?]*$/);
    if (!match) return null;
    const key = destinations.get(match[1]);
    if (!key) return null;
    if (available.has(key)) {
      open(key);
      return 'opened';
    }
    const link = nav.querySelector('a[data-destination="' + key + '"]');
    if (link) {
      link.click();
      return 'opened';
    }
    return 'blocked';
  }
  function bindThread() {
    tag();
    byId('messages').onclick = (event) => {
      const tool = event.target.closest('[data-tool]');
      if (tool) open(tool.dataset.tool, tool.invoiceReference);
    };
    document.querySelector('#crewForm textarea')?.addEventListener('focus', () => {
      if (mobile.matches) document.body.classList.remove('expanded');
    });
  }
  function setupChannels(manager) {
    if (!manager) return;
    const dock = byId('channelDock');
    for (const [label, src, href] of [
      ['WhatsApp', '/integrations/whatsapp.svg', url('/crew', { editor: 'whatsapp' })],
      ['Gmail alerts', '/integrations/gmail.svg', url('/tasks', { view: 'setup', focus: 'gmail' })],
      ['Google Sheets setup', '/integrations/google-sheets.svg', url('/tasks', { view: 'setup', focus: 'tools', tool: 'sheets' })],
      ['OpsAI dashboard', '/icon.svg', url('/dashboard')],
    ]) {
      const link = workspaceLink(label, href);
      if (label === 'WhatsApp') link.onclick = event => {
        event.preventDefault();
        open('whatsapp');
      };
      link.setAttribute('aria-label', label);
      link.dataset.tip = label;
      const img = node('img');
      img.src = src;
      img.alt = '';
      img.width = img.height = 29;
      link.replaceChildren(img);
      dock.append(link);
    }
    function place() {
      (compact.matches ? byId('findTool') : byId('businessName')).before(dock);
    }
    place();
    compact.addEventListener('change', place);
    dock.hidden = false;
  }
  const palette = byId('themeOptions');
  const toggleTheme = byId('themeButton');
  function themeMenu(open) {
    palette.hidden = !open;
    toggleTheme.setAttribute('aria-expanded', String(open));
    if (open) palette.querySelector('[aria-pressed=true]').focus();
  }
  function applyTheme(theme) {
    document.body.dataset.theme = theme;
    for (const item of palette.children) item.setAttribute('aria-pressed', String(item.dataset.theme === theme));
  }
  const themes = ['Mint', 'Ocean', 'Iris'];
  for (const name of themes) {
    const option = button(name, () => {
      applyTheme(name);
      try { localStorage.setItem('opsai.chat.theme', name); } catch {}
      themeMenu(false);
      toggleTheme.focus();
    });
    option.dataset.theme = name;
    palette.append(option);
  }
  let saved;
  try { saved = localStorage.getItem('opsai.chat.theme'); } catch {}
  applyTheme(themes.includes(saved) ? saved : 'Mint');
  toggleTheme.onclick = () => themeMenu(palette.hidden);
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest('#appearance')) themeMenu(false);
  });
  byId('appearance').addEventListener('focusout', e => {
    if (!byId('appearance').contains(e.relatedTarget)) themeMenu(false);
  });
  function start(current, board, lead) {
    store = current;
    byId('businessName').textContent = store.storeName + ' ▾';
    const mods = store.modules || {};
    const manager = store.role !== 'STAFF' && (board?.canEdit || board?.canManageOwners);
    const canConfigure = manager && ['OWNER', 'MANAGER'].includes(store.role);
    setupChannels(canConfigure);
    byId('settingsLink').hidden = !canConfigure;
    if (canConfigure) {
      available.add('settings');
      available.add('whatsapp');
      byId('settingsLink').onclick = () => open('settings');
    }
    nav.append(node('h2', 'Agents'));
    for (const agent of [
      lead,
      ...(board?.agents?.catalog || []).filter((a) => manager && a.enabled),
    ]) {
      const btn = button('', () => {
        if (!btn.classList.contains('chosen')) {
          if (!switchAgent(agent.id)) return;
          nav
            .querySelectorAll('[data-agent]')
            .forEach((b) => b.classList.toggle('chosen', b === btn));
        }
        drawer(false);
      });
      btn.dataset.agent = agent.id;
      btn.classList.toggle('chosen', agent.id === 'supervisor');
      btn.innerHTML = avatar(agent.id);
      btn.append(
        node('span', agent.name),
        node('small', agent.id === 'supervisor' ? 'Lead' : agent.role)
      );
      nav.append(btn);
    }
    nav.append(node('h2', 'Tools'));
    for (const [key, [label]] of Object.entries(tools)) {
      if (['customers', 'quotes', 'jobs'].includes(key)) {
        if (!canConfigure || !(store.customerWorkspace === 'projects' ||
            (key === 'customers' && store.customerWorkspace === 'customers'))) continue;
      } else if (
        key === 'tasks'
          ? mods.tasks === false
          : !manager || (key === 'schedules' ? mods.schedules === false : mods.money === false)
      )
        continue;
      available.add(key);
      const btn = button('', () => open(key));
      btn.dataset.tool = key;
      btn.innerHTML = icon(key);
      btn.append(label);
      nav.append(btn);
    }
    for (const [key, label, href] of [
      ['dashboard', 'Dashboard', url('/dashboard')],
      ['team', 'Team & setup', url('/tasks', { view: 'setup' })],
      ['more', 'More', url('/more')],
    ]) {
      const link = workspaceLink(label, href);
      link.dataset.destination = key;
      nav.append(link);
    }
    if (canConfigure && initialEditor === 'whatsapp') open('whatsapp');
    if (canConfigure && initialEditor === 'team') editor(url('/tasks', { view: 'setup' }));
    if (canConfigure && initialEditor === 'shifts' && available.has('schedules')) editor(url('/tasks', { view: 'setup', panel: 'admin-shifts' }), 'Shift schedules');
    byId('findTool').oninput = (event) => {
      const query = event.target.value.trim().toLowerCase();
      nav.querySelectorAll('button,a').forEach((el) => {
        el.hidden = !el.textContent.toLowerCase().includes(query);
      });
    };
  }
  byId('closeTool').onclick = close;
  byId('expandPanel').onclick = () => document.body.classList.toggle('expanded');
  byId('showNav').onclick = () => drawer(true);
  byId('businessName').onclick = () => {
    drawer(true);
    byId('storeSelect').focus();
  };
  byId('shade').onclick = byId('hideNav').onclick = () => drawer(false);
  compact.addEventListener('change', () => drawer(false));
  // iOS can resize just the visual viewport when the keyboard opens.
  if (window.visualViewport) {
    const resize = () => {
      const viewport = window.visualViewport;
      if (viewport.scale !== 1) return;
      document.body.style.height = viewport.height + 'px';
    };
    window.visualViewport.addEventListener('resize', resize);
    resize();
  }
  drawer(false);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!palette.hidden) {
      themeMenu(false);
      toggleTheme.focus();
      return;
    }
    if (document.body.classList.contains('navOpen')) drawer(false);
    else if (!panel.hidden) close();
  });
  return {
    start,
    navigate,
    findInsight,
    showInsight,
    clearInsight,
    avatar,
    bindThread,
    activity(id, messages) {
      const btn = [...nav.querySelectorAll('[data-agent]')].find(b => b.dataset.agent === id);
      if (!btn) return;
      const sub = btn.querySelector('small');
      sub.dataset.role ??= sub.textContent;
      const replies = messages.filter(m => m.role === 'agent' && m.text !== 'Thinking…').length;
      sub.textContent = messages.at(-1)?.text === 'Thinking…' ? 'Working…' :
        replies ? replies + (replies === 1 ? ' reply' : ' replies') : sub.dataset.role;
    },
    brief(el, data) {
      const brief = node('section', null, 'storeBrief');
      const facts = [];
      const today = data.today || {};
      if (available.has('sales') && Number.isInteger(today.sales))
        facts.push(today.sales + (today.sales === 1 ? ' sales entry' : ' sales entries'));
      if (available.has('invoices') && Number.isInteger(today.invoices))
        facts.push(today.invoices + (today.invoices === 1 ? ' invoice' : ' invoices'));
      brief.append(node('strong', store.storeName + ' · Today'));
      if (data.pending > 0) facts.push(data.pending + ' pending');
      if (data.needsReview > 0) facts.push(data.needsReview + ' flagged');
      if (facts.length) brief.append(node('p', facts.join(' · ')));
      renderDailyInspection(brief);
      if (brief.children.length > 1) el.append(brief);
      else if (store.storeType === 'seven_eleven') {
        brief.hidden = true;
        el.append(brief);
      }
    },
    suggestions(store, board, day, agent, books) {
      const picks = chatSuggestions(store, board, day, agent, books).map(([label, hint, ask, key]) => ({
        label, hint, ask, mark: icon(key),
      }));
      if (agent === 'supervisor' && available.has('customers')) {
        const project = available.has('quotes');
        picks.splice(1, 0, project
          ? { label: 'Quotes', hint: 'Create or review', ask: 'Open quotes', mark: icon('quotes'), local: true }
          : { label: 'Customers', hint: 'Find a client', ask: 'Open customers', mark: icon('customers'), local: true });
      }
      return picks.slice(0, 3);
    },
    linkReplies(messages) {
      for (const holder of byId('messages').querySelectorAll('[data-invoice-link]')) {
        const message = messages[Number(holder.dataset.invoiceLink)];
        const links = [
          ['quotes', /\b(?:quotes?|estimates?)\b/i],
          ['jobs', /\bjobs?\b/i],
          ['sales', /\b(?:sales|daily close)\b/i],
          ['tasks', /\b(?:tasks?|checklist)\b/i],
          ['expenses', /\bexpenses?\b/i],
          ['schedules', /\b(?:schedules?|shifts?)\b/i],
          ['summary', /\b(?:reports?|summary)\b/i],
        ];
        const addRelated = () => {
          for (const [key, pattern] of links) {
            if (!available.has(key) || !pattern.test(message.text)) continue;
            const link = button('View ' + tools[key][0].toLowerCase() + ' →', null, 'replyLink');
            link.dataset.tool = key;
            holder.append(link);
          }
        };
        if (!available.has('invoices')) { addRelated(); continue; }
        const hits = [];
        // turnContext contains one JSON result per tool. Truncated results
        // cannot identify a record, so fall back to the store's invoice list.
        for (const part of String(message.data || '').split('\n')) {
          const start = part.indexOf(' → ');
          if (start < 0) continue;
          try {
            const facts = JSON.parse(part.slice(start + 3));
            if (Array.isArray(facts?.openInvoices)) hits.push(...facts.openInvoices);
          } catch {
            /* incomplete context */
          }
        }
        if (!hits.length && !/\b(invoice|invoices|bill|bills)\b/i.test(message.text)) { addRelated(); continue; }
        const btn = button('View invoices →', null, 'replyLink');
        btn.dataset.tool = 'invoices';
        const bill = hits[0];
        if (hits.length === 1 && bill?.invoiceNumber && bill.vendor) {
          btn.invoiceReference = bill;
          btn.replaceChildren(
            node('strong', bill.vendor),
            node('small', '#' + bill.invoiceNumber + ' · ' + money(bill.remaining)),
            node('span', 'View invoice →')
          );
        }
        holder.append(btn);
        addRelated();
      }
    },
    withContext(history) {
      // Keep the question (especially confirmation commands) unmodified.
      if (!selected) return history;
      const turns = history.slice();
      turns.splice(Math.max(0, turns.length - 1), 0, {
        role: 'user',
        text: 'Selected invoice for reference: ' + JSON.stringify(selected).slice(0, 1500),
      });
      return turns;
    },
  };
}
