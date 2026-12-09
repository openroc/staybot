/* staybot admin UI — vanilla JS, no build step, no dependencies. */
(function () {
  'use strict';

  // ---------------------------------------------------------------- helpers

  var CURRENCY = 'USD';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value;
        else if (key.slice(0, 2) === 'on') node.addEventListener(key.slice(2).toLowerCase(), value);
        else if (key === 'dataset') Object.keys(value).forEach(function (d) { node.dataset[d] = value[d]; });
        else node.setAttribute(key, value === true ? '' : String(value));
      });
    }
    (children || []).forEach(function (child) {
      if (child === null || child === undefined) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); }

  /** api('api/stats') -> parsed JSON. Throws Error with a readable message. */
  function api(path, options) {
    var opts = options || {};
    var init = { method: opts.method || 'GET', headers: {} };
    if (opts.body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    if (opts.headers) Object.keys(opts.headers).forEach(function (k) { init.headers[k] = opts.headers[k]; });
    return fetch(path, init).then(function (res) {
      return res.text().then(function (raw) {
        var data = null;
        if (raw) { try { data = JSON.parse(raw); } catch (e) { data = null; } }
        if (!res.ok) {
          var msg = (data && (data.error || data.message)) || ('HTTP ' + res.status + ' ' + res.statusText);
          var err = new Error(msg);
          err.status = res.status;
          err.payload = data;
          throw err;
        }
        if (data === null) throw new Error('Invalid JSON response from ' + path);
        return data;
      });
    });
  }

  var banner = $('#banner');
  var bannerText = $('#banner-text');
  var bannerTimer = null;

  function resetBannerStyle() {
    banner.style.background = '';
    banner.style.borderColor = '';
    banner.style.color = '';
  }

  function showError(message) {
    if (bannerTimer) { window.clearTimeout(bannerTimer); bannerTimer = null; }
    resetBannerStyle();
    bannerText.textContent = message;
    banner.hidden = false;
  }

  function clearError() {
    if (bannerTimer) { window.clearTimeout(bannerTimer); bannerTimer = null; }
    resetBannerStyle();
    banner.hidden = true;
    bannerText.textContent = '';
  }

  $('#banner-close').addEventListener('click', clearError);

  /** Wrap an async action: shows an inline banner instead of breaking the page. */
  function guard(promise, context) {
    clearError();
    return promise.catch(function (err) {
      showError((context ? context + ': ' : '') + (err && err.message ? err.message : String(err)));
      return null;
    });
  }

  // ---------------------------------------------------------------- formatting

  function money(value) {
    var num = Number(value || 0);
    return CURRENCY + ' ' + num.toFixed(2);
  }

  function num(value) {
    return String(Math.round(Number(value || 0)));
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function fmtLocal(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function relative(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var diffMs = d.getTime() - Date.now();
    var future = diffMs >= 0;
    var mins = Math.round(Math.abs(diffMs) / 60000);
    var text;
    if (mins < 1) text = 'just now';
    else if (mins < 60) text = mins + ' min';
    else if (mins < 60 * 24) text = Math.round(mins / 60) + ' h';
    else if (mins < 60 * 24 * 30) text = Math.round(mins / (60 * 24)) + ' d';
    else text = Math.round(mins / (60 * 24 * 30)) + ' mo';
    if (text === 'just now') return text;
    return future ? 'in ' + text : text + ' ago';
  }

  function badge(text, cls) {
    return el('span', { class: 'chip' + (cls ? ' ' + cls : ''), html: text });
  }

  function statusChip(status) {
    return el('span', { class: 'status ' + String(status || '').replace(/[^a-z_]/gi, ''), text: status || 'unknown' });
  }

  function chipList(pairs) {
    var wrap = el('div', { class: 'chips' });
    pairs.forEach(function (pair) {
      if (!pair) return;
      wrap.appendChild(el('span', {
        class: 'chip' + (pair[2] ? ' ' + pair[2] : ''),
        html: pair[0] + ' <strong>' + escapeHtml(pair[1]) + '</strong>'
      }));
    });
    return wrap;
  }

  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function table(headers, rows) {
    var t = el('table', { class: 'table' });
    var thead = el('thead');
    var htr = el('tr');
    headers.forEach(function (h) { htr.appendChild(el('th', { text: h.label, class: h.num ? 'num' : '' })); });
    thead.appendChild(htr);
    t.appendChild(thead);
    var tbody = el('tbody');
    if (!rows.length) {
      tbody.appendChild(el('tr', {}, [el('td', { colspan: String(headers.length), class: 'empty', text: 'Nothing to show.' })]));
    }
    rows.forEach(function (row) {
      var tr = el('tr');
      headers.forEach(function (h) {
        var cell = row[h.key];
        var td = el('td', { class: h.num ? 'num' : '' });
        if (cell instanceof HTMLElement) td.appendChild(cell);
        else td.textContent = cell === null || cell === undefined || cell === '' ? '—' : String(cell);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    t.appendChild(tbody);
    return t;
  }

  // ---------------------------------------------------------------- state

  var state = {
    view: 'dashboard',
    properties: [],
    propertyId: '',
    selectedMessageId: null,
    conversationId: null,
    chatTurns: [],
    kbItems: [],
    stats: null
  };

  var loaders = {
    dashboard: loadDashboard,
    inbox: loadInbox,
    chat: loadChat,
    schedule: loadSchedule,
    accounting: loadAccounting,
    knowledge: loadKnowledge
  };

  var titles = {
    dashboard: ['Dashboard', 'Portfolio snapshot'],
    inbox: ['Inbox', 'Airbnb guest messages'],
    chat: ['Chatbot tester', 'Try the guest concierge'],
    schedule: ['Scheduling', 'Bookings, tasks and conflicts'],
    accounting: ['Accounting', 'Invoices, aging and follow-up'],
    knowledge: ['Knowledge base', 'FAQ entries and retrieval test']
  };

  function setView(name) {
    if (!loaders[name]) name = 'dashboard';
    state.view = name;
    $$('.nav-item').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.dataset.view === name);
    });
    $$('.view').forEach(function (section) { section.hidden = section.dataset.view !== name; });
    var title = titles[name] || [name, ''];
    $('#view-title').textContent = title[0];
    $('#view-sub').textContent = title[1];
    if (window.location.hash.slice(1) !== name) {
      window.history.replaceState(null, '', '#' + name);
    }
    var loader = loaders[name];
    if (loader) guard(loader(), 'Could not load ' + title[0].toLowerCase());
  }

  $$('.nav-item').forEach(function (btn) {
    btn.addEventListener('click', function () { setView(btn.dataset.view); });
  });

  window.addEventListener('hashchange', function () {
    var name = window.location.hash.slice(1);
    if (name && name !== state.view) setView(name);
  });

  $('#btn-refresh').addEventListener('click', function () {
    var loader = loaders[state.view];
    if (loader) guard(loader(), 'Refresh failed');
  });

  $('#global-property').addEventListener('change', function (e) {
    state.propertyId = e.target.value;
    syncPropertySelectors();
    var loader = loaders[state.view];
    if (loader) guard(loader(), 'Could not load data');
  });

  function propertyQuery() {
    return state.propertyId ? '?propertyId=' + encodeURIComponent(state.propertyId) : '';
  }

  // ---------------------------------------------------------------- properties

  function loadProperties() {
    return api('api/properties').then(function (data) {
      state.properties = (data && data.items) || [];
      var select = $('#global-property');
      var current = state.propertyId;
      clear(select);
      select.appendChild(el('option', { value: '', text: 'All properties' }));
      state.properties.forEach(function (p) {
        select.appendChild(el('option', { value: p.id, text: p.name + ' (' + p.id + ')' }));
      });
      select.value = current || '';
      fillPropertySelect('#chat-property', state.propertyId || (state.properties[0] && state.properties[0].id));
      fillPropertySelect('#task-property', state.propertyId || (state.properties[0] && state.properties[0].id));
      fillPropertySelect('#kb-property', state.propertyId || 'global');
    });
  }

  function fillPropertySelect(selector, preferred) {
    var select = $(selector);
    if (!select) return;
    var current = preferred || select.value;
    clear(select);
    if (selector === '#kb-property') {
      select.appendChild(el('option', { value: 'global', text: 'global (all properties)' }));
    }
    state.properties.forEach(function (p) {
      select.appendChild(el('option', { value: p.id, text: p.name + ' (' + p.id + ')' }));
    });
    select.value = current;
    if (!select.value && select.options.length) select.selectedIndex = 0;
  }

  function syncPropertySelectors() {
    if (state.propertyId) {
      fillPropertySelect('#chat-property', state.propertyId);
      fillPropertySelect('#task-property', state.propertyId);
      fillPropertySelect('#kb-property', state.propertyId);
    }
  }

  function propertyName(id) {
    var p = state.properties.filter(function (x) { return x.id === id; })[0];
    return p ? p.name : (id || '—');
  }

  // ---------------------------------------------------------------- dashboard

  function loadDashboard() {
    return api('api/stats').then(function (data) {
      state.stats = data;
      var acct = data.accounting || {};
      var sched = data.schedule || {};
      var inbox = data.inbox || {};

      var tiles = $('#dash-tiles');
      clear(tiles);
      [
        ['Invoiced', money(acct.invoiced), acct.invoiced + ' invoices' , 'accent'],
        ['Outstanding', money(acct.outstanding), 'unpaid balance', 'warn'],
        ['Overdue', money(acct.overdue), 'past due date', 'danger'],
        ['Collected (month)', money(acct.collectedThisMonth), 'collection rate ' + (acct.collectionRate || 0) + '%', 'ok'],
        ['Expected revenue', money(acct.expectedRevenue), 'from bookings', ''],
        ['Open tasks', num(sched.openTasks), sched.tasks + ' total tasks', sched.openTasks ? 'warn' : ''],
        ['Conflicts', num(sched.conflicts), 'need attention', sched.conflicts ? 'danger' : 'ok'],
        ['Messages', num(inbox.total), inbox.new + ' new / ' + inbox.escalated + ' escalated', inbox.new ? 'warn' : ''],
        ['Properties', num(data.properties), num(data.conversations) + ' conversations', '']
      ].forEach(function (t) {
        tiles.appendChild(el('div', { class: 'tile ' + (t[3] || '') }, [
          el('div', { class: 'tile-label', text: t[0] }),
          el('div', { class: 'tile-value', text: t[1] }),
          el('div', { class: 'tile-sub', text: t[2] })
        ]));
      });

      $('#dash-generated').textContent = 'updated ' + fmtLocal(data.generatedAt);

      var bars = $('#dash-bars');
      clear(bars);
      var max = Math.max(acct.invoiced || 0, acct.outstanding || 0, acct.collectedThisMonth || 0, 1);
      bars.appendChild(barRow('Invoiced', acct.invoiced, max, 'invoiced'));
      bars.appendChild(barRow('Collected', acct.collectedThisMonth, max, 'collected'));
      bars.appendChild(barRow('Outstanding', acct.outstanding, max, 'outstanding'));
      bars.appendChild(barRow('Overdue', acct.overdue, max, 'overdue'));

      var ops = $('#dash-ops');
      clear(ops);
      [
        ['Bookings', num(sched.bookings)],
        ['Tasks', num(sched.tasks)],
        ['Open tasks', num(sched.openTasks)],
        ['Conflicts', num(sched.conflicts)],
        ['Properties', num(data.properties)],
        ['Conversations', num(data.conversations)],
        ['New messages', num(inbox.new)],
        ['Needs host', num(inbox.needsHost)],
        ['Auto-send eligible', num(inbox.autoSendEligible)]
      ].forEach(function (kv) {
        ops.appendChild(el('div', { class: 'kv-item' }, [
          el('div', { class: 'kv-label', text: kv[0] }),
          el('div', { class: 'kv-value', text: kv[1] })
        ]));
      });

      var pipe = $('#dash-inbox');
      clear(pipe);
      [
        ['total', inbox.total, ''],
        ['new', inbox.new, 'warn'],
        ['drafted', inbox.drafted, 'info'],
        ['escalated', inbox.escalated, 'danger'],
        ['replied', inbox.replied, 'ok'],
        ['needsHost', inbox.needsHost, 'danger'],
        ['autoSendEligible', inbox.autoSendEligible, 'ok']
      ].forEach(function (p) {
        pipe.appendChild(badge(p[0] + ' <strong>' + num(p[1]) + '</strong>', p[2]));
      });

      var navBadge = $('#nav-inbox-badge');
      navBadge.textContent = String(inbox.new || 0);
      navBadge.hidden = !inbox.new;
      var navSched = $('#nav-schedule-badge');
      navSched.textContent = String(sched.conflicts || 0);
      navSched.hidden = !sched.conflicts;

      $('#side-meta').textContent = 'staybot · ' + num(data.properties) + ' properties · ' +
        'updated ' + fmtLocal(data.generatedAt);
    });
  }

  function barRow(label, value, max, cls) {
    var amount = Number(value || 0);
    var pct = max > 0 ? Math.max(1, Math.round((amount / max) * 100)) : 0;
    return el('div', { class: 'bar-row' }, [
      el('div', { class: 'bar-label', text: label }),
      el('div', { class: 'bar-track' }, [el('div', { class: 'bar-fill ' + (cls || ''), style: 'width:' + pct + '%' })]),
      el('div', { class: 'bar-value', text: money(amount) })
    ]);
  }

  // ---------------------------------------------------------------- inbox

  function loadInbox() {
    return api('api/messages/inbox' + propertyQuery()).then(function (data) {
      var items = (data.items || []).filter(function (m) { return m.direction !== 'outbound'; });
      var stats = data.stats || {};

      var statsWrap = $('#inbox-stats');
      clear(statsWrap);
      [
        ['total', stats.total, ''],
        ['new', stats.new, 'warn'],
        ['drafted', stats.drafted, 'info'],
        ['escalated', stats.escalated, 'danger'],
        ['replied', stats.replied, 'ok'],
        ['needsHost', stats.needsHost, 'danger'],
        ['autoSendEligible', stats.autoSendEligible, 'ok']
      ].forEach(function (p) { statsWrap.appendChild(badge(p[0] + ' <strong>' + num(p[1]) + '</strong>', p[2])); });

      state.__inboxOrder = items.map(function (m) { return m.id; });

      var list = $('#inbox-list');
      clear(list);
      if (!items.length) {
        list.appendChild(el('div', { class: 'empty', text: 'No inbound messages. Use "Sync inbox".' }));
      }
      items.forEach(function (msg) {
        var meta = el('div', { class: 'msg-meta' }, [
          el('span', { text: relative(msg.receivedAt) }),
          el('span', { text: propertyName(msg.propertyId) })
        ]);
        if (msg.needsHost) meta.appendChild(el('span', { class: 'chip danger', text: 'needs host' }));
        if (msg.autoSendEligible) meta.appendChild(el('span', { class: 'chip ok', text: 'auto-send eligible' }));
        if (msg.escalate) meta.appendChild(el('span', { class: 'chip warn', text: 'escalate' }));

        var item = el('div', {
          class: 'msg-item' + (msg.id === state.selectedMessageId ? ' is-selected' : ''),
          onclick: function () { selectMessage(msg.id); }
        }, [
          el('div', { class: 'msg-row' }, [
            el('div', { class: 'msg-name', text: msg.guestName || 'Guest' }),
            statusChip(msg.status)
          ]),
          el('div', { class: 'msg-subject', text: msg.subject || '(no subject)' }),
          meta
        ]);
        list.appendChild(item);
      });

      if (state.selectedMessageId) {
        var found = items.filter(function (m) { return m.id === state.selectedMessageId; })[0];
        if (found) renderMessage(found);
        else { state.selectedMessageId = null; clear($('#inbox-detail')); }
      } else if (items.length) {
        selectMessage(items[0].id);
      } else {
        clear($('#inbox-detail'));
        $('#inbox-detail').appendChild(el('div', { class: 'empty', text: 'Select a message to see the body, AI draft and guardrails.' }));
      }
    });
  }

  function selectMessage(id) {
    state.selectedMessageId = id;
    var order = state.__inboxOrder || [];
    var pos = order.indexOf(id);
    var items = $$('#inbox-list .msg-item');
    items.forEach(function (node) { node.classList.remove('is-selected'); });
    if (pos >= 0 && items[pos]) items[pos].classList.add('is-selected');
    guard(api('api/messages/' + encodeURIComponent(id)).then(function (msg) {
      renderMessage(msg);
    }), 'Could not open message');
  }

  function renderMessage(msg) {
    var box = $('#inbox-detail');
    clear(box);
    box.appendChild(el('div', { class: 'detail-label', text: 'From' }));
    box.appendChild(el('div', { class: 'item-title', text: (msg.guestName || 'Guest') + ' · ' + (msg.subject || '(no subject)') }));
    box.appendChild(el('div', { class: 'item-sub', text: propertyName(msg.propertyId) + ' · ' + fmtLocal(msg.receivedAt) + ' (' + relative(msg.receivedAt) + ')' }));

    box.appendChild(el('div', { class: 'detail-label', style: 'margin-top:8px', text: 'Message' }));
    box.appendChild(el('div', { class: 'msg-body', text: msg.body || '' }));

    box.appendChild(el('div', { class: 'detail-label', style: 'margin-top:8px', text: 'AI draft' }));
    box.appendChild(el('div', { class: 'msg-body draft', text: msg.aiReply || 'No draft yet.' }));

    var chips = el('div', { class: 'chips', style: 'margin-top:8px' });
    chips.appendChild(statusChip(msg.status));
    chips.appendChild(badge('intent <strong>' + escapeHtml(msg.intent || 'n/a') + '</strong>'));
    chips.appendChild(badge('confidence <strong>' + (msg.confidence === null || msg.confidence === undefined ? 'n/a' : msg.confidence) + '</strong>', 'info'));
    if (msg.needsHost) chips.appendChild(badge('needs host', 'danger'));
    if (msg.escalate) chips.appendChild(badge('escalate', 'warn'));
    if (msg.autoSendEligible) chips.appendChild(badge('auto-send eligible', 'ok'));
    box.appendChild(chips);

    var actions = el('div', { class: 'row-actions', style: 'margin-top:10px' });
    actions.appendChild(el('button', {
      class: 'btn btn-sm', text: 'Draft',
      onclick: function () {
        guard(api('api/messages/' + encodeURIComponent(msg.id) + '/draft', { method: 'POST' })
          .then(function () { return loadInbox(); }), 'Draft failed');
      }
    }));
    actions.appendChild(el('button', {
      class: 'btn btn-sm btn-primary', text: 'Send',
      onclick: function () {
        guard(api('api/messages/' + encodeURIComponent(msg.id) + '/send', { method: 'POST' })
          .then(function () { return loadInbox(); }), 'Send failed');
      }
    }));
    box.appendChild(actions);
  }

  $('#btn-sync').addEventListener('click', function () {
    guard(api('api/messages/sync', { method: 'POST' })
      .then(function (res) {
        var imported = res && res.imported !== undefined ? res.imported : 0;
        var mode = res && res.mode ? res.mode : '';
        showBannerOk('Inbox synced (' + mode + '), ' + imported + ' message(s) imported.');
        return loadInbox();
      }), 'Sync failed');
  });

  $('#btn-draft-all').addEventListener('click', function () {
    guard(api('api/messages/draft-all', { method: 'POST' })
      .then(function (res) {
        var count = res && res.drafted !== undefined ? res.drafted : 0;
        showBannerOk(count + ' message(s) drafted.');
        return loadInbox();
      }), 'Draft all failed');
  });

  function showBannerOk(message) {
    if (bannerTimer) { window.clearTimeout(bannerTimer); bannerTimer = null; }
    resetBannerStyle();
    bannerText.textContent = message;
    banner.style.background = 'var(--ok-soft)';
    banner.style.borderColor = '#bfe3cb';
    banner.style.color = 'var(--ok)';
    banner.hidden = false;
    bannerTimer = window.setTimeout(function () {
      bannerTimer = null;
      resetBannerStyle();
      banner.hidden = true;
    }, 4000);
  }

  // ---------------------------------------------------------------- chatbot tester

  function loadChat() {
    return loadProperties().then(function () {
      var transcript = $('#chat-transcript');
      if (!state.chatTurns.length) {
        clear(transcript);
        transcript.appendChild(el('div', { class: 'empty', text: 'Send a guest message to see the reply, intent and FAQ sources.' }));
      }
    });
  }

  function renderTranscript() {
    var box = $('#chat-transcript');
    clear(box);
    if (!state.chatTurns.length) {
      box.appendChild(el('div', { class: 'empty', text: 'Send a guest message to see the reply, intent and FAQ sources.' }));
      return;
    }
    state.chatTurns.forEach(function (turn) {
      box.appendChild(el('div', { class: 'turn ' + turn.role }, [
        el('div', { class: 'turn-turn', text: turn.role === 'guest' ? 'Guest' : 'staybot' }),
        el('div', { text: turn.text })
      ]));
    });
    box.scrollTop = box.scrollHeight;
  }

  $('#chat-send').addEventListener('click', function () {
    var input = $('#chat-message');
    var text = input.value.trim();
    if (!text) { showError('Type a message first.'); return; }
    var propertyId = $('#chat-property').value;
    if (!propertyId) { showError('No property selected.'); return; }
    var payload = {
      propertyId: propertyId,
      message: text,
      guestName: $('#chat-guest').value || 'Guest',
      conversationId: state.conversationId,
      channel: 'web'
    };
    input.value = '';
    state.chatTurns.push({ role: 'guest', text: text });
    renderTranscript();
    guard(api('api/chat', { method: 'POST', body: payload }).then(function (res) {
      state.conversationId = res.conversationId || state.conversationId;
      state.chatTurns.push({ role: 'bot', text: res.reply || '' });
      renderTranscript();
      renderChatMeta(res);
    }), 'Chat failed');
  });

  $('#chat-message').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); $('#chat-send').click(); }
  });

  $('#chat-reset').addEventListener('click', function () {
    state.conversationId = null;
    state.chatTurns = [];
    clear($('#chat-meta'));
    renderTranscript();
  });

  function renderChatMeta(res) {
    var box = $('#chat-meta');
    clear(box);
    box.appendChild(chipList([
      ['intent', res.intent || 'n/a', 'info'],
      ['confidence', res.confidence === null || res.confidence === undefined ? 'n/a' : res.confidence, ''],
      ['sentiment', res.sentiment || 'n/a', res.sentiment === 'negative' ? 'danger' : ''],
      ['handledBy', res.handledBy || 'n/a', 'info'],
      ['needsHost', res.needsHost ? 'yes' : 'no', res.needsHost ? 'danger' : 'ok'],
      ['escalate', res.escalate ? 'yes' : 'no', res.escalate ? 'warn' : 'ok'],
      ['conversationId', res.conversationId || '—', '']
    ]));

    var sources = res.sources || [];
    if (sources.length) {
      var ul = el('ul', { class: 'sources' });
      sources.forEach(function (s) {
        ul.appendChild(el('li', { html: escapeHtml(s.question) + ' — score <strong>' + escapeHtml(s.score) + '</strong>' }));
      });
      box.appendChild(el('div', { class: 'detail-label', text: 'FAQ sources used' }));
      box.appendChild(ul);
    } else {
      box.appendChild(el('div', { class: 'detail-label', text: 'FAQ sources used' }));
      box.appendChild(el('div', { class: 'sources', text: 'No knowledge-base match for this turn.' }));
    }
  }

  // ---------------------------------------------------------------- scheduling

  function loadSchedule() {
    return Promise.all([
      api('api/schedule/summary' + propertyQuery()),
      api('api/schedule/tasks' + propertyQuery())
    ]).then(function (results) {
      var summary = results[0] || {};
      var taskData = results[1] || {};
      var totals = summary.totals || {};
      var upcoming = summary.upcoming || [];
      var conflicts = summary.conflicts || [];
      var tasks = taskData.items || [];

      var tiles = $('#sched-tiles');
      clear(tiles);
      [
        ['Bookings', num(totals.bookings), 'all time', ''],
        ['Tasks', num(totals.tasks), 'all time', ''],
        ['Open tasks', num(totals.openTasks), 'not done', totals.openTasks ? 'warn' : 'ok'],
        ['Conflicts', num(totals.conflicts), 'need attention', totals.conflicts ? 'danger' : 'ok']
      ].forEach(function (t) {
        tiles.appendChild(el('div', { class: 'tile ' + (t[3] || '') }, [
          el('div', { class: 'tile-label', text: t[0] }),
          el('div', { class: 'tile-value', text: t[1] }),
          el('div', { class: 'tile-sub', text: t[2] })
        ]));
      });

      var upcomingTable = $('#sched-upcoming');
      clear(upcomingTable);
      upcomingTable.appendChild(table([
        { key: 'checkIn', label: 'Check-in' },
        { key: 'checkOut', label: 'Check-out' },
        { key: 'guestName', label: 'Guest' },
        { key: 'propertyName', label: 'Property' },
        { key: 'total', label: 'Total', num: true },
        { key: 'status', label: 'Status' }
      ], upcoming.map(function (b) {
        return {
          checkIn: fmtDate(b.checkIn),
          checkOut: fmtDate(b.checkOut),
          guestName: b.guestName || 'Guest',
          propertyName: propertyName(b.propertyId),
          total: money(b.total),
          status: statusChip(b.status)
        };
      })));

      var conflictBox = $('#sched-conflicts');
      clear(conflictBox);
      if (!conflicts.length) {
        conflictBox.appendChild(el('div', { class: 'empty', text: 'No conflicts detected.' }));
      }
      conflicts.forEach(function (c) {
        conflictBox.appendChild(el('div', { class: 'item conflict-' + String(c.severity || 'low') }, [
          el('div', { class: 'item-head' }, [
            el('div', { class: 'item-title', text: c.type || 'conflict' }),
            badge('severity <strong>' + escapeHtml(c.severity || 'n/a') + '</strong>', c.severity === 'high' ? 'danger' : 'warn')
          ]),
          el('div', { class: 'item-text', text: c.message || '' }),
          el('div', { class: 'item-sub', text: propertyName(c.propertyId) })
        ]));
      });

      var taskTable = $('#sched-tasks');
      clear(taskTable);
      taskTable.appendChild(table([
        { key: 'start', label: 'Start' },
        { key: 'type', label: 'Type' },
        { key: 'propertyName', label: 'Property' },
        { key: 'assignee', label: 'Assignee' },
        { key: 'status', label: 'Status' },
        { key: 'actions', label: '' }
      ], tasks.map(function (t) {
        var select = el('select', { class: 'status-select', onchange: function (e) { patchTask(t.id, e.target.value); } });
        ['scheduled', 'in_progress', 'done', 'cancelled'].forEach(function (s) {
          select.appendChild(el('option', { value: s, text: s }));
        });
        select.value = t.status || 'scheduled';
        return {
          start: fmtLocal(t.start) + ' (' + relative(t.start) + ')',
          type: t.type || '—',
          propertyName: propertyName(t.propertyId),
          assignee: t.assignee || '—',
          status: statusChip(t.status),
          actions: select
        };
      })));
    });
  }

  function patchTask(id, status) {
    guard(api('api/schedule/tasks/' + encodeURIComponent(id), { method: 'PATCH', body: { status: status } })
      .then(function () { return loadSchedule(); }), 'Could not update task');
  }

  $('#btn-generate').addEventListener('click', function () {
    var body = {};
    if (state.propertyId) body.propertyId = state.propertyId;
    guard(api('api/schedule/generate', { method: 'POST', body: body })
      .then(function (res) {
        showBannerOk((res && res.created !== undefined ? res.created : 0) + ' turnover task(s) created.');
        return loadSchedule();
      }), 'Could not generate turnover tasks');
  });

  $('#task-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var propertyId = $('#task-property').value;
    if (!propertyId) { showError('No property available for the task.'); return; }
    var startRaw = $('#task-start').value;
    var body = {
      propertyId: propertyId,
      type: $('#task-type').value,
      start: new Date(startRaw).toISOString(),
      durationMinutes: Number($('#task-duration').value || 90),
      assignee: $('#task-assignee').value || null,
      notes: $('#task-notes').value || ''
    };
    guard(api('api/schedule/tasks', { method: 'POST', body: body }).then(function () {
      $('#task-notes').value = '';
      $('#task-assignee').value = '';
      showBannerOk('Task created.');
      return loadSchedule();
    }), 'Could not create task');
  });

  $('#suggest-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var bookingId = $('#suggest-booking').value.trim();
    if (!bookingId) { showError('Enter a booking id.'); return; }
    guard(api('api/schedule/suggestions?bookingId=' + encodeURIComponent(bookingId)).then(function (data) {
      var box = $('#suggest-list');
      clear(box);
      var items = (data && data.items) || [];
      if (!items.length) {
        box.appendChild(el('div', { class: 'empty', text: 'No suggestions for this booking.' }));
        return;
      }
      items.forEach(function (s) {
        box.appendChild(el('div', { class: 'item' }, [
          el('div', { class: 'item-head' }, [
            el('div', { class: 'item-title', text: fmtLocal(s.start) + ' → ' + fmtLocal(s.end) }),
            badge(s.available ? 'available' : 'blocked', s.available ? 'ok' : 'danger')
          ]),
          el('div', { class: 'item-sub', text: s.reason || '' })
        ]));
      });
    }), 'Could not load suggestions');
  });

  // ---------------------------------------------------------------- accounting

  function loadAccounting() {
    var month = $('#recon-month').value;
    var reconQuery = [];
    if (state.propertyId) reconQuery.push('propertyId=' + encodeURIComponent(state.propertyId));
    if (month) reconQuery.push('month=' + encodeURIComponent(month));
    var reconPath = 'api/accounting/reconcile' + (reconQuery.length ? '?' + reconQuery.join('&') : '');
    return Promise.all([
      api('api/accounting/summary' + propertyQuery()),
      api('api/accounting/invoices' + propertyQuery()),
      api('api/accounting/reminders' + propertyQuery()),
      api(reconPath)
    ]).then(function (results) {
      var summary = results[0] || {};
      var totals = summary.totals || {};
      var aging = summary.aging || {};
      var overdue = summary.overdueInvoices || [];
      var invoices = (results[1] && results[1].items) || [];
      var reminders = (results[2] && results[2].items) || [];
      var recon = results[3] || {};

      var tiles = $('#acct-tiles');
      clear(tiles);
      [
        ['Invoices', num(totals.invoices), 'all invoices', ''],
        ['Invoiced', money(totals.invoiced), 'total billed', 'accent'],
        ['Outstanding', money(totals.outstanding), 'unpaid balance', 'warn'],
        ['Overdue', money(totals.overdue), overdue.length + ' invoice(s)', 'danger'],
        ['Collected (month)', money(totals.collectedThisMonth), 'rate ' + (totals.collectionRate || 0) + '%', 'ok'],
        ['Expected revenue', money(totals.expectedRevenue), 'from bookings', '']
      ].forEach(function (t) {
        tiles.appendChild(el('div', { class: 'tile ' + (t[3] || '') }, [
          el('div', { class: 'tile-label', text: t[0] }),
          el('div', { class: 'tile-value', text: t[1] }),
          el('div', { class: 'tile-sub', text: t[2] })
        ]));
      });

      var agingBox = $('#acct-aging');
      clear(agingBox);
      var agingMax = Math.max.apply(null, [aging.current, aging['1-7'], aging['8-30'], aging['31-60'], aging['60+'], aging.paid, 1].map(function (v) { return Number(v || 0); }));
      [
        ['Current', aging.current, ''],
        ['1-7 days', aging['1-7'], 'outstanding'],
        ['8-30 days', aging['8-30'], 'outstanding'],
        ['31-60 days', aging['31-60'], 'overdue'],
        ['60+ days', aging['60+'], 'overdue'],
        ['Paid', aging.paid, 'collected']
      ].forEach(function (row) {
        agingBox.appendChild(barRow(row[0], row[1], agingMax, row[2]));
      });

      var overdueTable = $('#acct-overdue');
      clear(overdueTable);
      overdueTable.appendChild(table([
        { key: 'guestName', label: 'Guest' },
        { key: 'balance', label: 'Balance', num: true },
        { key: 'dueDate', label: 'Due' },
        { key: 'daysOverdue', label: 'Days late', num: true }
      ], overdue.map(function (o) {
        return {
          guestName: o.guestName || 'Guest',
          balance: money(o.balance),
          dueDate: fmtDate(o.dueDate),
          daysOverdue: num(o.daysOverdue)
        };
      })));

      var invoiceTable = $('#acct-invoices');
      clear(invoiceTable);
      invoiceTable.appendChild(table([
        { key: 'guestName', label: 'Guest' },
        { key: 'propertyName', label: 'Property' },
        { key: 'amount', label: 'Amount', num: true },
        { key: 'paid', label: 'Paid', num: true },
        { key: 'balance', label: 'Balance', num: true },
        { key: 'dueDate', label: 'Due' },
        { key: 'status', label: 'Status' }
      ], invoices.map(function (inv) {
        return {
          guestName: inv.guestName || 'Guest',
          propertyName: propertyName(inv.propertyId),
          amount: money(inv.amount),
          paid: money(inv.paid),
          balance: money(inv.balance),
          dueDate: fmtDate(inv.dueDate),
          status: statusChip(inv.status)
        };
      })));

      var reconBox = $('#acct-recon');
      clear(reconBox);
      [
        ['Month', recon.month || '—'],
        ['Booked revenue', money(recon.bookedRevenue)],
        ['Invoiced', money(recon.invoiced)],
        ['Collected', money(recon.collected)],
        ['Outstanding', money(recon.outstanding)]
      ].forEach(function (kv) {
        reconBox.appendChild(el('div', { class: 'kv-item' }, [
          el('div', { class: 'kv-label', text: kv[0] }),
          el('div', { class: 'kv-value', text: kv[1] })
        ]));
      });
      var missing = recon.bookingsWithoutInvoice || [];
      reconBox.appendChild(el('div', { class: 'kv-item', style: 'grid-column:1/-1' }, [
        el('div', { class: 'kv-label', text: 'Bookings without invoice' }),
        el('div', { class: 'kv-value', text: missing.length ? missing.map(function (b) {
          return (b.guestName || 'Guest') + ' (' + fmtDate(b.checkIn) + ', ' + money(b.total) + ')';
        }).join(' · ') : 'None' })
      ]));

      var remBox = $('#acct-reminders');
      clear(remBox);
      if (!reminders.length) {
        remBox.appendChild(el('div', { class: 'empty', text: 'No reminder drafts. Use "Generate reminders".' }));
      }
      reminders.forEach(function (r) {
        var actions = el('div', { class: 'row-actions' });
        if (r.status !== 'sent') {
          actions.appendChild(el('button', {
            class: 'btn btn-sm btn-primary', text: 'Mark sent',
            onclick: function () {
              guard(api('api/accounting/reminders/' + encodeURIComponent(r.id) + '/send', { method: 'POST' })
                .then(function () { showBannerOk('Reminder marked sent.'); return loadAccounting(); }), 'Could not mark reminder sent');
            }
          }));
        }
        remBox.appendChild(el('div', { class: 'item' }, [
          el('div', { class: 'item-head' }, [
            el('div', { class: 'item-title', text: (r.guestName || 'Guest') + ' · ' + (r.tier || 'reminder') }),
            el('div', { class: 'row-actions' }, [statusChip(r.status), badge(money(r.amount))])
          ]),
          el('div', { class: 'item-sub', text: (r.daysOverdue || 0) + ' day(s) overdue · ' + propertyName(r.propertyId) }),
          el('div', { class: 'item-text', text: r.body || '' }),
          actions
        ]));
      });
    });
  }

  $('#btn-reminders').addEventListener('click', function () {
    var body = {};
    if (state.propertyId) body.propertyId = state.propertyId;
    guard(api('api/accounting/reminders/generate', { method: 'POST', body: body })
      .then(function (res) {
        showBannerOk((res && res.created !== undefined ? res.created : 0) + ' reminder draft(s) created.');
        return loadAccounting();
      }), 'Could not generate reminders');
  });

  $('#recon-form').addEventListener('submit', function (e) {
    e.preventDefault();
    guard(loadAccounting(), 'Could not run reconciliation');
  });

  // ---------------------------------------------------------------- knowledge

  function loadKnowledge() {
    return loadProperties().then(function () {
      return api('api/knowledge' + (state.propertyId ? '?propertyId=' + encodeURIComponent(state.propertyId) : ''));
    }).then(function (data) {
      state.kbItems = (data && data.items) || [];
      renderKbList();
    });
  }

  function renderKbList() {
    var list = $('#kb-list');
    clear(list);
    var filter = ($('#kb-filter').value || '').toLowerCase();
    var items = state.kbItems.filter(function (item) {
      if (!filter) return true;
      return (item.question || '').toLowerCase().indexOf(filter) >= 0 ||
        (item.answer || '').toLowerCase().indexOf(filter) >= 0 ||
        (item.intent || '').toLowerCase().indexOf(filter) >= 0;
    });
    if (!items.length) {
      list.appendChild(el('div', { class: 'empty', text: 'No entries match.' }));
      return;
    }
    items.forEach(function (item) {
      var chips = el('div', { class: 'chips', style: 'margin-top:5px' });
      chips.appendChild(badge('property <strong>' + escapeHtml(item.propertyId || 'global') + '</strong>'));
      if (item.intent) chips.appendChild(badge('intent <strong>' + escapeHtml(item.intent) + '</strong>', 'info'));
      if (item.pinned) chips.appendChild(badge('pinned', 'ok'));
      (item.tags || []).forEach(function (tag) { chips.appendChild(badge(escapeHtml(tag))); });
      list.appendChild(el('div', {
        class: 'item',
        style: 'cursor:pointer',
        onclick: function () { fillKbForm(item); }
      }, [
        el('div', { class: 'item-head' }, [el('div', { class: 'item-title', text: item.question || '(no question)' })]),
        el('div', { class: 'item-text', style: 'margin-top:4px', text: item.answer || '' }),
        chips
      ]));
    });
  }

  function fillKbForm(item) {
    $('#kb-id').value = item.id || '';
    $('#kb-property').value = item.propertyId || 'global';
    $('#kb-question').value = item.question || '';
    $('#kb-answer').value = item.answer || '';
    $('#kb-tags').value = (item.tags || []).join(', ');
    $('#kb-intent').value = item.intent || '';
    $('#kb-pinned').checked = Boolean(item.pinned);
    $('#kb-question').focus();
  }

  $('#kb-new').addEventListener('click', function () {
    $('#kb-id').value = '';
    $('#kb-question').value = '';
    $('#kb-answer').value = '';
    $('#kb-tags').value = '';
    $('#kb-intent').value = '';
    $('#kb-pinned').checked = false;
  });

  $('#kb-filter').addEventListener('input', renderKbList);

  $('#kb-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var payload = {
      id: $('#kb-id').value || undefined,
      propertyId: $('#kb-property').value || 'global',
      question: $('#kb-question').value.trim(),
      answer: $('#kb-answer').value.trim(),
      tags: $('#kb-tags').value.split(',').map(function (t) { return t.trim(); }).filter(Boolean),
      intent: $('#kb-intent').value.trim() || null,
      pinned: $('#kb-pinned').checked
    };
    guard(api('api/knowledge', { method: 'POST', body: payload }).then(function () {
      showBannerOk(payload.id ? 'Entry updated.' : 'Entry created.');
      return loadKnowledge();
    }), 'Could not save knowledge entry');
  });

  $('#kb-search-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var q = $('#kb-search-q').value.trim();
    var propertyId = $('#kb-property').value || '';
    guard(api('api/knowledge/search', { method: 'POST', body: { q: q, propertyId: propertyId || null } })
      .then(function (data) {
        var box = $('#kb-search-results');
        clear(box);
        var results = (data && data.results) || [];
        if (!results.length) {
          box.appendChild(el('div', { class: 'empty', text: 'No matches for "' + q + '".' }));
          return;
        }
        results.forEach(function (r) {
          box.appendChild(el('div', { class: 'item' }, [
            el('div', { class: 'item-head' }, [
              el('div', { class: 'item-title', text: r.question || '' }),
              badge('score <strong>' + escapeHtml(r.score) + '</strong>', 'info')
            ]),
            el('div', { class: 'item-text', text: r.answer || '' }),
            el('div', { class: 'item-sub', text: (r.intent || 'no intent') + ' · ' + (r.propertyId || 'global') })
          ]));
        });
      }), 'Search failed');
  });

  // ---------------------------------------------------------------- boot

  function boot() {
    var now = new Date();
    $('#recon-month').value = now.getFullYear() + '-' + pad(now.getMonth() + 1);
    var start = new Date(now.getTime() + 3600000);
    $('#task-start').value = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(start.getDate()) +
      'T' + pad(start.getHours()) + ':' + pad(start.getMinutes());

    guard(loadProperties().then(function () {
      var initial = window.location.hash.slice(1);
      return setView(loaders[initial] ? initial : 'dashboard');
    }), 'Could not initialise');
  }

  boot();
})();
