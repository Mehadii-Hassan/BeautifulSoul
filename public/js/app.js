(function () {
  'use strict';

  var SESSION_KEY = 'bs_session';
  var THEME_KEY = 'bs_theme';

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
  var typingHideTimer = null;
  var pc = null;
  var localStream = null;
  var remoteReady = false;
  var pendingCandidates = [];
  var voicePending = false;
  var inCall = false;
  var callSeconds = 0;
  var callInterval = null;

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

  function setState(next) {
    appState = next;
    showHide(byId('stateIdle', 'state-idle'), next === 'idle');
    showHide(byId('stateSearching', 'state-searching'), next === 'searching');
    showHide(byId('statePaired', 'state-paired'), next === 'paired');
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

  function typingDotsEl() {
    var dots = document.querySelector('.typing-dots');
    if (dots) return dots;
    var area = byId('chatArea');
    if (!area) return null;
    dots = document.createElement('div');
    dots.className = 'typing-dots';
    for (var i = 0; i < 3; i++) dots.appendChild(document.createElement('span'));
    dots.style.display = 'none';
    area.appendChild(dots);
    return dots;
  }

  function resetTypingState() {
    if (typingDebounce) { clearTimeout(typingDebounce); typingDebounce = null; }
    if (typingHideTimer) { clearTimeout(typingHideTimer); typingHideTimer = null; }
    typingOn = false;
    var dots = document.querySelector('.typing-dots');
    if (dots) dots.style.display = 'none';
  }

  function clearChat() {
    var area = byId('chatArea');
    if (!area) return;
    var bubbles = area.querySelectorAll('.bubble');
    for (var i = 0; i < bubbles.length; i++) {
      if (bubbles[i].parentNode) bubbles[i].parentNode.removeChild(bubbles[i]);
    }
  }

  function appendBubble(text, mine) {
    var area = byId('chatArea');
    if (!area) return;
    var b = document.createElement('div');
    b.className = 'bubble ' + (mine ? 'mine' : 'theirs');
    b.textContent = text;
    area.appendChild(b);
    area.scrollTop = area.scrollHeight;
  }

  function stopTypingSend() {
    if (typingDebounce) { clearTimeout(typingDebounce); typingDebounce = null; }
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
      toast('\u09AE\u09C7\u09B8\u09C7\u099C \u09E7-\u09E7\u09E6\u09E6\u09E6 \u0985\u0995\u09CD\u09B7\u09B0\u09C7\u09B0 \u09AE\u09A7\u09CD\u09AF\u09C7 \u09B2\u09BF\u0996\u09C1\u09A8');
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
    }
    if (typingDebounce) clearTimeout(typingDebounce);
    typingDebounce = setTimeout(function () {
      typingDebounce = null;
      if (typingOn) {
        typingOn = false;
        if (socket && roomId) socket.emit('typing', { roomId: roomId, on: false });
      }
    }, 1200);
  }

  var REPORT_ACK_MS = 8000;
  var REPORT_FAIL_MSG = '\u09B0\u09BF\u09AA\u09CB\u09B0\u09CD\u099F \u09AA\u09BE\u09A0\u09BE\u09A8\u09CB \u09AF\u09BE\u09AF\u09BC\u09A8\u09BF \u2014 \u0986\u09AC\u09BE\u09B0 \u099A\u09C7\u09B7\u09CD\u099F\u09BE \u0995\u09B0\u09C1\u09A8';
  var REPORT_OK_FALLBACK = '\u09B0\u09BF\u09AA\u09CB\u09B0\u09CD\u099F \u099C\u09AE\u09BE \u09B9\u09AF\u09BC\u09C7\u099B\u09C7 \u2014 \u09AF\u09BE\u099A\u09BE\u0987\u09AF\u09BC\u09C7\u09B0 \u099C\u09A8\u09CD\u09AF \u09B8\u0982\u09B0\u0995\u09CD\u09B7\u09BF\u09A4';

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
      toast('\u09B0\u09BF\u09AA\u09CB\u09B0\u09CD\u099F \u0995\u09BE\u09B0\u09A3 \u09B2\u09BF\u0996\u09C1\u09A8 (\u09E7-\u09E9\u09E6\u09E6 \u0985\u0995\u09CD\u09B7\u09B0)');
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
    if (notice) notice.textContent = (p && p.notice) || '\u0986\u09AA\u09A8\u09BF \u09B8\u09BE\u09AE\u09AF\u09BC\u09BF\u0995\u09AD\u09BE\u09AC\u09C7 \u09AC\u09CD\u09B2\u0995 \u09B9\u09AF\u09BC\u09C7\u099B\u09C7\u09A8';
    var overlay = byId('banOverlay');
    if (overlay) overlay.classList.add('visible');
    var find = byId('findBtn');
    if (find) find.disabled = true;
    if (banInterval) { clearInterval(banInterval); banInterval = null; }
    var tick = function () {
      var left = bannedUntil - Date.now();
      var timer = byId('banTimer');
      if (left <= 0) {
        if (banInterval) { clearInterval(banInterval); banInterval = null; }
        bannedUntil = 0;
        var ov = byId('banOverlay');
        if (ov) ov.classList.remove('visible');
        var fb = byId('findBtn');
        if (fb) fb.disabled = false;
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

  function webrtcCleanup() {
    voicePending = false;
    inCall = false;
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
      toast('\u098F\u0987 \u09AC\u09CD\u09B0\u09BE\u0989\u099C\u09BE\u09B0\u09C7 \u09AD\u09AF\u09BC\u09C7\u09B8 \u0995\u09B2 \u09B8\u09AE\u09B0\u09CD\u09A5\u09BF\u09A4 \u09A8\u09AF\u09BC');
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
        toast('\u09AE\u09BE\u0987\u0995\u09CD\u09B0\u09CB\u09AB\u09CB\u09A8 \u0985\u09A8\u09C1\u09AE\u09A4\u09BF \u09A6\u09BF\u09A8');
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
        toast('\u09AE\u09BE\u0987\u0995\u09CD\u09B0\u09CB\u09AB\u09CB\u09A8 \u0985\u09A8\u09C1\u09AE\u09A4\u09BF \u09A6\u09BF\u09A8');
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
      iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }]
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
        var played = audio.play();
        if (played && typeof played.catch === 'function') played.catch(function () {});
      }
    };
    pc.onconnectionstatechange = function () {
      if (!pc) return;
      if (pc.connectionState === 'connected') {
        startCallUI();
      } else if (pc.connectionState === 'failed') {
        toast('\u0995\u09B2 \u09B8\u0982\u09AF\u09CB\u0997 \u09AC\u09CD\u09AF\u09B0\u09CD\u09A5 \u09B9\u09AF\u09BC\u09C7\u099B\u09C7');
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

  function onFind() {
    if (bannedUntil > Date.now()) {
      toast('\u0986\u09AA\u09A8\u09BF \u09AC\u09CD\u09B2\u0995\u09A1 \u2014 \u09B8\u09AE\u09AF\u09BC \u09B6\u09C7\u09B7\u09C7 \u0986\u09AC\u09BE\u09B0 \u099A\u09C7\u09B7\u09CD\u099F\u09BE \u0995\u09B0\u09C1\u09A8');
      return;
    }
    if (appState === 'paired' || appState === 'searching') return;
    autoFind = false;
    if (!ensureSocket()) return;
    setState('searching');
    socket.emit('find');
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
    if (socket) socket.emit('skip', { roomId: rid });
  }

  function ensureSocket() {
    if (socket) return true;
    if (typeof io !== 'function') {
      toast('\u09B8\u0995\u09C7\u099F \u09B2\u09CB\u09A1 \u09B9\u09AF\u09BC\u09A8\u09BF \u2014 \u09AA\u09C7\u099C \u09B0\u09BF\u09B2\u09CB\u09A1 \u0995\u09B0\u09C1\u09A8');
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
      toast('\u09B8\u0982\u09AF\u09CB\u0997 \u09AC\u09BF\u099A\u09CD\u099B\u09BF\u09A8\u09CD\u09A8');
    });
    socket.on('online', function (p) {
      if (p) setOnline(p.count);
    });
    socket.on('searching', function () {
      if (appState === 'paired' && roomId) return;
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
      if (label) label.textContent = 'Beautiful Soul \u2022 \u0985\u09A8\u09B2\u09BE\u0987\u09A8';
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
      var dots = typingDotsEl();
      if (!dots) return;
      if (p.on) {
        dots.style.display = 'inline-flex';
        typingHideTimer = setTimeout(function () {
          dots.style.display = 'none';
        }, 3000);
      } else {
        dots.style.display = 'none';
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
        socket.emit('find');
      } else {
        setState('idle');
        toast('Beautiful Soul \u099A\u09B2\u09C7 \u0997\u09C7\u099B\u09C7');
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
          toast('\u0995\u09B2 \u09B6\u09C1\u09B0\u09C1 \u0995\u09B0\u09BE \u09AF\u09BE\u09AF\u09BC\u09A8\u09BF');
          webrtcCleanup();
        });
    });
    socket.on('voice-declined', function (p) {
      if (!p || (p.roomId && roomId && p.roomId !== roomId)) return;
      webrtcCleanup();
      toast('\u09AD\u09AF\u09BC\u09C7\u09B8 \u0995\u09B2 \u0997\u09CD\u09B0\u09B9\u09A3 \u0995\u09B0\u09BE \u09B9\u09AF\u09BC\u09A8\u09BF');
    });
    socket.on('voice-ended', function (p) {
      if (!p || (p.roomId && roomId && p.roomId !== roomId)) return;
      webrtcCleanup();
      toast('\u09AD\u09AF\u09BC\u09C7\u09B8 \u0995\u09B2 \u09B6\u09C7\u09B7 \u09B9\u09AF\u09BC\u09C7\u099B\u09C7');
    });
    socket.on('rtc-signal', handleSignal);
    return true;
  }

  function openRules() {
    var modal = byId('rulesModal');
    if (modal) modal.classList.add('visible');
  }

  function closeRules() {
    var modal = byId('rulesModal');
    if (modal) modal.classList.remove('visible');
  }

  function bindUI() {
    var find = byId('findBtn');
    if (find) find.addEventListener('click', onFind);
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
    if (rulesBtn) rulesBtn.addEventListener('click', openRules);
    var rulesClose = byId('rulesClose');
    if (rulesClose) rulesClose.addEventListener('click', closeRules);
    var rulesModal = byId('rulesModal');
    if (rulesModal) {
      rulesModal.addEventListener('click', function (e) {
        if (e.target === rulesModal) closeRules();
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' || e.keyCode === 27) closeRules();
      });
    }
    typingDotsEl();
    remoteAudioEl();
  }

  function init() {
    sessionKey = getSessionKey();
    initTheme();
    bindUI();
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