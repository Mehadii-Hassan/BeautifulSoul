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
  var pc = null;
  var localStream = null;
  var remoteReady = false;
  var pendingCandidates = [];
  var voicePending = false;
  var inCall = false;
  var callSeconds = 0;
  var callInterval = null;
  var iceGraceTimer = null;
  var lastWant = null;
  var pendingFind = null;

  function el(id) {
    return document.getElementById(id);
  }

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

  function toast(msg) {
    var t = byId('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 3000);
  }

  function showHide(node, on) {
    if (node) node.classList.toggle('visible', !!on);
  }

  var STATE_IDS = {
    idle: ['stateIdle', 'state-idle'],
    searching: ['stateSearching', 'state-searching'],
    paired: ['statePaired', 'state-paired']
  };
  var stateHideTimers = {};
  var stateShowTimers = {};

  function stateNode(key) {
    return byId(STATE_IDS[key][0], STATE_IDS[key][1]);
  }

  function motionReduced() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }

  function setState(next) {
    appState = next;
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
    var reveal = function () {
      if (stateHideTimers[next]) { clearTimeout(stateHideTimers[next]); stateHideTimers[next] = null; }
      stateShowTimers[next] = null;
      target.hidden = false;
      showHide(target, true);
    };
    if (reduced || !fading) {
      reveal();
    } else {
      stateShowTimers[next] = setTimeout(reveal, 300);
    }
  }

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

  function onlineCountEl() {
    var c = document.querySelector('.online-count');
    if (c) return c;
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

  function typingStripEl() {
    var strip = byId('typingStrip');
    if (!strip) {
      var area = byId('chatArea');
      if (!area || !area.parentNode) return null;
      strip = document.createElement('div');
      strip.id = 'typingStrip';
      strip.className = 'typing-strip';
      strip.hidden = true;
      var txt = document.createElement('span');
      txt.className = 'typing-text';
      txt.textContent = 'Beautiful Soul is typing';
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
    if (on) {
      strip.hidden = false;
      strip.classList.add('visible');
    } else {
      strip.hidden = true;
      strip.classList.remove('visible');
    }
  }

  function resetTypingState() {
    if (typingDebounce) { clearTimeout(typingDebounce); typingDebounce = null; }
    if (typingKeepAlive) { clearInterval(typingKeepAlive); typingKeepAlive = null; }
    if (typingHideTimer) { clearTimeout(typingHideTimer); typingHideTimer = null; }
    typingOn = false;
    showTyping(false);
  }

  function clearChat() {
    var area = byId('chatArea');
    if (!area) return;
    var bubbles = area.querySelectorAll('.bubble');
    for (var i = 0; i < bubbles.length; i++) {
      if (bubbles[i].parentNode) bubbles[i].parentNode.removeChild(bubbles[i]);
    }
  }

  function pinChatBottom() {
    var area = byId('chatArea');
    if (!area) return;
    area.scrollTop = area.scrollHeight;
  }

  function setupViewportPin() {
    var vv = window.visualViewport;
    if (vv && typeof vv.addEventListener === 'function') {
      vv.addEventListener('resize', pinChatBottom);
      vv.addEventListener('scroll', pinChatBottom);
    } else {
      window.addEventListener('resize', pinChatBottom);
    }
    var input = byId('msgInput');
    if (input) input.addEventListener('focus', pinChatBottom);
  }

  function appendBubble(text, mine) {
    var area = byId('chatArea');
    if (!area) return;
    var b = document.createElement('div');
    b.className = 'bubble ' + (mine ? 'mine' : 'theirs');
    b.textContent = text;
    area.appendChild(b);
    pinChatBottom();
  }

  function stopTypingSend() {
    if (typingDebounce) { clearTimeout(typingDebounce); typingDebounce = null; }
    if (typingKeepAlive) { clearInterval(typingKeepAlive); typingKeepAlive = null; }
    if (typingOn) {
      typingOn = false;
      if (socket && roomId) socket.emit('typing', { roomId: roomId, on: false });
    }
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
    stopTypingSend();
    appendBubble(text, true);
    if (socket) socket.emit('msg', { roomId: roomId, text: text });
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

  var REPORT_ACK_MS = 8000;
  var REPORT_FAIL_MSG = 'Report could not be sent \u2014 please try again';
  var REPORT_OK_FALLBACK = 'Report submitted \u2014 saved for review';

  function closeReportPopover() {
    var reason = byId('reportReason');
    if (reason) {
      reason.value = '';
      reason.hidden = true;
    }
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

  function sendReportText() {
    var input = byId('reportInput');
    if (!input) return;
    var reason = (input.value || '').trim();
    if (reason.length < 1 || reason.length > 300) {
      toast('Write a report reason (1-300 characters)');
      return;
    }
    emitReport(reason, function () { input.value = ''; });
  }

  function sendReportChoice(reason) {
    if (typeof reason !== 'string') return;
    reason = reason.trim();
    if (reason.length < 1 || reason.length > 300) return;
    emitReport(reason, closeReportPopover);
  }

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

  function getMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error('no-mic-api'));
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

  function webrtcCleanup() {
    voicePending = false;
    inCall = false;
    clearIceGrace();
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
    if (socket && roomId) socket.emit('voice-end', { roomId: roomId });
    webrtcCleanup();
  }

  function onVoiceBtn() {
    if (appState !== 'paired' || !roomId) return;
    if (voicePending || inCall || pc) return;
    if (typeof RTCPeerConnection === 'undefined') {
      toast('Voice calls are not supported in this browser');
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
        if (socket) socket.emit('voice-request', { roomId: roomId });
      })
      .catch(function () {
        toast('Please allow microphone access');
        var b = byId('voiceBtn');
        if (b) b.disabled = false;
      });
  }

  function onAcceptCall() {
    var modal = byId('callModal');
    if (modal) modal.classList.remove('visible');
    if (appState !== 'paired' || !roomId) return;
    if (voicePending || inCall || pc) return;
    getMic()
      .then(function (stream) {
        if (appState !== 'paired' || !roomId) {
          stopStream(stream);
          return;
        }
        localStream = stream;
        if (socket) socket.emit('voice-accept', { roomId: roomId });
      })
      .catch(function () {
        toast('Please allow microphone access');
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
    remoteReady = false;
    pendingCandidates = [];
    pc = new RTCPeerConnection({
      iceServers: [
        { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
        {
          urls: [
            'turn:openrelay.metered.ca:80',
            'turn:openrelay.metered.ca:443',
            'turn:openrelay.metered.ca:443?transport=tcp',
            'turn:openrelay.metered.ca:80?transport=tcp'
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
        if (played && typeof played.catch === 'function') played.catch(function () {});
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
              webrtcCleanup();
            }
          }, 6000);
        }
      } else if (st === 'failed') {
        clearIceGrace();
        toast('Call connection failed');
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
        .catch(function () {});
    } else if (d.type === 'answer') {
      if (!pc || remoteReady || pc.signalingState === 'stable') return;
      pc.setRemoteDescription(d)
        .then(function () {
          remoteReady = true;
          flushCandidates();
        })
        .catch(function () {});
    } else if (d.type === 'candidate' && d.candidate) {
      if (pc && remoteReady) {
        var added = pc.addIceCandidate(d.candidate);
        if (added && typeof added.catch === 'function') added.catch(function () {});
      } else {
        pendingCandidates.push(d.candidate);
      }
    }
  }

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
    var ids = ['findBtn', 'findMaleBtn', 'findFemaleBtn'];
    for (var i = 0; i < ids.length; i++) {
      var b = byId(ids[i]);
      if (b) b.disabled = !!disabled;
    }
  }

  function openGenderModal() {
    var modal = byId('genderModal');
    if (modal) modal.classList.add('visible');
  }

  function closeGenderModal() {
    var modal = byId('genderModal');
    if (modal) modal.classList.remove('visible');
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
    if (!roomId) return;
    var rid = roomId;
    if (inCall || voicePending || pc) {
      if (socket) socket.emit('voice-end', { roomId: rid });
      webrtcCleanup();
    }
    roomId = null;
    autoFind = true;
    resetTypingState();
    setState('searching');
    if (!socket) return;
    socket.emit('skip', { roomId: rid });
    emitFind();
  }

  function ensureSocket() {
    if (socket) return true;
    if (typeof io !== 'function') {
      toast('Socket not loaded \u2014 reload the page');
      return false;
    }
    socket = io({ auth: { sessionKey: sessionKey } });
    socket.on('connect', function () {});
    socket.on('disconnect', function () {
      webrtcCleanup();
      roomId = null;
      autoFind = false;
      resetTypingState();
      setState('idle');
      toast('Connection lost');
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
      resetTypingState();
      var label = byId('partnerLabel');
      if (!label) label = document.querySelector('.partner-label');
      if (label) label.textContent = 'Connected with a Beautiful Soul';
      var input = byId('msgInput');
      if (input) input.value = '';
      setState('paired');
    });
    socket.on('msg', function (p) {
      if (!p || typeof p.text !== 'string') return;
      if (p.roomId && roomId && p.roomId !== roomId) return;
      if (appState !== 'paired' || !roomId) return;
      appendBubble(String(p.text), false);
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
      resetTypingState();
      var wasAuto = autoFind;
      autoFind = false;
      if (wasAuto && socket) {
        setState('searching');
        emitFind();
      } else {
        setState('idle');
        toast('Beautiful Soul left');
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
    socket.on('voice-request', function (p) {
      if (!p || (p.roomId && roomId && p.roomId !== roomId)) return;
      if (appState !== 'paired' || !roomId) return;
      if (voicePending || inCall || pc) {
        if (socket && roomId) socket.emit('voice-decline', { roomId: roomId });
        return;
      }
      var modal = byId('callModal');
      if (modal) modal.classList.add('visible');
    });
    socket.on('voice-accepted', function (p) {
      if (!p || (p.roomId && roomId && p.roomId !== roomId)) return;
      if (!localStream || !voicePending) return;
      voicePending = false;
      if (!setupPC()) {
        webrtcCleanup();
        return;
      }
      pc.createOffer()
        .then(function (offer) {
          return pc.setLocalDescription(offer).then(function () {
            if (socket && roomId) {
              socket.emit('rtc-signal', { roomId: roomId, data: { type: 'offer', sdp: offer.sdp } });
            }
          });
        })
        .catch(function () {
          toast('Call could not be started');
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
    socket.on('rtc-signal', handleSignal);
    return true;
  }

  function initHowTabs() {
    var tablist = document.querySelector('.how-tablist');
    if (!tablist || tablist.getAttribute('data-tabs-bound') === '1') return;
    tablist.setAttribute('data-tabs-bound', '1');
    var tabs = [];
    var nodes = tablist.querySelectorAll('[role="tab"]');
    for (var i = 0; i < nodes.length; i++) tabs.push(nodes[i]);
    if (!tabs.length) return;
    var panels = [];
    for (var p = 0; p < tabs.length; p++) panels.push(byId(tabs[p].getAttribute('aria-controls')));
    var ink = tablist.querySelector('.how-tab-ink');
    var reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    var current = 0;

    function moveInk(tab) {
      if (!ink || !tab) return;
      ink.style.left = tab.offsetLeft + 'px';
      ink.style.width = tab.offsetWidth + 'px';
    }

    function select(idx, focusTab) {
      if (idx < 0) idx = tabs.length - 1;
      if (idx > tabs.length - 1) idx = 0;
      current = idx;
      for (var k = 0; k < tabs.length; k++) {
        var on = k === idx;
        var tab = tabs[k];
        var panel = panels[k];
        tab.setAttribute('aria-selected', on ? 'true' : 'false');
        tab.setAttribute('tabindex', on ? '0' : '-1');
        if (!panel) continue;
        if (on) {
          if (panel.hidden) {
            panel.hidden = false;
            panel.classList.remove('is-shown');
            if (reduced || typeof window.requestAnimationFrame !== 'function') {
              panel.classList.add('is-shown');
            } else {
              window.requestAnimationFrame(function () {
                window.requestAnimationFrame(function () { panel.classList.add('is-shown'); });
              });
            }
          } else {
            panel.classList.add('is-shown');
          }
        } else if (!panel.hidden) {
          panel.classList.remove('is-shown');
          if (reduced) {
            panel.hidden = true;
          } else {
            (function (pnl) {
              window.setTimeout(function () {
                if (!pnl.classList.contains('is-shown')) pnl.hidden = true;
              }, 340);
            })(panel);
          }
        }
      }
      moveInk(tabs[idx]);
      if (focusTab && tabs[idx]) tabs[idx].focus();
    }

    for (var c = 0; c < tabs.length; c++) {
      (function (n) {
        tabs[n].addEventListener('click', function () {
          if (n !== current) select(n, false);
        });
      })(c);
    }

    tablist.addEventListener('keydown', function (e) {
      var idx = null;
      if (e.key === 'ArrowRight') idx = current + 1;
      else if (e.key === 'ArrowLeft') idx = current - 1;
      else if (e.key === 'Home') idx = 0;
      else if (e.key === 'End') idx = tabs.length - 1;
      if (idx === null) return;
      e.preventDefault();
      select(idx, true);
    });

    window.addEventListener('resize', function () { moveInk(tabs[current]); });
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
      document.fonts.ready.then(function () { moveInk(tabs[current]); });
    }
    moveInk(tabs[current]);
  }

  function initRulesAccordion() {
    var root = byId('rulesAccordion');
    if (!root || root.getAttribute('data-acc-bound') === '1') return;
    root.setAttribute('data-acc-bound', '1');
    var items = [];
    var nodes = root.querySelectorAll('.acc-item');
    for (var i = 0; i < nodes.length; i++) items.push(nodes[i]);
    for (var j = 0; j < items.length; j++) {
      (function (item) {
        var btn = item.querySelector('.acc-btn');
        if (!btn) return;
        btn.addEventListener('click', function () {
          var wasOpen = item.classList.contains('open');
          for (var k = 0; k < items.length; k++) {
            items[k].classList.remove('open');
            var b = items[k].querySelector('.acc-btn');
            if (b) b.setAttribute('aria-expanded', 'false');
          }
          if (!wasOpen) {
            item.classList.add('open');
            btn.setAttribute('aria-expanded', 'true');
          }
        });
      })(items[j]);
    }
  }

  function initStoriesCarousel() {
    var root = byId('storiesCarousel');
    var track = byId('storyTrack');
    if (!root || !track || track.getAttribute('data-car-bound') === '1') return;
    track.setAttribute('data-car-bound', '1');
    var slides = [];
    for (var s = 0; s < track.children.length; s++) slides.push(track.children[s]);
    var count = slides.length;
    if (!count) return;
    var dotsWrap = byId('storyDots');
    var dots = [];
    if (dotsWrap) {
      for (var d = 0; d < count; d++) {
        (function (n) {
          var dot = document.createElement('button');
          dot.type = 'button';
          dot.className = 'story-dot';
          dot.setAttribute('aria-label', 'Go to story ' + n);
          dot.addEventListener('click', function () { go(n - 1); restartAuto(); });
          dotsWrap.appendChild(dot);
          dots.push(dot);
        })(d + 1);
      }
    }
    var index = 0;
    var timer = null;
    var hovering = false;
    var focused = false;
    var reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

    function apply() {
      track.style.transform = 'translateX(' + (-index * 100) + '%)';
      for (var i = 0; i < count; i++) {
        var active = i === index;
        slides[i].classList.toggle('is-active', active);
        slides[i].setAttribute('aria-hidden', active ? 'false' : 'true');
      }
      for (var k = 0; k < dots.length; k++) {
        if (k === index) dots[k].setAttribute('aria-current', 'true');
        else dots[k].removeAttribute('aria-current');
      }
    }

    function go(i) {
      index = ((i % count) + count) % count;
      apply();
    }

    function stopAuto() {
      if (timer) { clearInterval(timer); timer = null; }
    }

    function startAuto() {
      stopAuto();
      if (reduced || count < 2 || hovering || focused || document.hidden) return;
      timer = setInterval(function () {
        if (document.hidden) return;
        go(index + 1);
      }, 7000);
    }

    function syncAuto() {
      if (hovering || focused || document.hidden) stopAuto();
      else startAuto();
    }

    function restartAuto() { startAuto(); }

    var prevBtn = byId('storyPrev');
    var nextBtn = byId('storyNext');
    if (prevBtn) prevBtn.addEventListener('click', function () { go(index - 1); restartAuto(); });
    if (nextBtn) nextBtn.addEventListener('click', function () { go(index + 1); restartAuto(); });

    root.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft' || e.keyCode === 37) { e.preventDefault(); go(index - 1); restartAuto(); }
      else if (e.key === 'ArrowRight' || e.keyCode === 39) { e.preventDefault(); go(index + 1); restartAuto(); }
    });

    root.addEventListener('mouseenter', function () { hovering = true; syncAuto(); });
    root.addEventListener('mouseleave', function () { hovering = false; syncAuto(); });
    root.addEventListener('focusin', function () { focused = true; syncAuto(); });
    root.addEventListener('focusout', function () {
      window.setTimeout(function () {
        try { focused = root.matches(':focus-within'); } catch (err) { focused = false; }
        syncAuto();
      }, 0);
    });
    document.addEventListener('visibilitychange', syncAuto);

    var viewport = byId('storyViewport');
    if (viewport) {
      var startX = 0;
      var startY = 0;
      var swiping = false;
      viewport.addEventListener('pointerdown', function (e) {
        swiping = true;
        startX = e.clientX;
        startY = e.clientY;
      });
      viewport.addEventListener('pointermove', function (e) {
        if (!swiping) return;
        var dx = e.clientX - startX;
        var dy = e.clientY - startY;
        if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) && viewport.setPointerCapture) {
          try { viewport.setPointerCapture(e.pointerId); } catch (err) {}
        }
      });
      viewport.addEventListener('pointerup', function (e) {
        if (!swiping) return;
        swiping = false;
        var dx = e.clientX - startX;
        var dy = e.clientY - startY;
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
          if (dx < 0) go(index + 1); else go(index - 1);
          restartAuto();
        }
      });
      viewport.addEventListener('pointercancel', function () { swiping = false; });
    }

    apply();
    startAuto();
  }

  function initFaqAccordion() {
    var root = byId('faqAccordion');
    if (!root || root.getAttribute('data-acc-bound') === '1') return;
    root.setAttribute('data-acc-bound', '1');
    var items = [];
    var nodes = root.querySelectorAll('.acc-item');
    for (var i = 0; i < nodes.length; i++) items.push(nodes[i]);
    for (var j = 0; j < items.length; j++) {
      (function (item) {
        var btn = item.querySelector('.acc-btn');
        if (!btn) return;
        btn.addEventListener('click', function () {
          var wasOpen = item.classList.contains('open');
          for (var k = 0; k < items.length; k++) {
            items[k].classList.remove('open');
            var b = items[k].querySelector('.acc-btn');
            if (b) b.setAttribute('aria-expanded', 'false');
          }
          if (!wasOpen) {
            item.classList.add('open');
            btn.setAttribute('aria-expanded', 'true');
          }
        });
      })(items[j]);
    }
  }

  function initFeedbackForm() {
    var form = byId('feedbackForm');
    if (!form || form.getAttribute('data-fb-bound') === '1') return;
    form.setAttribute('data-fb-bound', '1');
    var nameInput = byId('fbName');
    var email = byId('fbEmail');
    var msg = byId('fbMessage');
    var countEl = byId('fbMessageCount');
    var banner = byId('feedbackBanner');
    var submitBtn = byId('feedbackSubmit');
    var sending = false;

    function errElFor(input) { return byId(input.id + '-error'); }

    function setError(input, text) {
      var errEl = errElFor(input);
      if (!errEl) return;
      if (text) {
        input.classList.add('is-invalid');
        input.setAttribute('aria-invalid', 'true');
        var desc = input.getAttribute('aria-describedby') || '';
        if (desc.indexOf(errEl.id) === -1) input.setAttribute('aria-describedby', (desc ? desc + ' ' : '') + errEl.id);
        errEl.textContent = text;
        errEl.hidden = false;
      } else {
        input.classList.remove('is-invalid');
        input.removeAttribute('aria-invalid');
        errEl.textContent = '';
        errEl.hidden = true;
      }
    }

    function validateEmail(show) {
      var v = email.value.trim();
      if (!v) { setError(email, ''); return true; }
      var ok = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
      if (!ok) { if (show) setError(email, 'Enter a valid email address, or leave it empty.'); return false; }
      setError(email, '');
      return true;
    }

    function validateMessage(show) {
      var v = msg.value.trim();
      if (!v) { if (show) setError(msg, 'Please write a short message first.'); return false; }
      if (v.length < 10) { if (show) setError(msg, 'A few more words, please \u2014 at least 10 characters.'); return false; }
      setError(msg, '');
      return true;
    }

    function showBanner() {
      if (!banner) return;
      banner.textContent = "Couldn't send right now \u2014 try again in a bit.";
      banner.hidden = false;
    }

    function showDone() {
      form.innerHTML =
        '<div class="feedback-done">' +
        '<span class="feedback-done-ico" aria-hidden="true">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' +
        '</span>' +
        '<p class="feedback-done-title" role="status">Thanks \u2014 your feedback reached us.</p>' +
        '<p class="feedback-done-sub">We read every message. If you left an email, we may reply.</p>' +
        '</div>';
    }

    if (msg && countEl) {
      countEl.textContent = '0 / 1000';
      msg.addEventListener('input', function () {
        countEl.textContent = msg.value.length + ' / 1000';
        if (msg.classList.contains('is-invalid')) validateMessage(true);
      });
    }
    if (email) {
      email.addEventListener('blur', function () { validateEmail(true); });
      email.addEventListener('input', function () { if (email.classList.contains('is-invalid')) validateEmail(true); });
    }
    if (msg) msg.addEventListener('blur', function () { validateMessage(true); });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (sending) return;
      if (banner) banner.hidden = true;
      var okEmail = email ? validateEmail(true) : true;
      var okMsg = msg ? validateMessage(true) : true;
      if (!okEmail || !okMsg) {
        var firstInvalid = form.querySelector('.is-invalid');
        if (firstInvalid) firstInvalid.focus();
        return;
      }
      var payload = {
        name: nameInput ? nameInput.value.trim() : '',
        email: email ? email.value.trim() : '',
        message: msg ? msg.value.trim() : ''
      };
      sending = true;
      if (submitBtn) submitBtn.disabled = true;
      fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).then(function (res) {
        if (res.status === 201) {
          showDone();
          return null;
        }
        if (res.status === 400) {
          return res.json().then(function (data) {
            var fields = (data && data.fields) || {};
            var keys = Object.keys(fields);
            for (var i = 0; i < keys.length; i++) {
              var key = keys[i];
              var map = { name: nameInput, email: email, message: msg };
              var input = map[key];
              if (input) setError(input, String(fields[key]));
            }
            var firstInvalid = form.querySelector('.is-invalid');
            if (firstInvalid) firstInvalid.focus();
          }).catch(function () { showBanner(); });
        }
        showBanner();
        return null;
      }).catch(function () {
        showBanner();
      }).then(function () {
        sending = false;
        if (submitBtn) submitBtn.disabled = false;
      });
    });
  }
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
    var cancel = byId('cancelFind', 'cancelBtn');
    if (cancel) cancel.addEventListener('click', onCancel);
    var next = byId('nextBtn');
    if (next) next.addEventListener('click', onNext);
    var voice = byId('voiceBtn');
    if (voice) voice.addEventListener('click', onVoiceBtn);
    var accept = byId('acceptCall', 'acceptBtn');
    if (accept) accept.addEventListener('click', onAcceptCall);
    var decline = byId('declineCall', 'declineBtn');
    if (decline) decline.addEventListener('click', onDeclineCall);
    var mute = byId('muteBtn');
    if (mute) mute.addEventListener('click', onMute);
    var end = byId('endBtn');
    if (end) end.addEventListener('click', onEndCall);
    var send = byId('sendBtn');
    if (send) send.addEventListener('click', sendMessage);
    var input = byId('msgInput');
    if (input) {
      input.maxLength = 1000;
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.keyCode === 13) {
          e.preventDefault();
          sendMessage();
        }
      });
      input.addEventListener('input', onInputTyping);
    }
    var reportInput = byId('reportInput');
    if (reportInput) {
      reportInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.keyCode === 13) {
          e.preventDefault();
          sendReportText();
        }
      });
    }
    var reportRow = byId('reportRow');
    if (reportRow) {
      var reportBtn = reportRow.querySelector('button');
      if (reportBtn) reportBtn.addEventListener('click', sendReportText);
    }
    var reportLink = byId('reportLink');
    var reportReason = byId('reportReason');
    if (reportLink && reportReason) {
      reportLink.addEventListener('click', function (e) {
        e.preventDefault();
        reportReason.hidden = !reportReason.hidden;
      });
      reportReason.addEventListener('change', function () {
        var v = reportReason.value || '';
        if (!v) return;
        sendReportChoice(v);
      });
    }
    var rulesBtn = byId('rulesBtn');
    if (rulesBtn) rulesBtn.addEventListener('click', function () {
      var target = byId('rules');
      if (!target) return;
      var reduced = false;
      try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (err) {}
      target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' || e.keyCode === 27) {
        pendingFind = null;
        closeGenderModal();
      }
    });
    var backToTop = byId('backToTop');
    if (backToTop) {
      backToTop.addEventListener('click', function () {
        var reduced = false;
        try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (err) {}
        window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
      });
    }
    typingStripEl();
    remoteAudioEl();
  }

  // == Header: nav & progress ==
  function initHeaderNav() {
    var header = byId('bsHeader');
    var progress = byId('scrollProgress');
    var stage = document.querySelector('.stage');
    var backToTopBtn = byId('backToTop');
    var ticking = false;

    function scrollState() {
      var doc = document.scrollingElement || document.documentElement;
      var top = doc ? (doc.scrollTop || 0) : 0;
      var max = doc ? Math.max(0, (doc.scrollHeight || 0) - (doc.clientHeight || 0)) : 0;
      if (!max && stage && stage.scrollHeight > stage.clientHeight) {
        top = stage.scrollTop || 0;
        max = Math.max(0, stage.scrollHeight - stage.clientHeight);
      }
      return { top: top, max: max };
    }

    function applyScroll() {
      ticking = false;
      var s = scrollState();
      if (progress) {
        var p = s.max > 0 ? Math.min(1, Math.max(0, s.top / s.max)) : 0;
        progress.style.transform = 'scaleX(' + p.toFixed(4) + ')';
      }
      if (header) header.classList.toggle('is-scrolled', s.top > 24);
      if (backToTopBtn) backToTopBtn.classList.toggle('visible', s.top > 600);
    }

    function onScroll() {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(applyScroll);
    }

    window.addEventListener('scroll', onScroll, { passive: true });
    if (stage) stage.addEventListener('scroll', onScroll, { passive: true });
    applyScroll();

    var toggle = byId('navToggle');
    var panel = byId('navPanel');
    var navIsOpen = function () { return !!(panel && panel.classList.contains('open')); };
    var closeNav = function () {
      if (!panel || !toggle) return;
      panel.classList.remove('open');
      toggle.classList.remove('open');
      toggle.setAttribute('aria-expanded', 'false');
    };
    if (toggle && panel) {
      toggle.addEventListener('click', function (e) {
        e.stopPropagation();
        var open = !navIsOpen();
        panel.classList.toggle('open', open);
        toggle.classList.toggle('open', open);
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      document.addEventListener('click', function (e) {
        if (!navIsOpen()) return;
        if (panel.contains(e.target) || toggle.contains(e.target)) return;
        closeNav();
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' || e.keyCode === 27) closeNav();
      });
      var links = panel.querySelectorAll('.nav-link');
      for (var i = 0; i < links.length; i++) {
        links[i].addEventListener('click', function () { closeNav(); });
      }
    }

    if ('IntersectionObserver' in window) {
      var ids = ['how', 'rules', 'stories', 'faq'];
      var sections = [];
      for (var j = 0; j < ids.length; j++) {
        var sec = document.getElementById(ids[j]);
        if (sec) sections.push(sec);
      }
      if (sections.length) {
        var setActive = function (target) {
          var all = document.querySelectorAll('.nav-link');
          for (var k = 0; k < all.length; k++) {
            var on = !!target && all[k].getAttribute('href') === '#' + target.id;
            all[k].classList.toggle('active', on);
          }
        };
        var navObserver = new IntersectionObserver(function (entries) {
          for (var m = 0; m < entries.length; m++) {
            if (entries[m].isIntersecting) setActive(entries[m].target);
          }
        }, { rootMargin: '-40% 0px -55% 0px' });
        for (var n = 0; n < sections.length; n++) navObserver.observe(sections[n]);
      }
    }
  }

  // == Landing: stats counters ==
  function initStatsBand() {
    var band = byId('statsBand');
    if (!band) return;
    var defs = [
      { id: 'statPairs', key: 'pairs', decimals: 0 },
      { id: 'statMessages', key: 'messages', decimals: 0 },
      { id: 'statVoice', key: 'voiceMinutes', decimals: 1 },
      { id: 'statCalls', key: 'calls', decimals: 0 }
    ];
    var reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    var lastJson = '';

    function setSkeleton(on) {
      var cards = band.querySelectorAll('.stat-card');
      for (var i = 0; i < cards.length; i++) cards[i].classList.toggle('is-skeleton', !!on);
    }

    function countUp(node, target, decimals) {
      if (reduced || typeof window.requestAnimationFrame !== 'function') {
        node.textContent = target.toFixed(decimals);
        return;
      }
      var start = null;
      var dur = 900;
      var step = function (ts) {
        if (start === null) start = ts;
        var t = Math.min(1, (ts - start) / dur);
        var eased = 1 - Math.pow(1 - t, 3);
        node.textContent = (target * eased).toFixed(decimals);
        if (t < 1) window.requestAnimationFrame(step);
        else node.textContent = target.toFixed(decimals);
      };
      window.requestAnimationFrame(step);
    }

    function applyStats(d) {
      var vals = [];
      for (var i = 0; i < defs.length; i++) {
        var raw = Number(d[defs[i].key]);
        if (!isFinite(raw) || raw < 0) return false;
        vals.push(raw);
      }
      var json = JSON.stringify(vals);
      if (json === lastJson) return true;
      lastJson = json;
      band.hidden = false;
      setSkeleton(false);
      for (var j = 0; j < defs.length; j++) {
        var node = byId(defs[j].id);
        if (node) countUp(node, vals[j], defs[j].decimals);
      }
      return true;
    }

    function fetchStats() {
      fetch('/api/stats')
        .then(function (r) {
          if (!r.ok) throw new Error('stats-http-' + r.status);
          return r.json();
        })
        .then(function (d) {
          if (!d || typeof d !== 'object') throw new Error('stats-shape');
          if (!applyStats(d)) band.hidden = true;
        })
        .catch(function () { band.hidden = true; });
    }

    fetchStats();
    setInterval(fetchStats, 60000);
  }

  // == Landing: reveal ==
  function initReveal() {
    var nodes = document.querySelectorAll('.reveal');
    if (!nodes.length) return;
    var reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    if (reduced || !('IntersectionObserver' in window)) {
      for (var i = 0; i < nodes.length; i++) nodes[i].classList.add('revealed');
      return;
    }
    var revealObserver = new IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        if (!entries[i].isIntersecting) continue;
        entries[i].target.classList.add('revealed');
        revealObserver.unobserve(entries[i].target);
      }
    }, { threshold: 0.15 });
    for (var j = 0; j < nodes.length; j++) revealObserver.observe(nodes[j]);
  }

  // == Landing: hero & aurora ==
  function initHeroMotion() {
    var blobs = document.querySelectorAll('.aurora-blob');
    if (!blobs.length) return;
    var fine = false;
    try {
      fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (e) {}
    if (!fine) return;
    var raf = null;
    var tx = 0;
    var ty = 0;
    window.addEventListener('pointermove', function (e) {
      tx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 16;
      ty = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 16;
      if (raf) return;
      raf = window.requestAnimationFrame(function () {
        raf = null;
        for (var i = 0; i < blobs.length; i++) {
          var depth = 0.5 + (blobs.length > 1 ? i / (blobs.length - 1) : 0) * 0.5;
          blobs[i].style.setProperty('--par-x', (tx * depth).toFixed(2) + 'px');
          blobs[i].style.setProperty('--par-y', (ty * depth).toFixed(2) + 'px');
        }
      });
    }, { passive: true });
  }

  function init() {
    sessionKey = getSessionKey();
    initTheme();
    bindUI();
    updateSelfGenderUI();
    setupViewportPin();
    ensureSocket();
    fetchOnline();
    setInterval(fetchOnline, 15000);
    initHeaderNav();
    initStatsBand();
    initReveal();
    initHowTabs();
    initRulesAccordion();
    initStoriesCarousel();
    initFaqAccordion();
    initFeedbackForm();
    initHeroMotion();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();