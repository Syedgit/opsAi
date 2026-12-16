// Service records stay in this tool, not in chat history, links or browser storage.
async function showCustomerWork({ key, reference, store, body, node, button, signal, open, endpoint, projects }) {
  const root = node('div', null, 'serviceDesk');
  body.replaceChildren(root);
  const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const money = cents => currency.format(cents / 100);
  const cents = value => {
    if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(value)) return null;
    const [whole, fraction = ''] = value.split('.');
    return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  };
  const stages = { quote: 'Open quote', job: 'Active job', declined: 'Declined', complete: 'Completed' };
  const primary = (text, fn) => button(text, fn, 'servicePrimary');
  const actions = (...controls) => {
    const row = node('div', null, 'serviceActions');
    row.append(...controls);
    return row;
  };
  const heading = text => node('h3', text);
  const hint = text => node('small', text);
  const reload = () => open(key, reference);
  function show(...children) {
    root.replaceChildren(hint(store.storeName), ...children);
    body.scrollTop = 0;
    const title = root.querySelector('h3');
    if (title) {
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
    }
  }
  function field(parent, label, value = '', max = 100, type = 'text', required = false) {
    const wrap = node('label', label);
    const input = node(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') input.type = type;
    input.maxLength = max;
    input.value = value;
    input.required = required;
    wrap.append(input);
    parent.append(wrap);
    return input;
  }
  function submit(form, label, fn) {
    const btn = primary(label);
    btn.type = 'submit';
    form.onsubmit = event => { event.preventDefault(); fn(); };
    return btn;
  }
  function issue(text, retry) {
    root.querySelector('[role="alert"]')?.remove();
    const error = node('p', text);
    error.setAttribute('role', 'alert');
    if (retry) error.append(button('Reload', reload));
    root.append(error);
    error.scrollIntoView({ block: 'nearest' });
  }
  const data = async command => {
    const res = await fetch(endpoint, {
      signal, cache: 'no-store',
      ...(command && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) }),
    });
    const result = await res.json();
    if (res.status === 401 || res.status === 403) {
      if (!signal.aborted) show(heading('Access restricted'), hint('Check your role, business and plan.'));
      return null;
    }
    if (!res.ok) throw new Error(result.error || 'Could not verify records.');
    if (result.storeId !== store.storeId) throw new Error('Business changed. Reload to continue.');
    return result;
  };
  show(node('p', 'Loading…'));
  let board;
  try {
    board = await data();
    if (signal.aborted || !board) return;
    if (!Array.isArray(board.items) || !Array.isArray(board.sources)) throw new Error();
  } catch {
    if (!signal.aborted) {
      show(heading('Could not load this view.'), button('Retry', reload));
      if (reference?.draft) root.append(node('p', reference.draft));
    }
    return;
  }
  const people = board.items.filter(item => item._kind === 'service_customer');
  const work = board.items.filter(item => item._kind === 'service_work');
  const person = id => people.find(item => item.id === id);
  const customerLabel = p => [p.name, p.contact, '#' + p.id.slice(0, 6)].filter(Boolean).join(' · ');
  const version = item => ({ id: item.id, revision: item.revision });
  let saving = false;
  async function save(command, next) {
    if (saving || signal.aborted) return;
    saving = true;
    const controls = [...root.querySelectorAll('input,textarea,button,select')].filter(el => !el.disabled);
    controls.forEach(el => { el.disabled = true; });
    try {
      const result = await data(command);
      if (signal.aborted || !result) return;
      const item = result.item;
      const list = item._kind === 'service_customer' ? people : work;
      const i = list.findIndex(row => row.id === item.id);
      if (i < 0) list.unshift(item);
      else list[i] = item;
      if (item.sourceId) board.sources = board.sources.filter(row => row.id !== item.sourceId);
      next(item);
    } catch (e) {
      if (!signal.aborted) issue(e.message, true);
    } finally {
      saving = false;
      controls.forEach(el => { el.disabled = false; });
    }
  }

  function row(item) {
    const customer = !item.stage;
    const card = button('', () => customer ? profile(item) : detail(item), 'serviceRow');
    const name = customer ? item.name : item.title;
    const note = customer ? [item.contact, '#' + item.id.slice(0, 6)].filter(Boolean).join(' · ')
      : [person(item.customerId)?.name, item.date, stages[item.stage]].filter(Boolean).join(' · ');
    card.append(node('strong', name), node('b', customer ? '›' : money(item.totalCents)), hint(note));
    return card;
  }
  function list() {
    const customers = key === 'customers';
    const quotes = key === 'quotes';
    const records = customers ? people : work.filter(w => quotes === ['quote', 'declined'].includes(w.stage));
    const count = customers ? records.length : records.filter(w => w.stage === (quotes ? 'quote' : 'job')).length;
    const banner = node('div', null, 'serviceHero');
    banner.append(heading(count + (customers ? ' customer' : quotes ? ' open quote' : ' active job') + (count === 1 ? '' : 's')));
    banner.append(hint(customers ? 'Keep contact details and preferences together.'
      : quotes ? 'Estimates stay separate from sales.' : 'Accept a quote to start a job.'));
    show(banner, customers ? primary('+ Add customer', () => editPerson())
      : quotes ? primary('+ New quote', () => quoteForm()) : button('View quotes →', () => open('quotes')));
    if (quotes) {
      const help = node('details');
      help.append(node('summary', 'Start from chat or a photo'),
        node('p', 'Type “Quote for Alex: Paint bathroom, materials $250, labor $800” in chat to open a draft. Or confirm a quote photo in chat, then import it here.'));
      root.append(help);
      if (board.sources.length) {
        const papers = node('details');
        papers.append(node('summary', 'Import from Inbox · ' + board.sources.length));
        for (const paper of board.sources) {
          papers.append(button([paper.title, paper.party, paper.when].filter(Boolean).join(' · '),
            () => quoteForm({ paper }), 'serviceRow'));
        }
        root.append(papers);
      }
    }
    if (!records.length) {
      root.append(hint(customers ? 'No customers yet.' : quotes ? 'No quotes yet.' : 'No jobs yet.'));
      return;
    }
    const search = field(root, 'Search ' + key, '', 100, 'search');
    const results = node('div', null, 'serviceStack');
    root.append(results);
    const filter = () => {
      const matches = records.filter(r => [r.name, r.contact, r.title, person(r.customerId)?.name, stages[r.stage]]
        .join(' ').toLowerCase().includes(search.value.trim().toLowerCase()));
      results.replaceChildren(...(matches.length ? matches.map(row) : [hint('No matches.')]));
    };
    search.oninput = filter;
    filter();
  }
  function profile(item) {
    show(button('← Customers', () => open('customers')), heading(item.name),
      node('p', item.contact || 'No contact saved'), node('p', item.notes),
      actions(button('Edit customer', () => editPerson(item))));
    if (projects) {
      root.append(primary('+ New quote', () => quoteForm({ customerId: item.id })), heading('Work history'));
      const history = work.filter(w => w.customerId === item.id);
      root.append(...(history.length ? history.map(row) : [hint('No quotes or jobs yet.')]));
    }
  }
  function editPerson(existing, suggestion = '', done = profile, cancel = list) {
    const form = node('form');
    const name = field(form, 'Customer name', existing?.name || suggestion, 100, 'text', true);
    const contact = field(form, 'Phone or email (optional)', existing?.contact, 120);
    const notes = field(form, 'Notes or preferences (optional)', existing?.notes, 500, 'textarea');
    const target = existing ? { action: 'editCustomer', ...version(existing) }
      : { action: 'customer', requestId: crypto.randomUUID() };
    form.append(actions(submit(form, 'Save customer', () => {
      if (!name.value.trim()) return issue('Enter a name.');
      save({ ...target, name: name.value.trim(), contact: contact.value.trim(), notes: notes.value.trim() }, done);
    }), button('Cancel', existing ? () => profile(existing) : cancel)));
    show(heading(existing ? 'Edit customer' : 'Add customer'), form);
  }

  function quoteForm({ customerId, existing, paper, draft } = {}) {
    const form = node('form');
    const requestId = crypto.randomUUID();
    const match = draft?.match(/for ([^:\n]+):\s*(.+)/is);
    const parts = match?.[2].split(/[,;\n]\s*(?=[a-z])/i) || [];
    const description = parts.shift() || '';
    const single = !parts.length && description.match(/^([^$]+?)\s+\$(\d{1,7}(?:\.\d{1,2})?)$/);
    const titleText = existing?.title || paper?.title || single?.[1] || description;
    // Strictly labeled amounts only. Never add a printed total to its components.
    const parsed = parts.map(part => part.match(/^([^$\d]+?)\s+\$(\d{1,7}(?:\.\d{1,2})?)$/));
    const canFill = !description.includes('$') && parsed.length && parsed.length <= 20 &&
      parsed.every(m => m && !/total|balance|deposit|discount|credit|paid|refund|[-−]/i.test(m[1]));
    const suggested = match?.[1].trim() || '';
    const picker = node('select');
    picker.required = true;
    const update = selected => {
      picker.replaceChildren(new Option('Select a customer', ''));
      for (const p of people) picker.add(new Option(customerLabel(p), p.id));
      picker.value = selected || '';
    };
    update(existing?.customerId || customerId);
    picker.disabled = !!existing;
    const label = node('label', 'Customer');
    label.append(picker);
    form.append(label);
    if (!existing) form.append(button('+ Add customer', () => editPerson(null, suggested || paper?.party || '', p => {
      update(p.id);
      edit();
    }, edit)));
    const title = field(form, 'Work description', titleText, 160, 'text', true);
    const date = field(form, 'Proposed job date (optional)', existing?.date || '', 10, 'date');
    const lines = node('div', null, 'serviceStack');
    const total = node('strong', null, 'serviceTotal');
    const add = button('+ Line item', () => addLine());
    const read = () => [...lines.children].map(line => {
      const [label, value] = line.querySelectorAll('input');
      return { label: label.value.trim(), cents: cents(value.value.trim()) };
    });
    function refresh() {
      const items = read();
      add.disabled = items.length >= 20;
      total.textContent = 'Estimate  ·  ' + (items.some(item => item.cents === null)
        ? 'Amount needed' : money(items.reduce((sum, line) => sum + line.cents, 0)));
      lines.querySelectorAll('button').forEach(btn => { btn.disabled = items.length < 2; });
    }
    function addLine(text = '', amount = '') {
      const line = node('div', null, 'serviceLine');
      field(line, 'Item', text, 100, 'text', true);
      field(line, 'USD', amount, 10, 'text', true).inputMode = 'decimal';
      const remove = button('×', () => { line.remove(); refresh(); });
      remove.setAttribute('aria-label', 'Remove item');
      line.append(remove);
      lines.append(line);
      refresh();
    }
    lines.oninput = refresh;
    if (existing) existing.lines.forEach(l => addLine(l.label, (l.cents / 100).toFixed(2)));
    else if (single && !/balance|deposit|discount|credit|paid|refund|[-−]\s*$/i.test(single[1])) addLine('Service', single[2]);
    else if (canFill) parsed.forEach(m => addLine(m[1], m[2]));
    else addLine('Service', paper && Number.isFinite(paper.amount) && paper.amount >= 0 &&
      Number(paper.amount.toFixed(2)) === paper.amount ? paper.amount.toFixed(2) : '');
    form.append(lines, add, total, actions(submit(form, 'Review quote', () => {
      const items = read();
      if (!title.value.trim() || title.value.length > 160 || items.some(i => !i.label || i.label.length > 100 || i.cents === null)) {
        return issue('Check the description and each item. Enter USD like 125.50.');
      }
      const command = {
        title: title.value.trim(), date: date.value || null, lines: items,
        ...(existing ? { action: 'revise', ...version(existing) }
          : { action: 'quote', requestId, customerId: picker.value, sourceId: paper?.id || null }),
      };
      const preview = { ...command, customerId: picker.value, totalCents: items.reduce((n, i) => n + i.cents, 0) };
      show(heading('Review quote'), receipt(preview), hint('Save internally. No message, invoice or sale will be created.'),
        actions(primary('Save quote', () => save(command, detail)), button('Edit', edit)));
    }), button('Cancel', existing ? () => detail(existing) : list)));
    function edit() {
      show(heading(existing ? 'Revise quote' : 'New quote'));
      if (draft) root.append(node('p', draft), hint('Check all details. Choose the customer and date yourself.'));
      if (paper) root.append(hint('Inbox · ' + [paper.title, paper.party, paper.when].filter(Boolean).join(' · ')));
      root.append(form);
    }
    edit();
  }
  function receipt(item) {
    const card = node('article', null, 'serviceReceipt');
    const who = person(item.customerId);
    card.append(hint('Estimate · ' + store.storeName), heading(item.title),
      node('p', [who?.name || 'Unknown customer', who?.contact].filter(Boolean).join(' · ')));
    if (item.date) card.append(hint('Job date · ' + item.date));
    for (const line of item.lines) {
      const pair = node('div');
      pair.append(node('span', line.label), node('b', money(line.cents)));
      card.append(pair);
    }
    card.append(node('strong', 'Total  ·  ' + money(item.totalCents), 'serviceTotal'));
    return card;
  }
  function detail(item) {
    const quote = ['quote', 'declined'].includes(item.stage);
    show(button(quote ? '← Quotes' : '← Jobs', () => open(quote ? 'quotes' : 'jobs')),
      heading(stages[item.stage]), receipt(item));
    const transition = (action, text) => {
      const form = node('form');
      const date = action === 'accept' && field(form, 'Job date (optional)', item.date || '', 10, 'date');
      form.append(hint('This updates your work list only. No payment or sale will be recorded.'),
        actions(submit(form, 'Confirm', () => save({
          action, ...version(item), ...(date && { date: date.value || null }),
        }, detail)), button('Cancel', () => detail(item))));
      show(heading(text), receipt(item), form);
    };
    if (item.stage === 'quote') {
      root.append(primary('Customer accepted → Create job', () => transition('accept', 'Confirm customer acceptance')),
        actions(button('Revise', () => quoteForm({ existing: item })),
          button('Decline', () => transition('decline', 'Mark quote declined?')),
          button('Print / PDF', () => window.print())));
    }
    if (item.stage === 'job') root.append(primary('Mark complete', () => transition('complete', 'Mark job completed?')));
    if (person(item.customerId)) root.append(button('View customer history', () => profile(person(item.customerId))));
  }
  if (reference?.draft && projects) quoteForm({ draft: reference.draft });
  else list();
}
