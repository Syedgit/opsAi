(function () {
  var confirmResolver = null;

  function escHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function ensureConfirmSheet() {
    if (document.getElementById('opsaiConfirm')) return;
    var el = document.createElement('div');
    el.id = 'opsaiConfirm';
    el.className = 'opsai-sheet';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML =
      '<div class="opsai-sheet-card">' +
        '<h2 id="opsaiConfirmTitle">Please confirm</h2>' +
        '<p id="opsaiConfirmBody"></p>' +
        '<div class="opsai-sheet-actions">' +
          '<button type="button" class="opsai-sheet-btn primary" id="opsaiConfirmOk">Confirm</button>' +
          '<button type="button" class="opsai-sheet-btn" id="opsaiConfirmCancel">Cancel</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(el);
    el.addEventListener('click', function (e) {
      if (e.target === el) closeConfirm(false);
    });
    document.getElementById('opsaiConfirmCancel').addEventListener('click', function () {
      closeConfirm(false);
    });
    document.getElementById('opsaiConfirmOk').addEventListener('click', function () {
      closeConfirm(true);
    });
  }

  function closeConfirm(ok) {
    var el = document.getElementById('opsaiConfirm');
    if (el) el.hidden = true;
    var resolve = confirmResolver;
    confirmResolver = null;
    if (resolve) resolve(!!ok);
  }

  function openConfirm(opts) {
    opts = opts || {};
    ensureConfirmSheet();
    var el = document.getElementById('opsaiConfirm');
    var title = document.getElementById('opsaiConfirmTitle');
    var body = document.getElementById('opsaiConfirmBody');
    var okBtn = document.getElementById('opsaiConfirmOk');
    title.textContent = opts.title || 'Please confirm';
    body.innerHTML = opts.html || escHtml(opts.body || '');
    okBtn.textContent = opts.confirmLabel || 'Confirm';
    okBtn.className = 'opsai-sheet-btn primary' + (opts.danger ? ' danger' : '');
    document.getElementById('opsaiConfirmCancel').textContent = opts.cancelLabel || 'Cancel';
    el.hidden = false;
  }

  window.opsai = {
    me: function () {
      return fetch('/api/auth/me').then(function (r) {
        return r.ok ? r.json() : null;
      }).catch(function () { return null; });
    },
    logout: function () {
      return fetch('/api/auth/logout', { method: 'POST' }).catch(function () {}).then(function () {
        try {
          Object.keys(sessionStorage).filter(key => key.startsWith('opsai.crew.')).forEach(key => sessionStorage.removeItem(key));
          localStorage.removeItem('authToken');
          localStorage.removeItem('user');
          localStorage.removeItem('skipOwnerOnboarding');
        } catch (e) {}
        (window.opsai.editorStore ? window.parent : window).location.href = '/login';
      });
    },
    /** In-app confirm sheet (replaces window.confirm). Returns Promise<boolean>. */
    confirm: function (opts) {
      return new Promise(function (resolve) {
        if (confirmResolver) closeConfirm(false);
        confirmResolver = resolve;
        openConfirm(opts);
      });
    },
    /** Last business the owner was in. A link with ?storeId= wins over this. */
    preferredStore: function () {
      try {
        var fromUrl = new URLSearchParams(location.search).get('storeId');
        if (fromUrl) return fromUrl;
        return sessionStorage.getItem('selectStoreId') || localStorage.getItem('opsaiStoreId') || '';
      } catch (e) {
        return '';
      }
    },
    rememberStore: function (id) {
      if (!id) return;
      try {
        sessionStorage.setItem('selectStoreId', id);
        localStorage.setItem('opsaiStoreId', id);
      } catch (e) {}
    },
  };

  var root = document.documentElement;
  var mode = root.getAttribute('data-app-shell') || 'app';
  // A full editor inside the signed-in workspace shares its navigation and store.
  var workspaceFrame = window.frameElement;
  if (workspaceFrame?.id === 'workspaceEditor' && typeof workspaceFrame.openWorkspaceLink === 'function') {
    root.classList.add('workspaceEditor');
    mode = 'editor';
    var editorStyle = document.createElement('link');
    editorStyle.rel = 'stylesheet';
    editorStyle.href = '/workspace-editor.css?v=2';
    document.head.appendChild(editorStyle);
    window.opsai.editorStore = workspaceFrame.dataset.store;
    window.opsai.rememberStore = function () {};
    document.addEventListener('click', function (event) {
      var link = event.target.closest('a[href]');
      if (!link || link.hasAttribute('download') || link.getAttribute('href').startsWith('#')) return;
      var next = new URL(link.href);
      if (next.origin !== location.origin || !['/crew','/tasks','/dashboard','/billing','/more','/today','/pricing','/onboarding'].includes(next.pathname)) {
        link.target = '_top';
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      workspaceFrame.openWorkspaceLink(next.href, link.querySelector('strong')?.textContent || link.textContent.trim().replace(/[‹›]/g, '').trim().slice(0, 45));
    }, true);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[role="dialog"]:not([hidden]), .modal.active, .modal.show')) {
        window.parent.document.getElementById('closeTool').focus();
      }
    });
  }
  var standalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.navigator.standalone === true;

  if (standalone) root.classList.add('app-standalone');

  if (standalone && mode === 'app' && !sessionStorage.getItem('opsai-inapp')) {
    root.classList.add('app-launch');
  }

  function hideSplash() {
    sessionStorage.setItem('opsai-inapp', '1');
    var splash = document.getElementById('appSplash');
    root.classList.remove('app-launch');
    if (!splash) return;
    splash.classList.add('go');
    setTimeout(function () {
      if (splash.parentNode) splash.parentNode.removeChild(splash);
    }, 320);
  }

  function sameOrigin(href) {
    try {
      return new URL(href, location.href).origin === location.origin;
    } catch (e) {
      return false;
    }
  }

  function keepInApp(event) {
    var a = event.target.closest && event.target.closest('a[href]');
    if (!a || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!sameOrigin(a.href)) return;
    if (a.hasAttribute('download')) return;
    if (a.getAttribute('href').charAt(0) === '#') return;
    if (a.target === '_blank') {
      event.preventDefault();
      location.assign(a.href);
    }
  }

  var installPrompt = null;
  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    installPrompt = event;
  });

  function isPhone() {
    return window.matchMedia('(hover: none) and (pointer: coarse)').matches || window.innerWidth <= 768;
  }

  function isIos() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function dismissKey() {
    return 'opsai-install-dismissed';
  }

  function shouldOfferInstall() {
    if (root.hasAttribute('data-defer-install') || standalone || mode !== 'app' || !isPhone()) return false;
    var until = Number(localStorage.getItem(dismissKey()) || 0);
    return Date.now() > until;
  }

  function closeInstall() {
    var el = document.getElementById('appInstall');
    if (el) el.classList.remove('open');
  }

  function snoozeInstall() {
    localStorage.setItem(dismissKey(), String(Date.now() + 14 * 24 * 60 * 60 * 1000));
    closeInstall();
  }

  function showInstall() {
    if (!shouldOfferInstall() || document.getElementById('appInstall')) return;
    var ios = isIos();
    var sheet = document.createElement('div');
    sheet.id = 'appInstall';
    sheet.innerHTML =
      '<div class="app-install-bg" data-install-dismiss="1"></div>' +
      '<div class="app-install-sheet" role="dialog" aria-labelledby="appInstallTitle">' +
        '<div class="app-install-handle"></div>' +
        '<h2 id="appInstallTitle">Open opsAi as an app</h2>' +
        '<p>Add it to your Home Screen. It opens full screen — no browser bar, like a business app.</p>' +
        (ios
          ? '<ol><li>Tap the Share button</li><li>Tap <strong>Add to Home Screen</strong></li><li>Open the opsAi icon</li></ol>'
          : '<p>Use the button below, or Chrome’s Install app menu.</p>') +
        '<div class="app-install-actions">' +
          (ios
            ? '<button type="button" class="app-install-primary" data-install-dismiss="1">Got it</button>'
            : '<button type="button" class="app-install-primary" data-install-android="1">Add to Home Screen</button>') +
          '<button type="button" class="app-install-ghost" data-install-dismiss="1">Not now</button>' +
        '</div>' +
      '</div>';
    sheet.addEventListener('click', function (event) {
      var t = event.target;
      if (t.getAttribute && t.getAttribute('data-install-android')) {
        if (installPrompt) {
          installPrompt.prompt();
          installPrompt.userChoice.then(function () {
            installPrompt = null;
            snoozeInstall();
          });
        } else {
          snoozeInstall();
        }
        return;
      }
      if (t.getAttribute && t.getAttribute('data-install-dismiss')) snoozeInstall();
    });
    document.body.appendChild(sheet);
    sheet.classList.add('open');
  }

  function currentStoreId() {
    try {
      var id = new URLSearchParams(location.search).get('storeId');
      if (id) return id;
      return sessionStorage.getItem('selectStoreId') || localStorage.getItem('opsaiStoreId') || '';
    } catch (e) {
      return '';
    }
  }

  function storeQuery() {
    var id = currentStoreId();
    return id ? ('?storeId=' + encodeURIComponent(id)) : '';
  }

  function pathTab() {
    var p = location.pathname.replace(/\/$/, '') || '/';
    if (p === '/crew' || p === '/chat') return 'chat';
    if (p === '/tasks') return 'tasks';
    if (p === '/today' || p === '/dashboard' || p === '/billing' || p === '/more' || p === '/pricing') return 'more';
    return '';
  }

  function featureId() {
    var p = location.pathname.replace(/\/$/, '') || '/';
    var q;
    try { q = new URLSearchParams(location.search); } catch (e) { q = new URLSearchParams(); }
    if (p === '/crew' || p === '/chat') return 'chat';
    if (p === '/today') return 'today';
    if (p === '/more') return 'profile';
    if (p === '/billing') return 'settings';
    if (p === '/tasks') return q.get('view') === 'setup' ? 'team' : 'operations';
    if (p === '/dashboard') {
      var page = q.get('page') || '';
      if (page === 'sales' || page === 'inbox' || page === 'orders') return 'sales';
      if (page === 'invoices' || page === 'expenses' || page === 'paidouts') return 'finances';
      if (page === 'summary') return 'reports';
      if (page === 'settings') return 'settings';
      return 'overview';
    }
    return '';
  }

  function withParams(path, extra) {
    var params = new URLSearchParams();
    var id = currentStoreId();
    if (id) params.set('storeId', id);
    if (extra) {
      Object.keys(extra).forEach(function (key) {
        if (extra[key]) params.set(key, extra[key]);
      });
    }
    var s = params.toString();
    return path + (s ? '?' + s : '');
  }

  function railIcon(paths) {
    return '<svg class="rail-ico" viewBox="0 0 24 24" aria-hidden="true" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>';
  }

  function labelsOn() {
    try { return localStorage.getItem('opsaiRailLabels') !== '0'; } catch (e) { return true; }
  }

  function applyRailWidth() {
    var on = labelsOn();
    document.documentElement.classList.toggle('opsai-rail-slim', !on);
    var btn = document.getElementById('opsaiRailToggle');
    if (!btn) return;
    btn.setAttribute('aria-expanded', on ? 'true' : 'false');
    btn.setAttribute('aria-label', on ? 'Hide labels' : 'Show labels');
    btn.innerHTML = railIcon(on ? '<path d="M15 6l-6 6 6 6"/>' : '<path d="M9 6l6 6-6 6"/>') + '<span>Labels</span>';
  }

  function mountDeskRail() {
    if (mode !== 'app') return;
    var current = featureId();
    if (!current) return;
    if (document.getElementById('opsaiRail')) return;
    root.classList.add('opsai-desk-rail');
    var rail = document.createElement('nav');
    rail.id = 'opsaiRail';
    rail.setAttribute('aria-label', 'Features');
    function item(href, id, label, icon) {
      return (
        '<a class="rail-item" data-feature="' + id + '" href="' + href + '" title="' + label + '"' +
        (current === id ? ' aria-current="page"' : '') + '>' +
        icon + '<span>' + label + '</span></a>'
      );
    }
    rail.innerHTML =
      '<a class="rail-brand" href="' + withParams('/dashboard') + '" title="OpsAI">' +
        '<img src="/logo.jpg" alt="">' +
        '<span>OpsAI</span></a>' +
      item(withParams('/dashboard'), 'overview', 'Overview', railIcon('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>')) +
      item(withParams('/crew'), 'chat', 'AI Assistant', railIcon('<path d="M12 3l1.2 3.6L17 8l-3.8 1.4L12 13l-1.2-3.6L7 8l3.8-1.4z"/><path d="M6 16h12"/>')) +
      item(withParams('/dashboard', { page: 'sales' }), 'sales', 'Sales & Revenue', railIcon('<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/>')) +
      item(withParams('/dashboard', { page: 'invoices' }), 'finances', 'Finances', railIcon('<rect x="4" y="6" width="16" height="13" rx="2"/><path d="M4 11h16M8 15h5"/>')) +
      item(withParams('/tasks'), 'operations', 'Operations', railIcon('<path d="M8 6h12M8 12h12M8 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>')) +
      item(withParams('/tasks', { view: 'setup' }), 'team', 'Team & Scheduling', railIcon('<path d="M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1"/><circle cx="9.5" cy="8" r="3"/><path d="M20 8v6M17 11h6"/>')) +
      item(withParams('/dashboard', { page: 'summary' }), 'reports', 'Reports & Analytics', railIcon('<path d="M4 19h16M7 16V9M12 16V5M17 16v-4"/>')) +
      item(withParams('/dashboard', { page: 'settings' }), 'settings', 'Settings', railIcon('<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2"/>')) +
      '<div class="rail-spacer"></div>' +
      '<div class="rail-foot">' +
        '<a class="rail-profile" id="opsaiProfileBtn" href="' + withParams('/tasks', { view: 'setup' }) + '"' + (current === 'profile' ? ' aria-current="page"' : '') + '>' +
          '<span class="rail-avatar" id="opsaiProfileMark">•</span>' +
          '<span class="rail-profile-name" id="opsaiProfileName">Business</span>' +
        '</a>' +
        '<button type="button" class="rail-collapse" id="opsaiRailToggle"></button>' +
      '</div>';
    document.body.appendChild(rail);
    applyRailWidth();
    document.getElementById('opsaiRailToggle').addEventListener('click', function () {
      try { localStorage.setItem('opsaiRailLabels', labelsOn() ? '0' : '1'); } catch (e) {}
      applyRailWidth();
    });
    tuneRail(rail);
    document.addEventListener('change', function (event) {
      var target = event.target;
      if (!target || target.id !== 'storeSelect') return;
      tuneRail(rail, target.value);
    });
  }

  var railStores = null;
  function tuneRail(rail, storeId) {
    function apply(stores) {
      var id = storeId;
      if (!id) {
        try { id = new URLSearchParams(location.search).get('storeId') || ''; } catch (e) { id = ''; }
      }
      var store = null;
      for (var i = 0; i < stores.length; i++) {
        if (stores[i].storeId === id) { store = stores[i]; break; }
      }
      if (!store && stores.length) store = stores[0];
      var inspection = rail.querySelector('[data-profile="inspection"]');
      if (inspection) inspection.hidden = !(store && store.storeType === 'seven_eleven');
      var nameEl = document.getElementById('opsaiProfileName');
      var markEl = document.getElementById('opsaiProfileMark');
      var label = store && store.storeName ? store.storeName : 'Business';
      if (nameEl) nameEl.textContent = label;
      if (markEl) markEl.textContent = label.trim().charAt(0).toUpperCase() || '•';
      var profileBtn = document.getElementById('opsaiProfileBtn');
      if (profileBtn) profileBtn.title = label;
      rail.querySelectorAll('a[href]').forEach(function (link) {
        try {
          var url = new URL(link.getAttribute('href'), location.origin);
          if (id) url.searchParams.set('storeId', id);
          if (url.pathname === '/billing') return;
          link.setAttribute('href', url.pathname + url.search);
        } catch (e) {}
      });
    }
    if (railStores) { apply(railStores); return; }
    fetch('/api/stores').then(function (res) { return res.ok ? res.json() : null; }).then(function (data) {
      railStores = (data && data.stores) || [];
      apply(railStores);
    }).catch(function () {});
  }

  function mountMobileTabs() {
    if (mode !== 'app' || !isPhone()) return;
    var tab = pathTab();
    if (!tab) return;
    if (document.getElementById('opsaiTabBar')) return;
    root.classList.add('opsai-mobile-tabs');
    var q = storeQuery();
    var bar = document.createElement('nav');
    bar.id = 'opsaiTabBar';
    bar.setAttribute('aria-label', 'Main');
    bar.innerHTML =
      '<a href="/crew' + q + '" data-tab="chat"' + (tab === 'chat' ? ' aria-current="page"' : '') + '>' +
        '<span class="tab-ico" aria-hidden="true">◎</span><span>Chat</span></a>' +
      '<a href="/tasks' + q + '" data-tab="tasks"' + (tab === 'tasks' ? ' aria-current="page"' : '') + '>' +
        '<span class="tab-ico" aria-hidden="true">☰</span><span>Tasks</span></a>' +
      '<a href="/more' + q + '" data-tab="more"' + (tab === 'more' || tab === 'reports' || tab === 'billing' ? ' aria-current="page"' : '') + '>' +
        '<span class="tab-ico" aria-hidden="true">···</span><span>More</span></a>';
    document.body.appendChild(bar);
  }

  function onReady() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});
    if (mode !== 'workspace') document.addEventListener('click', keepInApp);
    ensureConfirmSheet();
    mountDeskRail();
    mountMobileTabs();
    if (root.classList.contains('app-launch')) {
      var done = false;
      var finish = function () {
        if (done) return;
        done = true;
        hideSplash();
      };
      setTimeout(finish, 700);
      window.addEventListener('load', finish);
    } else {
      hideSplash();
    }
    if (mode !== 'editor' && shouldOfferInstall()) setTimeout(showInstall, 1200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady);
  else onReady();
})();
