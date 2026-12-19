(function () {
  'use strict';

  var KEY_STORE = 'bs_admin_key';
  var REFRESH_MS = 5000;
  var timer = null;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function el(id) {
    return document.getElementById(id);
  }

  function getKey() {
    try { return localStorage.getItem(KEY_STORE) || ''; } catch (e) { return ''; }
  }

  function setKey(value) {
    try {
      if (value) localStorage.setItem(KEY_STORE, value);
      else localStorage.removeItem(KEY_STORE);
    } catch (e) {}
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function fmtTime(ts) {
    var n = Number(ts);
    if (!n) return '-';
    var d = new Date(n);
    if (isNaN(d.getTime())) return '-';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function fmtWhen(ts) {
    var n = Number(ts);
    if (!n) return '-';
    var d = new Date(n);
    if (isNaN(d.getTime())) return '-';
    var diff = Date.now() - n;
    if (diff >= 0 && diff < 86400000) {
      var s = Math.floor(diff / 1000);
      if (s < 60) return 'just now';
      var m = Math.floor(s / 60);
      if (m < 60) return m + ' min ago';
      var h = Math.floor(m / 60);
      return h + ' h ago';
    }
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear() +
      ', ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fmtRemaining(untilTs) {
    var ms = Number(untilTs) - Date.now();
    if (!(ms > 0)) return 'expired';
    var s = Math.ceil(ms / 1000);
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    var rs = s % 60;
    if (m < 60) return m + 'm ' + rs + 's';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h ' + (m % 60) + 'm';
    var days = Math.floor(h / 24);
    return days + 'd ' + (h % 24) + 'h';
  }

  function fmtMinutes(seconds) {
    var n = Number(seconds) || 0;
    return (n / 60).toFixed(1);
  }

  function fmtVoice(seconds) {
    var n = Number(seconds) || 0;
    if (n >= 3600) {
      var h = Math.floor(n / 3600);
      var m = Math.round((n % 3600) / 60);
      if (m === 60) { h += 1; m = 0; }
      return h + ' h ' + m + ' m';
    }
    return (n / 60).toFixed(1) + ' min';
  }

  function num(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }

  function setText(id, value) {
    var node = el(id);
    if (node) node.textContent = String(value);
  }

  function clearBody(tbody) {
    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
  }

  function addRow(tbody, cols) {
    var tr = document.createElement('tr');
    for (var i = 0; i < cols.length; i++) {
      var td = document.createElement('td');
      var c = cols[i];
      if (c && typeof c === 'object') {
        td.textContent = String(c.text);
        if (c.mono) td.className = 'mono';
        else if (c.wrap) td.className = 'wrap';
      } else {
        td.textContent = String(c);
      }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }

  function addEmpty(tbody, span, label) {
    var tr = document.createElement('tr');
    var td = document.createElement('td');
    td.colSpan = span;
    td.className = 'empty';
    td.textContent = label;
    tr.appendChild(td);
    tbody.appendChild(tr);
  }

  function render(data) {
    var stats = data.stats || {};
    setText('onlineCount', num(data.online));
    setText('statOnline', num(data.online));
    setText('statPairs', num(data.activePairs));
    setText('statSessions', num(stats.total_sessions));
    setText('statTotalPairs', num(stats.total_pairs));
    setText('statMessages', num(stats.total_messages));
    setText('statCalls', num(stats.total_calls));
    setText('statVoiceMinutes', fmtMinutes(stats.total_voice_seconds));
    setText('statReports', num(stats.total_reports));
    setText('statBans', num(data.activeBans));
    setText('statFeedback', data.feedbackCount != null ? num(data.feedbackCount) : (data.feedback || []).length);

    var reports = data.reports || [];
    var rBody = el('reportsBody');
    clearBody(rBody);
    if (!reports.length) {
      addEmpty(rBody, 3, 'No data yet');
    } else {
      for (var i = 0; i < reports.length; i++) {
        addRow(rBody, [reports[i].id, { text: reports[i].reason, wrap: true }, fmtWhen(reports[i].created_at)]);
      }
    }

    var feedback = data.feedback || [];
    var fBody = el('feedbackBody');
    clearBody(fBody);
    if (!feedback.length) {
      addEmpty(fBody, 4, 'No feedback yet');
    } else {
      for (var fi = 0; fi < feedback.length; fi++) {
        addRow(fBody, [
          feedback[fi].name || '-',
          { text: feedback[fi].email || '-', mono: true },
          { text: feedback[fi].message, wrap: true },
          fmtWhen(feedback[fi].created_at)
        ]);
      }
    }

    var bans = data.bans || [];
    var bBody = el('bansBody');
    clearBody(bBody);
    if (!bans.length) {
      addEmpty(bBody, 4, 'No data yet');
    } else {
      for (var j = 0; j < bans.length; j++) {
        addRow(bBody, [
          { text: bans[j].key, mono: true },
          fmtRemaining(bans[j].until),
          num(bans[j].count),
          fmtTime(bans[j].until)
        ]);
      }
    }

    var sessions = data.sessions || [];
    var sBody = el('sessionsBody');
    clearBody(sBody);
    if (!sessions.length) {
      addEmpty(sBody, 4, 'No data yet');
    } else {
      for (var k = 0; k < sessions.length; k++) {
        addRow(sBody, [
          { text: sessions[k].session_key, mono: true },
          num(sessions[k].msg_count),
          fmtVoice(sessions[k].call_seconds),
          fmtWhen(sessions[k].last_seen)
        ]);
      }
    }
  }

  function showError(message) {
    var node = el('gateError');
    if (!node) return;
    node.textContent = message;
    node.hidden = false;
  }

  function hideError() {
    var node = el('gateError');
    if (node) node.hidden = true;
  }

  function stopAuto() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function startAuto() {
    stopAuto();
    timer = setInterval(function () {
      refresh().catch(function () {});
    }, REFRESH_MS);
  }

  function fetchStats() {
    return fetch('/api/admin/stats', { headers: { 'x-admin-key': getKey() } }).then(function (res) {
      if (res.status === 503) {
        var err = new Error('ADMIN_KEY is not configured. Set it in Render \u2192 Environment.');
        err.status = 503;
        throw err;
      }
      if (res.status === 403) {
        var err2 = new Error('Wrong key \u2014 try again');
        err2.status = 403;
        throw err2;
      }
      if (!res.ok) throw new Error('Request failed (' + res.status + ')');
      return res.json();
    });
  }

  function refresh() {
    return fetchStats().then(
      function (data) {
        el('gate').hidden = true;
        el('dash').hidden = false;
        hideError();
        render(data);
        setText('updatedAt', 'Updated ' + fmtTime(Date.now()) + ' \u00b7 auto-refreshes every 5s');
      },
      function (err) {
        stopAuto();
        el('dash').hidden = true;
        el('gate').hidden = false;
        showError(err && err.message ? err.message : 'Something went wrong.');
        if (err && err.status === 403) setKey('');
        throw err;
      }
    );
  }

  function setUnlockLoading(loading) {
    var btn = el('unlockBtn');
    if (!btn) return;
    if (loading) {
      btn.disabled = true;
      btn.dataset.label = btn.textContent;
      btn.textContent = 'Unlocking\u2026';
    } else {
      btn.disabled = false;
      if (btn.dataset.label) btn.textContent = btn.dataset.label;
    }
  }

  el('gateForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var input = el('keyInput');
    var value = (input.value || '').replace(/^\s+|\s+$/g, '');
    if (!value) {
      showError('Enter the admin key first.');
      return;
    }
    setKey(value);
    hideError();
    setUnlockLoading(true);
    refresh().then(function () {
      setUnlockLoading(false);
      input.value = '';
      startAuto();
    }).catch(function () {
      setUnlockLoading(false);
    });
  });

  var refreshBtn = el('refreshBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', function () {
      refresh().catch(function () {});
    });
  }

  if (getKey()) {
    refresh().then(function () { startAuto(); }).catch(function () {});
  }
})();