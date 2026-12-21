(function () {
  'use strict';

  var SESSION_KEY = 'bs_session';
  var THEME_KEY = 'bs_theme';
  var GENDER_KEY = 'bs_gender';

  var socket = null;
  var sessionKey = '';
  var appState = 'idle';
  var roomId = null;
  var autoFind = false;
  var bannedUntil = 0;
  var banInterval = null;
  var toastTimer = null;
  var typingOn = false;
  var typingDebounce = null;
  var typingKeepAlive = null;
  var typingHideTimer = null;
  var threadMsgCount = 0;
  var nearBottom = true;
  var unreadCount = 0;
  var lastVVHeight = null;
  var lastWinHeight = null;
  var pc = null;
  var localStream = null;
  var remoteReady = false;
  var pendingCandidates = [];
  var voicePending = false;
  var inCall = false;
  var callSeconds = 0;
  var callInterval = null;
  var iceGraceTimer = null;
  var voiceWaitTimer = null;
  var lastWant = null;
  var pendingFind = null;
  var REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  var reactionCounts = {};
  var myEmoji = {};
  var openPickerMsgId = null;
  var replyTo = null;
  var replyDragPid = null;
  var swipeGuard = 0;
  var pendingDeliveries = {};
  var SENT_FALLBACK_MS = 3000;

  // == Helpers ==
  function byId() {
    for (var i = 0; i < arguments.length; i++) {
      var n = document.getElementById(arguments[i]);
      if (n) return n;
    }
    return null;
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  // == Session key ==
  function getSessionKey() {
    try {
      var saved = localStorage.getItem(SESSION_KEY);
      if (saved && /^[0-9a-f]{32}$/.test(saved)) return saved;
    } catch (e) {}
    var hex = '';
    var cryptoObj = window.crypto || window.msCrypto;
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      var bytes = new Uint8Array(16);
      cryptoObj.getRandomValues(bytes);
      for (var i = 0; i < bytes.length; i++) hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    } else {
      for (var j = 0; j < 32; j++) hex += Math.floor(Math.random() * 16).toString(16);
    }
    try { localStorage.setItem(SESSION_KEY, hex); } catch (e) {}
    return hex;
  }

  // == Toast ==
  function toast(msg) {
    var t = byId('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 3000);
  }

  // == State machine ==
  function showHide(node, on) {
    if (node) node.classList.toggle('visible', !!on);
  }

  var STATE_IDS = {
    idle: 'state-idle',
    searching: 'state-searching',
    paired: 'state-paired'
  };
  var stateHideTimers = {};
  var stateShowTimers = {};

  function stateNode(key) {
    return byId(STATE_IDS[key]);
  }

  function motionReduced() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }

  function setState(next) {
    appState = next;
    document.body.classList.toggle('chat-shell', next === 'paired');
    if (next === 'paired') window.scrollTo(0, 0);
    var reduced = motionReduced();
    var fading = false;
    for (var key in STATE_IDS) {
      if (key === next) continue;
      var node = stateNode(key);
      if (!node) continue;
      if (stateShowTimers[key]) { clearTimeout(stateShowTimers[key]); stateShowTimers[key] = null; }
      if (node.classList.contains('visible')) {
        fading = true;
        showHide(node, false);
        if (stateHideTimers[key]) clearTimeout(stateHideTimers[key]);
        if (reduced) {
          node.hidden = true;
          stateHideTimers[key] = null;
        } else {
          stateHideTimers[key] = setTimeout(function (n) {
            return function () { n.hidden = true; };
          }(node), 280);
        }
      } else if (stateHideTimers[key]) {
        fading = true;
      } else if (!node.hidden) {
        node.hidden = true;
      }
    }
    var target = stateNode(next);
    if (!target) return;
    if (stateShowTimers[next]) { clearTimeout(stateShowTimers[next]); stateShowTimers[next] = null; }
    var show = function () {
      if (stateHideTimers[next]) { clearTimeout(stateHideTimers[next]); stateHideTimers[next] = null; }
      stateShowTimers[next] = null;
      target.hidden = false;
      showHide(target, true);
    };
    if (reduced || !fading) {
      show();
    } else {
      stateShowTimers[next] = setTimeout(show, 300);
    }
  }

  // == Theme ==
  function initTheme() {
    var root = document.documentElement;
    var saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (e) {}
    var theme = saved === 'light' ? 'light' : 'dark';
    root.dataset.theme = theme;
    var btn = byId('themeToggle');
    if (!btn) btn = document.querySelector('.theme-toggle');
    if (btn) {
      btn.addEventListener('click', function () {
        var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
        root.dataset.theme = next;
        try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
      });
    }
  }

  // == Online count ==
  function onlineCountEl() {
    return byId('onlineCount');
  }

  function setOnline(n) {
    var text = String(Number(n) || 0);
    var c = onlineCountEl();
    if (c) c.textContent = text;
    var nodes = document.querySelectorAll('.js-online');
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = text;
  }

  function fetchOnline() {
    fetch('/api/online')
      .then(function (r) { return r.json(); })
      .then(function (d) { if (d) setOnline(d.online); })
      .catch(function () {});
  }

  // == Typing ==
  function typingStripEl() {
    var strip = byId('typingStrip');
    if (!strip) {
      var area = byId('chatArea');
      if (!area || !area.parentNode) return null;
      strip = document.createElement('div');
      strip.id = 'typingStrip';
      strip.className = 'typing-strip';
      var txt = document.createElement('span');
      txt.className = 'typing-text';
      txt.textContent = 'BeautifulSoul is typing\u2026';
      var dots = document.createElement('span');
      dots.className = 'typing-dots';
      for (var i = 0; i < 3; i++) dots.appendChild(document.createElement('span'));
      strip.appendChild(txt);
      strip.appendChild(dots);
      area.parentNode.insertBefore(strip, area.nextSibling);
    }
    return strip;
  }

  function showTyping(on) {
    var strip = typingStripEl();
    if (!strip) return;
    strip.classList.toggle('visible', !!on);
  }

  function resetTypingState() {
    if (typingDebounce) { clearTimeout(typingDebounce); typingDebounce = null; }
    if (typingKeepAlive) { clearInterval(typingKeepAlive); typingKeepAlive = null; }
    if (typingHideTimer) { clearTimeout(typingHideTimer); typingHideTimer = null; }
    typingOn = false;
    showTyping(false);
  }

  function stopTypingSend() {
    if (typingDebounce) { clearTimeout(typingDebounce); typingDebounce = null; }
    if (typingKeepAlive) { clearInterval(typingKeepAlive); typingKeepAlive = null; }
    if (typingOn) {
      typingOn = false;
      if (socket && roomId) socket.emit('typing', { roomId: roomId, on: false });
    }
  }

  function onInputTyping() {
    if (appState !== 'paired' || !roomId) return;
    if (!typingOn) {
      typingOn = true;
      if (socket) socket.emit('typing', { roomId: roomId, on: true });
      if (typingKeepAlive) clearInterval(typingKeepAlive);
      typingKeepAlive = setInterval(function () {
        if (typingOn && socket && roomId) socket.emit('typing', { roomId: roomId, on: true });
      }, 2000);
    }
    if (typingDebounce) clearTimeout(typingDebounce);
    typingDebounce = setTimeout(function () {
      typingDebounce = null;
      if (typingOn) {
        typingOn = false;
        if (typingKeepAlive) { clearInterval(typingKeepAlive); typingKeepAlive = null; }
        if (socket && roomId) socket.emit('typing', { roomId: roomId, on: false });
      }
    }, 1200);
  }

  // == Chat ==
  function clearChat() {
    var area = byId('chatArea');
    if (!area) return;
    closeReactionPicker();
    resetReplyTo();
    clearPendingDeliveries();
    var stale = area.querySelectorAll('.bubble, .reactions-row, .sys-msg');
    for (var i = 0; i < stale.length; i++) {
      if (stale[i].parentNode) stale[i].parentNode.removeChild(stale[i]);
    }
    reactionCounts = {};
    myEmoji = {};
    threadMsgCount = 0;
    resetInputHeight();
    var empty = byId('chatEmpty');
    if (empty) empty.hidden = false;
    nearBottom = true;
    resetUnread();
  }

  function appendSystemNotice(text, opts) {
    var area = byId('chatArea');
    if (!area) return;
    var empty = byId('chatEmpty');
    if (empty) empty.hidden = true;
    var row = document.createElement('div');
    var cls = 'sys-msg';
    if (opts && opts.danger) cls += ' danger';
    else if (opts && opts.warn) cls += ' warn';
    row.className = cls;
    row.textContent = text || 'BeautifulSoul left the chat';
    area.appendChild(row);
    if (nearBottom) scrollToChatBottom(true);
  }

  function enterPartnerLeftState() {
    var card = document.querySelector('.chat-card');
    if (card) card.classList.add('partner-left');
    var input = byId('msgInput');
    if (input) input.disabled = true;
    var send = byId('sendBtn');
    if (send) send.disabled = true;
    var voice = byId('voiceBtn');
    if (voice) voice.disabled = true;
  }

  function exitPartnerLeftState() {
    var card = document.querySelector('.chat-card');
    if (card) card.classList.remove('partner-left');
    var input = byId('msgInput');
    if (input) input.disabled = false;
    var send = byId('sendBtn');
    if (send) send.disabled = false;
    var voice = byId('voiceBtn');
    if (voice) voice.disabled = false;
  }

  var NEAR_BOTTOM_PX = 80;

  function pinChatBottom() {
    var area = byId('chatArea');
    if (!area) return;
    area.scrollTop = area.scrollHeight;
  }

  function chatNearBottom(area) {
    return area.scrollHeight - area.scrollTop - area.clientHeight <= NEAR_BOTTOM_PX;
  }

  function updateNearBottom() {
    var area = byId('chatArea');
    if (!area) return;
    var was = nearBottom;
    nearBottom = chatNearBottom(area);
    if (nearBottom && !was) resetUnread();
  }

  function setupScrollTracking() {
    var area = byId('chatArea');
    if (!area || typeof area.addEventListener !== 'function') return;
    area.addEventListener('scroll', updateNearBottom, { passive: true });
  }

  function scrollToChatBottom(smooth) {
    var area = byId('chatArea');
    if (!area) return;
    if (!smooth || motionReduced() || typeof area.scrollTo !== 'function') {
      pinChatBottom();
      return;
    }
    area.scrollTo({ top: area.scrollHeight, behavior: 'smooth' });
  }

  function showUnreadPill() {
    var pill = byId('newMessagesPill');
    if (!pill) return;
    var label = unreadCount > 1 ? 'New messages (' + unreadCount + ') \u2193' : 'New messages \u2193';
    pill.textContent = label;
    pill.classList.add('show');
  }

  function resetUnread() {
    unreadCount = 0;
    var pill = byId('newMessagesPill');
    if (pill) pill.classList.remove('show');
  }

  function setupViewportPin() {
    var vv = window.visualViewport;
    function onViewportResize(prev, height) {
      if (prev === null) return;
      if (Math.abs(height - prev) > 120 && nearBottom) pinChatBottom();
    }
    if (vv && typeof vv.addEventListener === 'function') {
      lastVVHeight = vv.height;
      vv.addEventListener('resize', function () {
        var prev = lastVVHeight;
        lastVVHeight = vv.height;
        onViewportResize(prev, lastVVHeight);
      });
    } else {
      lastWinHeight = window.innerHeight;
      window.addEventListener('resize', function () {
        var prev = lastWinHeight;
        lastWinHeight = window.innerHeight;
        onViewportResize(prev, lastWinHeight);
      });
    }
    var input = byId('msgInput');
    if (input) input.addEventListener('focus', function () {
      if (nearBottom) pinChatBottom();
    });
  }

  function newMsgId() {
    var hex = '';
    var cryptoObj = window.crypto || window.msCrypto;
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      var bytes = new Uint8Array(6);
      cryptoObj.getRandomValues(bytes);
      for (var i = 0; i < bytes.length; i++) hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    } else {
      for (var j = 0; j < 12; j++) hex += Math.floor(Math.random() * 16).toString(16);
    }
    return hex;
  }

  function findBubble(msgId) {
    var area = byId('chatArea');
    if (!area || typeof msgId !== 'string' || !msgId) return null;
    var bubbles = area.querySelectorAll('.bubble[data-msg-id]');
    for (var i = 0; i < bubbles.length; i++) {
      if (bubbles[i].dataset.msgId === msgId) return bubbles[i];
    }
    return null;
  }

  function markMsgDelivered(msgId) {
    if (pendingDeliveries[msgId]) {
      clearTimeout(pendingDeliveries[msgId]);
      delete pendingDeliveries[msgId];
    }
    var b = findBubble(msgId);
    if (!b || !b.classList.contains('mine')) return;
    b.classList.remove('pending');
    b.classList.add('delivered');
    var label = b._deliveryLabel;
    if (label) label.textContent = 'Sent';
  }

  function markMsgSeen(msgId) {
    markMsgDelivered(msgId);
    var b = findBubble(msgId);
    if (!b || !b.classList.contains('mine')) return;
    b.classList.add('seen');
    if (b._deliveryLabel) b._deliveryLabel.textContent = 'Seen';
  }

  function clearPendingDeliveries() {
    for (var k in pendingDeliveries) {
      if (pendingDeliveries[k]) clearTimeout(pendingDeliveries[k]);
      delete pendingDeliveries[k];
    }
    pendingDeliveries = {};
  }
  function closeReactionPicker() {
    openPickerMsgId = null;
    var area = byId('chatArea');
    if (!area) return;
    var pickers = area.querySelectorAll('.reaction-picker');
    for (var i = 0; i < pickers.length; i++) {
      if (pickers[i].parentNode) pickers[i].parentNode.removeChild(pickers[i]);
    }
  }

  function snippetOf(value, max, ellipsis) {
    var v = typeof value === 'string' ? value : '';
    if (v.length <= max) return v;
    return v.slice(0, max) + (ellipsis ? '\u2026' : '');
  }

  function resetReplyTo() {
    replyTo = null;
    var bar = byId('replyBar');
    if (bar) bar.hidden = true;
  }

  function openReply(id, text, mine) {
    if (appState !== 'paired' || !roomId) return;
    if (typeof id !== 'string' || !id) return;
    closeReactionPicker();
    replyTo = { id: id, text: typeof text === 'string' ? text : '', mine: !!mine };
    var bar = byId('replyBar');
    if (bar) {
      var authorEl = byId('replyAuthor');
      var snipEl = byId('replySnippet');
      if (authorEl) authorEl.textContent = 'Replying to ' + (mine ? 'You' : 'BeautifulSoul') + ': ';
      if (snipEl) snipEl.textContent = snippetOf(text, 80, true);
      bar.hidden = false;
    }
    var input = byId('msgInput');
    if (input) input.focus();
  }

  function openReplyForBubble(b) {
    if (!b) return;
    var id = b.getAttribute('data-msg-id');
    if (!id) return;
    var t = b.getAttribute('data-text');
    openReply(id, t === null ? b.textContent : t, b.classList.contains('mine'));
  }

  function jumpToOriginal(msgId) {
    if (typeof msgId !== 'string' || !msgId) return;
    var b = findBubble(msgId);
    if (!b) return;
    b.scrollIntoView({ block: 'center', behavior: motionReduced() ? 'auto' : 'smooth' });
    if (motionReduced()) return;
    b.classList.add('highlight');
    setTimeout(function () { b.classList.remove('highlight'); }, 1200);
  }

  function buildQuote(reply) {
    var q = document.createElement('button');
    q.type = 'button';
    q.className = 'bubble-quote';
    q.setAttribute('aria-label', 'Jump to original message');
    var orig = findBubble(reply.id);
    var author = document.createElement('span');
    author.className = 'quote-author';
    author.textContent = orig ? (orig.classList.contains('mine') ? 'You' : 'BeautifulSoul') : 'Message';
    var body = document.createElement('span');
    body.className = 'quote-text';
    body.textContent = snippetOf(reply.text, 200, false);
    q.appendChild(author);
    q.appendChild(body);
    q.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      jumpToOriginal(reply.id);
    });
    return q;
  }

  function sendReaction(msgId, emoji) {
    if (appState !== 'paired' || !roomId || !socket) return;
    if (typeof msgId !== 'string' || !msgId) return;
    if (emoji !== null && REACTION_EMOJIS.indexOf(emoji) === -1) return;
    socket.emit('react', { roomId: roomId, msgId: msgId, emoji: emoji });
  }

  function buildPickerRow(msgId) {
    var row = null;
    var tpl = byId('reactionPickerTpl');
    if (tpl && tpl.content && tpl.content.firstElementChild) {
      row = tpl.content.firstElementChild.cloneNode(true);
    }
    if (!row) {
      row = document.createElement('div');
      row.className = 'reaction-picker';
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', 'Pick a reaction');
      for (var i = 0; i < REACTION_EMOJIS.length; i++) {
        var opt = document.createElement('button');
        opt.type = 'button';
        opt.className = 'reaction-option';
        opt.setAttribute('data-emoji', REACTION_EMOJIS[i]);
        opt.textContent = REACTION_EMOJIS[i];
        opt.setAttribute('aria-label', 'React with ' + REACTION_EMOJIS[i]);
        row.appendChild(opt);
      }
    }
    var options = row.querySelectorAll('.reaction-option');
    for (var j = 0; j < options.length; j++) {
      (function (btn) {
        var emoji = btn.getAttribute('data-emoji');
        btn.addEventListener('click', function (e) {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          var mine = myEmoji[msgId] || null;
          closeReactionPicker();
          sendReaction(msgId, mine === emoji ? null : emoji);
        });
      })(options[j]);
    }
    return row;
  }

  function openReactionPicker(msgId, bubble) {
    closeReactionPicker();
    if (!msgId || !bubble || !bubble.parentNode) return;
    var row = buildPickerRow(msgId);
    if (!row) return;
    if (bubble.classList.contains('mine')) row.classList.add('under-mine');
    bubble.parentNode.insertBefore(row, bubble.nextSibling);
    openPickerMsgId = msgId;
  }

  function renderReactions(msgId) {
    var area = byId('chatArea');
    if (!area || typeof msgId !== 'string' || !msgId) return;
    var existing = null;
    var rows = area.querySelectorAll('.reactions-row');
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].dataset.msgId === msgId) {
        existing = rows[i];
        break;
      }
    }
    var bubble = findBubble(msgId);
    var counts = reactionCounts[msgId] || {};
    var any = false;
    for (var key in counts) {
      if (counts[key] > 0) {
        any = true;
        break;
      }
    }
    if (!bubble || !any) {
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      return;
    }
    var added = false;
    if (!existing) {
      existing = document.createElement('div');
      existing.className = 'reactions-row' + (bubble.classList.contains('mine') ? ' under-mine' : '');
      existing.dataset.msgId = msgId;
      bubble.parentNode.insertBefore(existing, bubble.nextSibling);
      added = true;
    }
    while (existing.firstChild) existing.removeChild(existing.firstChild);
    var mine = myEmoji[msgId] || null;
    for (var j = 0; j < REACTION_EMOJIS.length; j++) {
      var emoji = REACTION_EMOJIS[j];
      var n = counts[emoji] || 0;
      if (n < 1) continue;
      var chip = document.createElement('span');
      chip.className = 'reaction-chip' + (mine === emoji ? ' own' : '');
      chip.textContent = emoji + ' ' + n;
      existing.appendChild(chip);
    }
    if (added && nearBottom) pinChatBottom();
  }

  function appendBubble(text, mine, id, reply) {
    var area = byId('chatArea');
    if (!area) return;
    threadMsgCount += 1;
    var empty = byId('chatEmpty');
    if (empty) empty.hidden = true;
    var b = document.createElement('div');
    b.className = 'bubble ' + (mine ? 'mine' : 'theirs');
    b.textContent = text;
    if (reply && typeof reply === 'object' && typeof reply.id === 'string' && reply.id) {
      b.appendChild(buildQuote(reply));
    }
    if (id) {
      b.dataset.msgId = id;
      b.dataset.text = text;
      var reactBtn = document.createElement('button');
      reactBtn.type = 'button';
      reactBtn.className = 'bubble-react-btn';
      reactBtn.setAttribute('aria-label', 'Add reaction');
      reactBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M8 14s1.5 2 4 2 4-2 4-2"></path><line x1="9" y1="9" x2="9.01" y2="9"></line><line x1="15" y1="9" x2="15.01" y2="9"></line></svg>';
      reactBtn.addEventListener('click', function (e) {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        if (openPickerMsgId === id) {
          closeReactionPicker();
          return;
        }
        openReactionPicker(id, b);
      });
      b.appendChild(reactBtn);
      var replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.className = 'bubble-reply-btn';
      replyBtn.setAttribute('aria-label', 'Reply');
      replyBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 17 4 12 9 7"></polyline><path d="M20 18v-2a4 4 0 0 0-4-4H4"></path></svg>';
      replyBtn.addEventListener('click', function (e) {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        openReplyForBubble(b);
      });
      b.appendChild(replyBtn);
      b.addEventListener('click', function () {
        if (swipeGuard > 0) {
          swipeGuard -= 1;
          return;
        }
        if (openPickerMsgId === id) {
          closeReactionPicker();
          return;
        }
        openReactionPicker(id, b);
      });
      setupBubbleSwipe(b);
    }
    area.appendChild(b);
    if (mine) {
      resetUnread();
      scrollToChatBottom(true);
      return;
    }
    if (nearBottom) {
      scrollToChatBottom(true);
    } else {
      unreadCount += 1;
      showUnreadPill();
    }
  }

  function setupBubbleSwipe(b) {
    var startX = 0;
    var startY = 0;
    var dx = 0;
    var dy = 0;
    var pid = null;
    var armed = false;
    var dragging = false;

    function release() {
      armed = false;
      dragging = false;
      pid = null;
      replyDragPid = null;
      b.classList.remove('swiping');
      b.classList.remove('drag-left');
      b.classList.remove('drag-right');
    }

    function springBack() {
      b.classList.add('swipe-back');
      b.style.transform = '';
      setTimeout(function () { b.classList.remove('swipe-back'); }, 180);
    }

    b.addEventListener('pointerdown', function (e) {
      if (replyDragPid !== null) return;
      if (e.pointerType === 'mouse') return;
      if (typeof e.button === 'number' && e.button !== 0) return;
      replyDragPid = e.pointerId;
      pid = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      dx = 0;
      dy = 0;
      armed = true;
      dragging = false;
    });

    b.addEventListener('pointermove', function (e) {
      if (!armed || e.pointerId !== pid) return;
      dx = e.clientX - startX;
      dy = e.clientY - startY;
      if (!dragging) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
          dragging = true;
          b.classList.add('swiping');
          try { if (b.setPointerCapture) b.setPointerCapture(pid); } catch (err) { /* ignore */ }
        } else if (Math.abs(dy) > 14 && Math.abs(dy) >= Math.abs(dx)) {
          armed = false;
          pid = null;
          replyDragPid = null;
          return;
        }
      }
      if (dragging) {
        var shift = dx > 0 ? Math.min(dx, 24) : Math.max(dx, -24);
        b.style.transform = 'translateX(' + shift + 'px)';
        b.classList.toggle('drag-left', shift < 0);
        b.classList.toggle('drag-right', shift > 0);
      }
    });

    function finish(e) {
      if (!armed) return;
      if (e && typeof e.pointerId === 'number' && pid !== null && e.pointerId !== pid) return;
      var wasDragging = dragging;
      var trigger = dragging && Math.abs(dx) >= 56 && Math.abs(dx) > 1.5 * Math.abs(dy);
      release();
      b.style.transform = '';
      if (wasDragging) {
        springBack();
        swipeGuard = 2;
        setTimeout(function () { swipeGuard = 0; }, 400);
      }
      if (trigger) openReplyForBubble(b);
    }

    b.addEventListener('pointerup', finish);
    b.addEventListener('pointercancel', finish);
  }

  function isCoarsePointer() {
    return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  }

  var INPUT_MIN_H = 46;
  var INPUT_MAX_H = 120;

  function autoGrowInput() {
    var input = byId('msgInput');
    if (!input || input.tagName !== 'TEXTAREA') return;
    input.style.height = 'auto';
    var h = input.scrollHeight;
    if (h > 0) input.style.height = Math.min(Math.max(h + 2, INPUT_MIN_H), INPUT_MAX_H) + 'px';
  }

  function resetInputHeight() {
    var input = byId('msgInput');
    if (!input || input.tagName !== 'TEXTAREA') return;
    input.style.height = '';
  }

  function sendMessage() {
    if (appState !== 'paired' || !roomId) return;
    var input = byId('msgInput');
    if (!input) return;
    var text = (input.value || '').trim();
    if (!text) return;
    if (text.length > 1000) {
      toast('Message must be 1-1000 characters');
      return;
    }
    input.value = '';
    resetInputHeight();
    stopTypingSend();
    input.focus({ preventScroll: true });
    var msgId = newMsgId();
    var replyPayload = null;
    if (replyTo && typeof replyTo.id === 'string' && replyTo.id) {
      replyPayload = { id: replyTo.id, text: snippetOf(replyTo.text, 200, false) };
    }
    appendBubble(text, true, msgId, replyPayload);
    var outPayload = { roomId: roomId, text: text, id: msgId };
    if (replyPayload) outPayload.replyTo = replyPayload;
    if (socket) socket.emit('msg', outPayload);
    var bubbleSent = findBubble(msgId);
    if (bubbleSent && bubbleSent.classList.contains('mine')) {
      bubbleSent.classList.add('pending');
      var sendLabel = document.createElement('span');
      sendLabel.className = 'delivery-label';
      sendLabel.textContent = 'Sending';
      if (bubbleSent.parentNode) bubbleSent.parentNode.insertBefore(sendLabel, bubbleSent.nextSibling);
      bubbleSent._deliveryLabel = sendLabel;
      pendingDeliveries[msgId] = setTimeout(function () { markMsgDelivered(msgId); }, SENT_FALLBACK_MS);
    }
    resetReplyTo();
  }

  // == Report ==
  var REPORT_ACK_MS = 8000;
  var REPORT_DEFAULT_REASON = 'Abusive language';
  var REPORT_FAIL_MSG = 'Report could not be sent \u2014 please try again';
  var REPORT_OK_FALLBACK = 'Report submitted \u2014 saved for review';

  function closeReportPopover() {
    var reason = byId('reportReason');
    if (reason) reason.value = '';
    var modal = byId('reportModal');
    if (modal) modal.classList.remove('visible');
  }

  function openReportModal() {
    if (appState !== 'paired' || !roomId) return;
    closeRulesModal(false);
    var modal = byId('reportModal');
    if (!modal) return;
    modal.classList.add('visible');
    var reason = byId('reportReason');
    if (reason) reason.focus();
  }

  function emitReport(reason, onOk) {
    if (!socket) {
      toast(REPORT_FAIL_MSG);
      return;
    }
    var done = false;
    var failTimer = setTimeout(function () {
      if (done) return;
      done = true;
      toast(REPORT_FAIL_MSG);
    }, REPORT_ACK_MS);
    socket.emit('report', { roomId: roomId, reason: reason }, function (res) {
      if (done) return;
      done = true;
      clearTimeout(failTimer);
      if (!res || !res.ok) {
        toast(REPORT_FAIL_MSG);
        return;
      }
      toast(res.notice || REPORT_OK_FALLBACK);
      if (typeof onOk === 'function') onOk();
    });
  }

  function sendReportChoice(reason) {
    if (typeof reason !== 'string') return;
    reason = reason.trim();
    if (reason.length < 1 || reason.length > 300) return;
    emitReport(reason, closeReportPopover);
  }

  // == Ban ==
  function showBan(p) {
    var until = Number(p && p.until) || 0;
    if (!until || until <= Date.now()) return;
    bannedUntil = until;
    var notice = byId('banNotice');
    if (notice) notice.textContent = (p && p.notice) || 'You are temporarily blocked';
    var overlay = byId('banOverlay');
    if (overlay) overlay.classList.add('visible');
    setFindDisabled(true);
    if (banInterval) { clearInterval(banInterval); banInterval = null; }
    var tick = function () {
      var left = bannedUntil - Date.now();
      var timer = byId('banTimer');
      if (left <= 0) {
        if (banInterval) { clearInterval(banInterval); banInterval = null; }
        bannedUntil = 0;
        var ov = byId('banOverlay');
        if (ov) ov.classList.remove('visible');
        setFindDisabled(false);
        if (appState !== 'paired') setState('idle');
        return;
      }
      if (timer) timer.textContent = pad2(Math.floor(left / 60000)) + ':' + pad2(Math.floor((left % 60000) / 1000));
    };
    tick();
    banInterval = setInterval(tick, 1000);
  }

  // == Voice / WebRTC ==
  var VOICE_INSECURE_MSG = 'Voice calls need a secure (HTTPS) connection.';
  var VOICE_CALL_FAIL_MSG = 'Call connection failed \u2014 check your network and try again.';
  var VOICE_NO_REQUEST_MSG = 'Voice call request timed out \u2014 try again.';
  var VOICE_BTN_LABEL = 'Call BeautifulSoul';
  var VOICE_BTN_ACTIVE_LABEL = 'On call\u2026';

  function noMicApiError() {
    var err = new Error('no-mic-api');
    err.name = 'NotSupportedError';
    return err;
  }

  function micErrorToast(err) {
    var name = err && err.name;
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      toast('Microphone access was blocked. Allow the mic for this site in your browser settings, then try again.');
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      toast('No microphone was found on this device.');
    } else if (name === 'NotReadableError' || name === 'TrackStartError') {
      toast('Your microphone is being used by another app. Close it and try again.');
    } else if (name === 'SecurityError' || (window.isSecureContext === false && name === 'NotSupportedError')) {
      toast(VOICE_INSECURE_MSG);
    } else if (name === 'NotSupportedError') {
      toast('Voice calls are not supported in this browser');
    } else {
      toast('Microphone error \u2014 please try again.');
    }
  }

  function getMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(noMicApiError());
    }
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  }

  function stopStream(stream) {
    if (!stream) return;
    var tracks = stream.getTracks();
    for (var i = 0; i < tracks.length; i++) {
      try { tracks[i].stop(); } catch (e) {}
    }
  }

  function remoteAudioEl() {
    var a = byId('remoteAudio');
    if (a) return a;
    a = document.createElement('audio');
    a.id = 'remoteAudio';
    a.autoplay = true;
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    return a;
  }

  function clearIceGrace() {
    if (iceGraceTimer) { clearTimeout(iceGraceTimer); iceGraceTimer = null; }
  }

  function clearVoiceWait() {
    if (voiceWaitTimer) { clearTimeout(voiceWaitTimer); voiceWaitTimer = null; }
  }

  function startVoiceWait(ms, msg) {
    clearVoiceWait();
    voiceWaitTimer = setTimeout(function () {
      voiceWaitTimer = null;
      if (!inCall) {
        toast(msg);
        emitVoiceEnd();
        webrtcCleanup();
      }
    }, ms);
  }

  function emitVoiceEnd() {
    if (socket && roomId) socket.emit('voice-end', { roomId: roomId });
  }

  function renderVoiceBtnLabel() {
    var b = byId('voiceBtn');
    if (!b) return;
    var label = byId('voiceBtnLabel');
    var full = label ? label.querySelector('.call-label-full') : null;
    var short = label ? label.querySelector('.call-label-short') : null;
    var name;
    if (b.classList.contains('pending')) {
      if (full) full.textContent = 'Calling\u2026';
      if (short) short.textContent = 'Calling\u2026';
      name = 'Calling \u2014 waiting for acceptance';
    } else if (b.classList.contains('active')) {
      if (full) full.textContent = VOICE_BTN_ACTIVE_LABEL;
      if (short) short.textContent = VOICE_BTN_ACTIVE_LABEL;
      name = 'Voice call active';
    } else {
      if (full) full.textContent = VOICE_BTN_LABEL;
      if (short) short.textContent = 'Call';
      name = VOICE_BTN_LABEL;
    }
    b.setAttribute('aria-label', name);
    b.setAttribute('title', name);
  }

  function setVoiceBtnActive(on) {
    var b = byId('voiceBtn');
    if (!b) return;
    b.classList.remove('pending');
    b.classList.toggle('active', !!on);
    renderVoiceBtnLabel();
  }

  function setVoiceBtnPending() {
    var b = byId('voiceBtn');
    if (!b) return;
    b.classList.remove('active');
    b.classList.add('pending');
    renderVoiceBtnLabel();
  }

  function webrtcCleanup() {
    voicePending = false;
    inCall = false;
    clearIceGrace();
    clearVoiceWait();
    if (callInterval) { clearInterval(callInterval); callInterval = null; }
    callSeconds = 0;
    if (pc) {
      try { pc.close(); } catch (e) {}
      pc = null;
    }
    stopStream(localStream);
    localStream = null;
    remoteReady = false;
    pendingCandidates = [];
    var panel = byId('voicePanel');
    if (panel) panel.classList.remove('visible');
    var modal = byId('callModal');
    if (modal) modal.classList.remove('visible');
    var audio = byId('remoteAudio');
    if (audio) {
      try { audio.pause(); } catch (e) {}
      audio.srcObject = null;
    }
    var mute = byId('muteBtn');
    if (mute) mute.classList.remove('active');
    var timer = byId('callTimer');
    if (timer) timer.textContent = '00:00';
    setVoiceBtnActive(false);
    var voice = byId('voiceBtn');
    if (voice) voice.disabled = false;
  }

  function updateCallTimer() {
    var t = byId('callTimer');
    if (t) t.textContent = pad2(Math.floor(callSeconds / 60)) + ':' + pad2(callSeconds % 60);
  }

  function updateMuteUI() {
    var btn = byId('muteBtn');
    if (!btn) return;
    var muted = false;
    if (localStream) {
      var tracks = localStream.getAudioTracks();
      muted = tracks.length > 0 && !tracks[0].enabled;
    }
    btn.classList.toggle('active', muted);
  }

  function startCallUI() {
    var modal = byId('callModal');
    if (modal) modal.classList.remove('visible');
    var panel = byId('voicePanel');
    if (panel) panel.classList.add('visible');
    clearVoiceWait();
    setVoiceBtnActive(true);
    inCall = true;
    callSeconds = 0;
    updateCallTimer();
    if (callInterval) clearInterval(callInterval);
    callInterval = setInterval(function () {
      callSeconds += 1;
      updateCallTimer();
    }, 1000);
    var voice = byId('voiceBtn');
    if (voice) voice.disabled = false;
    updateMuteUI();
  }

  function onMute() {
    if (!localStream) return;
    var tracks = localStream.getAudioTracks();
    for (var i = 0; i < tracks.length; i++) tracks[i].enabled = !tracks[i].enabled;
    updateMuteUI();
  }

  function onEndCall() {
    emitVoiceEnd();
    webrtcCleanup();
  }

  function onVoiceBtn() {
    if (appState !== 'paired' || !roomId) return;
    if (voicePending || inCall || pc) return;
    if (threadMsgCount < 10) {
      toast("You can't call the BeautifulSoul untill 10 message");
      return;
    }
    if (typeof RTCPeerConnection === 'undefined') {
      toast('Voice calls are not supported in this browser');
      return;
    }
    if (window.isSecureContext === false) {
      toast(VOICE_INSECURE_MSG);
      return;
    }
    var btn = byId('voiceBtn');
    if (btn) btn.disabled = true;
    getMic()
      .then(function (stream) {
        if (appState !== 'paired' || !roomId) {
          stopStream(stream);
          return;
        }
        localStream = stream;
        voicePending = true;
        setVoiceBtnPending();
        if (socket) socket.emit('voice-request', { roomId: roomId });
        startVoiceWait(30000, VOICE_NO_REQUEST_MSG);
      })
      .catch(function (err) {
        micErrorToast(err);
        var b = byId('voiceBtn');
        if (b) b.disabled = false;
      });
  }

  function onAcceptCall() {
    var modal = byId('callModal');
    if (modal) modal.classList.remove('visible');
    if (appState !== 'paired' || !roomId) return;
    if (voicePending || inCall || pc) return;
    if (typeof RTCPeerConnection === 'undefined') {
      toast('Voice calls are not supported in this browser');
      if (socket && roomId) socket.emit('voice-decline', { roomId: roomId });
      return;
    }
    if (window.isSecureContext === false) {
      toast(VOICE_INSECURE_MSG);
      if (socket && roomId) socket.emit('voice-decline', { roomId: roomId });
      return;
    }
    voicePending = true;
    setVoiceBtnPending();
    getMic()
      .then(function (stream) {
        if (appState !== 'paired' || !roomId) {
          stopStream(stream);
          webrtcCleanup();
          return;
        }
        localStream = stream;
        if (socket) socket.emit('voice-accept', { roomId: roomId });
        startVoiceWait(15000, VOICE_CALL_FAIL_MSG);
      })
      .catch(function (err) {
        micErrorToast(err);
        webrtcCleanup();
        if (socket && roomId) socket.emit('voice-decline', { roomId: roomId });
      });
  }

  function onDeclineCall() {
    var modal = byId('callModal');
    if (modal) modal.classList.remove('visible');
    if (socket && roomId) socket.emit('voice-decline', { roomId: roomId });
  }

  function setupPC() {
    if (pc) return pc;
    if (typeof RTCPeerConnection === 'undefined') return null;
    pc = new RTCPeerConnection({
      iceServers: [
        { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun3.l.google.com:19302'] },
        {
          urls: [
            'turn:openrelay.metered.ca:80',
            'turn:openrelay.metered.ca:80?transport=tcp',
            'turn:openrelay.metered.ca:443',
            'turn:openrelay.metered.ca:443?transport=udp',
            'turn:openrelay.metered.ca:443?transport=tcp',
            'turns:openrelay.metered.ca:443?transport=tcp'
          ],
          username: 'openrelayproject',
          credential: 'openrelayproject'
        }
      ],
      iceCandidatePoolSize: 2
    });
    if (localStream) {
      var tracks = localStream.getAudioTracks();
      for (var i = 0; i < tracks.length; i++) pc.addTrack(tracks[i], localStream);
    }
    pc.onicecandidate = function (e) {
      if (e.candidate && socket && roomId) {
        socket.emit('rtc-signal', { roomId: roomId, data: { type: 'candidate', candidate: e.candidate } });
      }
    };
    pc.ontrack = function (e) {
      var stream = e.streams && e.streams[0] ? e.streams[0] : null;
      if (!stream) return;
      var audio = remoteAudioEl();
      if (audio) {
        audio.srcObject = stream;
        audio.volume = 1;
        var played = audio.play();
        if (played && typeof played.catch === 'function') {
          played.catch(function () {
            var retry = function () {
              document.removeEventListener('click', retry);
              document.removeEventListener('touchend', retry);
              if (inCall && audio.srcObject) {
                var p2 = audio.play();
                if (p2 && typeof p2.catch === 'function') p2.catch(function () {});
              }
            };
            document.addEventListener('click', retry);
            document.addEventListener('touchend', retry);
          });
        }
      }
    };
    pc.onconnectionstatechange = function () {
      if (!pc) return;
      var st = pc.connectionState;
      if (st === 'connected') {
        clearIceGrace();
        startCallUI();
      } else if (st === 'disconnected') {
        if (!iceGraceTimer) {
          iceGraceTimer = setTimeout(function () {
            iceGraceTimer = null;
            if (pc && pc.connectionState !== 'connected' && pc.connectionState !== 'closed') {
              toast('Call connection lost');
              emitVoiceEnd();
              webrtcCleanup();
            }
          }, 6000);
        }
      } else if (st === 'failed') {
        clearIceGrace();
        toast(VOICE_CALL_FAIL_MSG);
        emitVoiceEnd();
        webrtcCleanup();
      }
    };
    return pc;
  }

  function flushCandidates() {
    if (!pc || !remoteReady) return;
    while (pendingCandidates.length) {
      var c = pendingCandidates.shift();
      var p = pc.addIceCandidate(c);
      if (p && typeof p.catch === 'function') p.catch(function () {});
    }
  }

  function handleSignal(p) {
    if (!p || typeof p.roomId !== 'string' || p.roomId !== roomId || !p.data) return;
    var d = p.data;
    if (d.type === 'offer') {
      if (pc && (pc.signalingState !== 'stable' || remoteReady)) return;
      clearVoiceWait();
      if (!setupPC()) return;
      pc.setRemoteDescription(d)
        .then(function () {
          remoteReady = true;
          flushCandidates();
          return pc.createAnswer();
        })
        .then(function (answer) {
          return pc.setLocalDescription(answer).then(function () {
            if (socket && roomId) {
              socket.emit('rtc-signal', { roomId: roomId, data: { type: 'answer', sdp: answer.sdp } });
            }
          });
        })
        .catch(function () {
          if (!pc) return;
          toast(VOICE_CALL_FAIL_MSG);
          emitVoiceEnd();
          webrtcCleanup();
        });
    } else if (d.type === 'answer') {
      if (!pc || remoteReady || pc.signalingState !== 'have-local-offer') return;
      pc.setRemoteDescription(d)
        .then(function () {
          remoteReady = true;
          flushCandidates();
        })
        .catch(function () {
          if (!pc) return;
          toast(VOICE_CALL_FAIL_MSG);
          emitVoiceEnd();
          webrtcCleanup();
        });
    } else if (d.type === 'candidate' && d.candidate) {
      if (pc && remoteReady) {
        var added = pc.addIceCandidate(d.candidate);
        if (added && typeof added.catch === 'function') added.catch(function () {});
      } else {
        pendingCandidates.push(d.candidate);
      }
    }
  }

  // == Gender ==
  function getSelfGender() {
    try {
      var g = localStorage.getItem(GENDER_KEY);
      if (g === 'male' || g === 'female') return g;
    } catch (e) {}
    return null;
  }

  function setSelfGender(g) {
    if (g !== 'male' && g !== 'female') return;
    try { localStorage.setItem(GENDER_KEY, g); } catch (e) {}
    updateSelfGenderUI();
  }

  function updateSelfGenderUI() {
    var row = byId('selfGenderRow');
    var label = byId('selfGenderLabel');
    var g = getSelfGender();
    if (label) label.textContent = g === 'male' ? 'Male' : (g === 'female' ? 'Female' : '\u2014');
    if (row) row.hidden = !g;
  }

  // == Find / match ==
  function setSearchLabel(want) {
    var label = byId('searchLabel');
    if (!label) {
      var section = byId('state-searching');
      if (section) label = section.querySelector('.search-label');
    }
    if (!label) return;
    label.textContent = want === 'male' ? 'Looking for a Male Soul\u2026' : 'Looking for a Female Soul\u2026';
  }

  function setFindDisabled(disabled) {
    var ids = ['findMaleBtn', 'findFemaleBtn'];
    for (var i = 0; i < ids.length; i++) {
      var b = byId(ids[i]);
      if (b) b.disabled = !!disabled;
    }
  }

  function openGenderModal() {
    closeRulesModal(false);
    var modal = byId('genderModal');
    if (modal) modal.classList.add('visible');
  }

  function closeGenderModal() {
    var modal = byId('genderModal');
    if (modal) modal.classList.remove('visible');
  }

  // == Landing: rules modal ==
  function openRulesModal() {
    closeGenderModal();
    var modal = byId('readRulesModal');
    if (!modal) return;
    modal.classList.add('visible');
    var close = byId('readRulesClose');
    if (close) close.focus();
  }

  function closeRulesModal(restoreFocus) {
    var modal = byId('readRulesModal');
    if (!modal || !modal.classList.contains('visible')) return;
    modal.classList.remove('visible');
    if (restoreFocus) {
      var btn = byId('readRulesBtn');
      if (btn) btn.focus();
    }
  }

  function chooseGender(g) {
    if (g !== 'male' && g !== 'female') return;
    setSelfGender(g);
    closeGenderModal();
    var want = pendingFind;
    pendingFind = null;
    if (want === 'male' || want === 'female') onFind(want);
  }

  function startFind(want) {
    autoFind = false;
    lastWant = want;
    var self = getSelfGender();
    if (self !== 'male' && self !== 'female') return;
    if (!ensureSocket() || !socket) return;
    setSearchLabel(want);
    setState('searching');
    socket.emit('find', { want: want, self: self });
  }

  function emitFind() {
    if (!socket) return;
    var self = getSelfGender();
    if (self !== 'male' && self !== 'female') return;
    var want = (lastWant === 'male' || lastWant === 'female') ? lastWant : (Math.random() < 0.5 ? 'male' : 'female');
    lastWant = want;
    setSearchLabel(want);
    socket.emit('find', { want: want, self: self });
  }

  function onFind(want) {
    if (bannedUntil > Date.now()) {
      toast('You are blocked \u2014 try again when the time is up');
      return;
    }
    if (appState === 'paired' || appState === 'searching') return;
    if (want !== 'male' && want !== 'female') return;
    if (!getSelfGender()) {
      pendingFind = want;
      openGenderModal();
      return;
    }
    startFind(want);
  }

  function onCancel(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (appState !== 'searching') return;
    autoFind = false;
    if (socket) socket.emit('cancel-find');
    setState('idle');
  }

  function onNext() {
    var rid = roomId;
    if (rid && (inCall || voicePending || pc)) {
      emitVoiceEnd();
      webrtcCleanup();
    }
    roomId = null;
    exitPartnerLeftState();
    closeReactionPicker();
    resetReplyTo();
    autoFind = true;
    resetTypingState();
    setState('searching');
    if (!socket) return;
    if (rid) socket.emit('skip', { roomId: rid });
    emitFind();
  }

  function onGoHome() {
    if (appState !== 'paired') return;
    var rid = roomId;
    if (rid && (inCall || voicePending || pc)) {
      emitVoiceEnd();
      webrtcCleanup();
    }
    if (rid && socket) socket.emit('skip', { roomId: rid });
    webrtcCleanup();
    roomId = null;
    autoFind = false;
    resetTypingState();
    closeReactionPicker();
    resetReplyTo();
    exitPartnerLeftState();
    setState('idle');
    window.scrollTo(0, 0);
  }

  // == Socket lifecycle ==
  function ensureSocket() {
    if (socket) return true;
    if (typeof io !== 'function') {
      toast('Socket not loaded \u2014 reload the page');
      return false;
    }
    socket = io({ auth: { sessionKey: sessionKey } });
    socket.on('connect', function () {
      var banner = byId('connBanner');
      if (banner) banner.hidden = true;
    });
    socket.on('disconnect', function () {
      webrtcCleanup();
      roomId = null;
      autoFind = false;
      resetTypingState();
      setState('idle');
      var banner = byId('connBanner');
      if (banner) banner.hidden = false;
    });
    socket.on('online', function (p) {
      if (p) setOnline(p.count);
    });
    socket.on('searching', function () {
      if (appState === 'paired' && roomId) return;
      if (lastWant) setSearchLabel(lastWant);
      setState('searching');
    });
    socket.on('paired', function (p) {
      if (!p || typeof p.roomId !== 'string') return;
      webrtcCleanup();
      roomId = p.roomId;
      autoFind = false;
      clearChat();
      pinChatBottom();
      resetTypingState();
      var label = byId('partnerLabel');
      if (!label) label = document.querySelector('.partner-label');
      if (label) label.textContent = 'Connected with a BeautifulSoul';
      var input = byId('msgInput');
      if (input) input.value = '';
      resetInputHeight();
      setState('paired');
    });
    socket.on('msg', function (p) {
      if (!p || typeof p.text !== 'string') return;
      if (p.roomId && roomId && p.roomId !== roomId) return;
      if (appState !== 'paired' || !roomId) return;
      var msgId = typeof p.id === 'string' && p.id ? p.id : null;
      if (msgId && findBubble(msgId)) return;
      var reply = null;
      if (p.replyTo && typeof p.replyTo === 'object' && typeof p.replyTo.id === 'string' && p.replyTo.id) {
        reply = { id: p.replyTo.id, text: typeof p.replyTo.text === 'string' ? p.replyTo.text : '' };
      }
      appendBubble(String(p.text), false, msgId, reply);
      if (msgId && socket) socket.emit('msg-seen', { roomId: roomId, id: msgId });
    });
    socket.on('msg-sent', function (p) {
      if (!p || typeof p.id !== 'string' || !p.id) return;
      markMsgDelivered(p.id);
    });
    socket.on('msg-seen', function (p) {
      if (!p || typeof p.id !== 'string' || !p.id) return;
      if (appState !== 'paired' || !roomId) return;
      if (p.roomId && roomId && p.roomId !== roomId) return;
      markMsgSeen(p.id);
    });
    socket.on('reaction', function (p) {
      if (!p || typeof p.msgId !== 'string' || !p.msgId) return;
      if (!p.reactions || typeof p.reactions !== 'object') return;
      if (p.roomId && roomId && p.roomId !== roomId) return;
      if (appState !== 'paired' || !roomId) return;
      reactionCounts[p.msgId] = p.reactions;
      myEmoji[p.msgId] = typeof p.mine === 'string' ? p.mine : null;
      renderReactions(p.msgId);
    });
    socket.on('typing', function (p) {
      if (!p || (p.roomId && roomId && p.roomId !== roomId)) return;
      if (typingHideTimer) { clearTimeout(typingHideTimer); typingHideTimer = null; }
      if (p.on) {
        showTyping(true);
        typingHideTimer = setTimeout(function () {
          typingHideTimer = null;
          showTyping(false);
        }, 4000);
      } else {
        showTyping(false);
      }
    });
    socket.on('partner-left', function (p) {
      if (p && p.roomId && roomId && p.roomId !== roomId) return;
      webrtcCleanup();
      roomId = null;
      closeReactionPicker();
      resetReplyTo();
      resetTypingState();
      var wasAuto = autoFind;
      autoFind = false;
      if (wasAuto && socket) {
        setState('searching');
        emitFind();
      } else {
        var leftReason = p && typeof p.reason === 'string' ? p.reason : 'left';
        enterPartnerLeftState();
        if (leftReason === 'connection') {
          appendSystemNotice('BeautifulSoul seems to have a connection issue...', { warn: true });
        } else {
          appendSystemNotice('BeautifulSoul left the chat', { danger: true });
        }
      }
    });
    socket.on('banned', function (p) {
      webrtcCleanup();
      roomId = null;
      autoFind = false;
      resetTypingState();
      setState('idle');
      showBan(p);
    });
    socket.on('msg-blocked', function (p) {
      var notice = p && typeof p.notice === 'string' ? p.notice : '';
      if (!notice) return;
      appendSystemNotice(notice, { danger: true });
    });
    socket.on('voice-request', function (p) {
      if (!p || (p.roomId && roomId && p.roomId !== roomId)) return;
      if (appState !== 'paired' || !roomId) return;
      if (voicePending || inCall || pc) {
        if (socket && roomId) socket.emit('voice-decline', { roomId: roomId });
        return;
      }
      if (typeof RTCPeerConnection === 'undefined' || window.isSecureContext === false) {
        if (socket && roomId) socket.emit('voice-decline', { roomId: roomId });
        toast(typeof RTCPeerConnection === 'undefined' ? 'Voice calls are not supported in this browser' : VOICE_INSECURE_MSG);
        return;
      }
      var modal = byId('callModal');
      if (modal) modal.classList.add('visible');
    });
    socket.on('voice-accepted', function (p) {
      if (!p || (p.roomId && roomId && p.roomId !== roomId)) return;
      if (!localStream || !voicePending) return;
      voicePending = false;
      clearVoiceWait();
      if (!setupPC()) {
        toast(VOICE_CALL_FAIL_MSG);
        emitVoiceEnd();
        webrtcCleanup();
        return;
      }
      pc.createOffer()
        .then(function (offer) {
          return pc.setLocalDescription(offer).then(function () {
            if (socket && roomId) {
              socket.emit('rtc-signal', { roomId: roomId, data: { type: 'offer', sdp: offer.sdp } });
            }
            startVoiceWait(25000, VOICE_CALL_FAIL_MSG);
          });
        })
        .catch(function () {
          if (!pc) return;
          toast(VOICE_CALL_FAIL_MSG);
          emitVoiceEnd();
          webrtcCleanup();
        });
    });
    socket.on('voice-declined', function (p) {
      if (!p || (p.roomId && roomId && p.roomId !== roomId)) return;
      webrtcCleanup();
      toast('Voice call was declined');
    });
    socket.on('voice-ended', function (p) {
      if (!p || (p.roomId && roomId && p.roomId !== roomId)) return;
      webrtcCleanup();
      toast('Voice call ended');
    });
    socket.on('voice-restricted', function (p) {
      if (p && p.message) toast(p.message);
    });
    socket.on('rtc-signal', handleSignal);
    return true;
  }

  // == UI bindings ==
  function bindUI() {
    var findMale = byId('findMaleBtn');
    if (findMale) findMale.addEventListener('click', function () { onFind('male'); });
    var findFemale = byId('findFemaleBtn');
    if (findFemale) findFemale.addEventListener('click', function () { onFind('female'); });
    var genderMaleBtn = byId('genderMale');
    if (genderMaleBtn) genderMaleBtn.addEventListener('click', function () { chooseGender('male'); });
    var genderFemaleBtn = byId('genderFemale');
    if (genderFemaleBtn) genderFemaleBtn.addEventListener('click', function () { chooseGender('female'); });
    var genderModal = byId('genderModal');
    if (genderModal) {
      genderModal.addEventListener('click', function (e) {
        if (e.target === genderModal) {
          pendingFind = null;
          closeGenderModal();
        }
      });
    }
    var changeGender = byId('changeGenderLink');
    if (changeGender) {
      changeGender.addEventListener('click', function (e) {
        e.preventDefault();
        pendingFind = null;
        openGenderModal();
      });
    }
    var readRulesBtn = byId('readRulesBtn');
    if (readRulesBtn) readRulesBtn.addEventListener('click', openRulesModal);
    var readRulesClose = byId('readRulesClose');
    if (readRulesClose) readRulesClose.addEventListener('click', function () { closeRulesModal(true); });
    var readRulesModal = byId('readRulesModal');
    if (readRulesModal) {
      readRulesModal.addEventListener('click', function (e) {
        if (e.target === readRulesModal) closeRulesModal(true);
      });
    }
    var cancel = byId('cancelBtn');
    if (cancel) cancel.addEventListener('click', onCancel);
    var next = byId('nextBtn');
    if (next) next.addEventListener('click', onNext);
    var goHome = byId('goHomeBtn');
    if (goHome) goHome.addEventListener('click', onGoHome);
    var voice = byId('voiceBtn');
    if (voice) voice.addEventListener('click', onVoiceBtn);
    var accept = byId('acceptBtn');
    if (accept) accept.addEventListener('click', onAcceptCall);
    var decline = byId('declineBtn');
    if (decline) decline.addEventListener('click', onDeclineCall);
    var mute = byId('muteBtn');
    if (mute) mute.addEventListener('click', onMute);
    var end = byId('endBtn');
    if (end) end.addEventListener('click', onEndCall);
    var send = byId('sendBtn');
    if (send) {
      send.addEventListener('mousedown', function (e) { e.preventDefault(); });
      send.addEventListener('click', sendMessage);
    }
    var pill = byId('newMessagesPill');
    if (pill) pill.addEventListener('click', function () {
      resetUnread();
      scrollToChatBottom(true);
    });
    var input = byId('msgInput');
    if (input) {
      input.maxLength = 1000;
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.keyCode === 13) {
          if (e.shiftKey) return;
          if (isCoarsePointer()) return;
          e.preventDefault();
          sendMessage();
        }
      });
      input.addEventListener('input', onInputTyping);
      input.addEventListener('input', autoGrowInput);
    }
    var chips = document.querySelectorAll('.chat-chip');
    for (var i = 0; i < chips.length; i++) {
      (function (chip) {
        chip.addEventListener('click', function () {
          if (appState !== 'paired' || !roomId) return;
          var chipInput = byId('msgInput');
          if (!chipInput) return;
          chipInput.value = chip.getAttribute('data-starter') || chip.textContent;
          sendMessage();
        });
      })(chips[i]);
    }
    var replyCancel = byId('replyCancelBtn');
    if (replyCancel) {
      replyCancel.addEventListener('click', function (e) {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        closeReactionPicker();
        resetReplyTo();
        var inp = byId('msgInput');
        if (inp) inp.focus();
      });
    }
    var reportHeaderBtn = byId('reportHeaderBtn');
    if (reportHeaderBtn) reportHeaderBtn.addEventListener('click', openReportModal);
    var reportClose = byId('reportClose');
    if (reportClose) reportClose.addEventListener('click', closeReportPopover);
    var reportCancel = byId('reportCancel');
    if (reportCancel) reportCancel.addEventListener('click', closeReportPopover);
    var reportModal = byId('reportModal');
    if (reportModal) {
      reportModal.addEventListener('click', function (e) {
        if (e.target === reportModal) closeReportPopover();
      });
    }
    var reportSubmit = byId('reportSubmit');
    if (reportSubmit) {
      reportSubmit.addEventListener('click', function () {
        var reason = byId('reportReason');
        var v = reason ? reason.value : '';
        sendReportChoice(v || REPORT_DEFAULT_REASON);
      });
    }
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' || e.keyCode === 27) {
        pendingFind = null;
        closeGenderModal();
        closeRulesModal(true);
        closeReportPopover();
        closeReactionPicker();
      }
    });
    document.addEventListener('click', function (e) {
      if (swipeGuard > 0) {
        swipeGuard -= 1;
        return;
      }
      var t = e.target;
      var insideBubbleOrPicker = t && typeof t.closest === 'function' && (t.closest('.reaction-picker') || t.closest('.bubble'));
      if (openPickerMsgId && !insideBubbleOrPicker) closeReactionPicker();
      var inComposer = t && typeof t.closest === 'function' && (t.closest('#replyBar') || t.closest('.chat-input'));
      if (replyTo && !inComposer) resetReplyTo();
    });
    typingStripEl();
    remoteAudioEl();
  }

  // == Init ==
  function initReactionEmojis() {
    var tpl = byId('reactionPickerTpl');
    if (!tpl || !tpl.content) return;
    var opts = tpl.content.querySelectorAll('.reaction-option');
    var list = [];
    for (var i = 0; i < opts.length; i++) {
      var em = opts[i].getAttribute('data-emoji');
      if (em && list.indexOf(em) === -1) list.push(em);
    }
    if (list.length) REACTION_EMOJIS = list;
  }

  function init() {
    sessionKey = getSessionKey();
    initTheme();
    initReactionEmojis();
    bindUI();
    updateSelfGenderUI();
    setupScrollTracking();
    setupViewportPin();
    ensureSocket();
    fetchOnline();
    setInterval(fetchOnline, 15000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
