// The signed-in page stays open while the owner sends the prefilled DM.
function whatsappConnection(storeId, storeName, signal, expanded = false) {
  const card = document.createElement('details');
  card.className = 'waLink';
  card.innerHTML =
    '<summary><img src="/integrations/whatsapp.svg" alt="" width="26" height="26">WhatsApp <span aria-live="polite">Checking…</span></summary><div aria-live="polite"></div>';
  const badge = card.querySelector('span');
  const content = card.querySelector('div');
  let timer,
    attempt = 0;
  const stop = () => {
    clearTimeout(timer);
    attempt++;
    content.replaceChildren();
  };
  signal?.addEventListener('abort', stop, { once: true });
  function element(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  function button(text, action) {
    const b = element('button', text);
    b.type = 'button';
    b.onclick = action;
    return b;
  }
  async function call(action, data = {}) {
    const response = await fetch('/api/onboarding/whatsapp', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, storeId, ...data }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Connection unavailable.');
    return result;
  }
  function connected(result) {
    badge.textContent = 'Connected';
    content.replaceChildren(
      element(
        'p',
        'Owner number ending in ' +
          result.ending +
          ' is linked to ' +
          storeName +
          '. Manage numbers in Settings → People and permissions.'
      )
    );
  }
  function retry(error) {
    badge.textContent = 'Unable to verify';
    content.replaceChildren(
      element('p', error.message || 'Could not connect.'),
      button('Start again', check)
    );
  }
  async function check() {
    stop();
    const current = attempt;
    content.textContent = 'Checking connection…';
    try {
      const status = await call('status');
      if (attempt !== current) return;
      if (status.connected === true) return connected(status);
      if (status.connected !== false) throw new Error('Could not check your WhatsApp number.');
      if (status.linkingReady === false) {
        badge.textContent = 'Setup unavailable';
        content.replaceChildren(
          element('p', 'Your number is not connected. OpsAI needs WhatsApp verification enabled on the server before it can create a link. You can continue using the app.'),
          button('Check again', check)
        );
        return;
      }
      badge.textContent = 'Not connected';
      const form = document.createElement('form');
      const label = element('label', 'Your WhatsApp number');
      const input = document.createElement('input');
      Object.assign(input, {
        type: 'tel',
        autocomplete: 'tel',
        required: true,
        maxLength: 32,
        placeholder: '+1 202 555 0142',
      });
      label.append(input);
      const submit = element('button', 'Create WhatsApp link');
      submit.type = 'submit';
      form.append(label, submit);
      content.replaceChildren(
        element(
          'p',
          'Email sign-in gives you access to OpsAI only. Connect your own number to ' +
            storeName +
            ' for sign-in and alerts. Include the country code. You’ll open WhatsApp and send a verification message.'
        ),
        form
      );
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        const phone = input.value.trim();
        input.disabled = true;
        try {
          const link = await call('start', { phone });
          if (attempt === current) pending(link, phone, current);
        } catch (e) {
          if (attempt === current) retry(e);
        }
      };
    } catch (e) {
      if (attempt === current) retry(e);
    }
  }
  function pending(link, phone, current) {
    const url = new URL(link.href);
    if (url.origin !== 'https://wa.me' || !link.code) throw new Error('Invalid WhatsApp link.');
    badge.textContent = 'Waiting';
    const open = element('a', 'Open WhatsApp ↗');
    open.href = url.href;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    const qr = document.createElement('canvas');
    qr.setAttribute('aria-label', 'Scan with your phone to open WhatsApp');
    if (window.OpsQRCode) {
      const matrix = new OpsQRCode(-1, 0);
      matrix.addData(url.href);
      matrix.make();
      const size = matrix.getModuleCount();
      qr.width = qr.height = (size + 8) * 5;
      const pen = qr.getContext('2d');
      pen.fillStyle = 'white';
      pen.fillRect(0, 0, qr.width, qr.height);
      pen.fillStyle = '#08233b';
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          if (matrix.isDark(y, x)) pen.fillRect((x + 4) * 5, (y + 4) * 5, 5, 5);
        }
    } else qr.hidden = true;
    const mobile = window.matchMedia('(max-width:760px)').matches;
    const instructions = element(
      'p',
      (mobile ? 'Open WhatsApp' : 'Scan or open WhatsApp') +
        ' and send the message from •••• ' +
        phone.replace(/\D/g, '').slice(-4) +
        '. Return here within 5 minutes.'
    );
    const cancel = button('Cancel', check);
    if (mobile) {
      const alternate = document.createElement('details');
      alternate.append(element('summary', 'Show QR code'), qr);
      content.replaceChildren(instructions, open, cancel, alternate);
    } else content.replaceChildren(instructions, qr, open, cancel);
    instructions.scrollIntoView({ block: 'nearest' });
    async function poll() {
      if (!card.isConnected || attempt !== current) return;
      try {
        if (Date.now() >= link.expiresAt) throw new Error('Connection link expired.');
        if (!document.hidden) {
          const status = await call('finish', { phone, code: link.code });
          if (attempt !== current) return;
          if (status.connected) return connected(status);
        }
        timer = setTimeout(poll, 4000);
      } catch (e) {
        if (attempt === current) retry(e);
      }
    }
    timer = setTimeout(poll, 2500);
  }
  // Check even when collapsed. Closing during verification cancels polling.
  card.open = expanded;
  let wasOpen = expanded;
  card.ontoggle = () => {
    if (wasOpen === card.open || signal?.aborted) return;
    wasOpen = card.open;
    if (!card.open) check();
  };
  check();
  return card;
}
