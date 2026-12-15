// Read-only companion to the existing crew thread. Full editors keep their original routes.
function createWorkspace({ switchAgent }) {
  const byId = (id) => document.getElementById(id);
  const panel = byId('toolPanel');
  const body = byId('toolBody');
  const nav = byId('workspaceNav');
  const mobile = matchMedia('(max-width: 760px)');
  const compact = matchMedia('(max-width: 1050px)');
  const tools = {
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
  function external(label, href) {
    const link = node('a', label + ' ↗');
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener';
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
  function highlight() {
    nav
      .querySelectorAll('[data-tool]')
      .forEach((el) => el.classList.toggle('chosen', el.dataset.tool === active));
  }
  function close() {
    request?.abort();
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
    const result = available.has('invoices') ? await read('/api/stores/data', { type: 'invoices' }) : null;
    if (signal.aborted || (available.has('invoices') && !Array.isArray(result?.invoices))) return;
    const bills = result?.invoices || [];
    const bill = bills.filter(row => row?.data && row.data.paid !== 'Y' &&
      Number.isFinite(row.data.remaining ?? row.data.invoice?.remainingDue))
      .map(invoice).filter(b => b.balance > 0 && isoTime(b.due) <= today + 3 * day)
      .sort((a, b) => a.due.localeCompare(b.due) || b.balance - a.balance)[0];
    const task = available.has('tasks') && Array.isArray(board.runs) &&
      board.runs.find(r => r?.status === 'OPEN' && r.escalated === true);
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
  async function open(key, reference) {
    if (!available.has(key)) return;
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
    byId('toolTitle').textContent = tools[key][0];
    byId('closeTool').focus();
    const full = byId('fullTool');
    full.textContent = 'Open ' + tools[key][0].toLowerCase() + ' in new tab ↗';
    full.href =
      key === 'tasks'
        ? url('/tasks')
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
      } else list(key, key === 'tasks' ? data.runs : data[key], reference);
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
    if (key === 'settings' && byId('settingsLink')?.target === '_blank') {
      byId('settingsLink').click();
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
  function start(current, board, lead) {
    store = current;
    byId('businessName').textContent = store.storeName + ' ▾';
    byId('settingsLink').href = url('/dashboard', { page: 'settings' });
    const mods = store.modules || {};
    const manager = store.role !== 'STAFF' && (board?.canEdit || board?.canManageOwners);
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
      if (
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
      const link = external(label, href);
      link.dataset.destination = key;
      nav.append(link);
    }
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
      if (facts.length) brief.append(node('p', facts.join('  ·  ')));
      if (data.pending > 0 || data.needsReview > 0) {
        const actions = node('div', null, 'briefActions');
        for (const [count, title, pick] of [[data.pending, 'pending', 'Waiting for OK'], [data.needsReview, 'flagged', 'Flagged']]) {
          if (count > 0) actions.append(button(count + ' ' + title + ' →', () => {
            byId('openPicks').querySelector('[data-label="' + pick + '"]')?.click();
          }));
        }
        brief.append(actions);
      } else if (data.pending === 0 && data.needsReview === 0) brief.append(node('small', 'No pending or flagged entries.'));
      if (brief.children.length > 1) el.append(brief);
    },
    showShortcuts(el) {
      const group = node('div', null, 'shortcuts');
      for (const key of ['sales', 'invoices', 'tasks', 'expenses', 'schedules', 'summary']) {
        if (!available.has(key)) continue;
        const btn = button('', () => open(key));
        btn.innerHTML = icon(key);
        btn.append(tools[key][0]);
        group.append(btn);
      }
      el.append(group);
    },
    linkReplies(messages) {
      for (const holder of byId('messages').querySelectorAll('[data-invoice-link]')) {
        const message = messages[Number(holder.dataset.invoiceLink)];
        const links = [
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
