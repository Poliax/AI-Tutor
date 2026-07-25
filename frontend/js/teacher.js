/**
 * 直播授课系统 · 老师直播端
 * 使用 SSE + HTTP POST 进行实时通信
 */
(function () {
  "use strict";

  var state = {
    roomId: null,
    sid: null, // 本机会话 ID
    source: null, // EventSource
    isLive: false,
    isDrawing: false,
    isEraser: false,
    currentColor: "#1e293b",
    currentSize: 2,
    strokes: [],
    currentStroke: null,
    students: {},
    teacherStream: null,
    peerConnections: {},
  };

  var $ = function (s, p) { return (p || document).querySelector(s); };
  var $$ = function (s, p) {
    return Array.prototype.slice.call((p || document).querySelectorAll(s));
  };

  var dom = {};

  function cacheDom() {
    dom.homeScreen = $("#homeScreen");
    dom.liveRoom = $("#liveRoom");
    dom.preBroadcastOverlay = $("#preBroadcastOverlay");
    dom.preBroadcastCode = $("#preBroadcastCode");
    dom.startBroadcastBtn = $("#startBroadcastBtn");
    dom.roomBadge = $("#roomBadge");
    dom.liveStatusDot = $("#liveStatusDot");
    dom.liveStatusText = $("#liveStatusText");
    dom.studentCountNum = $("#studentCountNum");
    dom.boardContainer = $("#boardContainer");
    dom.canvas = $("#boardCanvas");
    dom.ctx = dom.canvas.getContext("2d");
    dom.boardLockedOverlay = $("#boardLockedOverlay");
    dom.boardToolbar = $("#boardToolbar");
    dom.toggleSidebarBtn = $("#toggleSidebarBtn");
    dom.liveSidebar = $("#liveSidebar");
    dom.sidebarBackdrop = $("#sidebarBackdrop");
    dom.chatMessages = $("#chatMessages");
    dom.teacherChatInput = $("#teacherChatInput");
    dom.teacherChatSend = $("#teacherChatSend");
    dom.studentList = $("#studentList");
    dom.teacherVideo = $("#teacherVideo");
    dom.cameraToggle = $("#cameraToggle");
    dom.cameraBtn = $("#cameraBtn");
    dom.toast = $("#liveToast");
    dom.eraserBtn = $("#eraserBtn");
    dom.undoBtn = $("#undoBtn");
    dom.clearBtn = $("#clearBtn");
    dom.endLiveBtn = $("#endLiveBtn");
  }

  var toastTimer = null;
  function showToast(msg, duration) {
    duration = duration || 2000;
    dom.toast.textContent = msg;
    dom.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { dom.toast.classList.remove("show"); }, duration);
  }

  // ── API 通信 ──

  function sendAction(action, payload) {
    if (!state.roomId || !state.sid) return;
    fetch("/api/live/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room_id: state.roomId,
        sid: state.sid,
        action: action,
        payload: payload || {},
      }),
    }).then(function(r){if(!r.ok)console.error('sendAction failed',r.status)}).catch(function (e) { console.error("sendAction error", e); });
  }

  function connectSSE(roomId, sid, name, isTeacher) {
    var url = "/api/live/stream?room_id=" + encodeURIComponent(roomId)
      + "&sid=" + encodeURIComponent(sid)
      + "&name=" + encodeURIComponent(name)
      + "&is_teacher=" + (isTeacher ? "1" : "0");

    state.source = new EventSource(url);

    state.source.addEventListener("board:stroke", function (e) {
      try {
        var d = JSON.parse(e.data);
        if (d.stroke && d.sid !== state.sid) {
          state.strokes.push(d.stroke);
          drawStroke(dom.ctx, d.stroke);
        }
      } catch (err) {}
    });

    state.source.addEventListener("board:undo", function () {
      state.strokes.pop();
      redrawAll();
    });

    state.source.addEventListener("board:clear", function () {
      state.strokes = [];
      redrawAll();
    });

    state.source.addEventListener("board:state", function (e) {
      try {
        var d = JSON.parse(e.data);
        if (d.strokes) {
          state.strokes = d.strokes;
          redrawAll();
        }
      } catch (err) {}
    });

    state.source.addEventListener("chat:message", function (e) {
      try {
        addChatMessage(JSON.parse(e.data));
      } catch (err) {}
    });

    state.source.addEventListener("student:joined", function (e) {
      try {
        var d = JSON.parse(e.data);
        state.students[d.sid] = { name: d.name };
        updateStudentList();
        dom.studentCountNum.textContent = d.count;
        addChatMessage({ name: "系统", message: d.name + " 加入了课堂", is_teacher: false, time: now() });
        if (state.teacherStream && state.isLive) {
          createPeerConnection(d.sid);
        }
      } catch (err) {}
    });

    state.source.addEventListener("student:left", function (e) {
      try {
        var d = JSON.parse(e.data);
        delete state.students[d.sid];
        updateStudentList();
        dom.studentCountNum.textContent = d.count;
        if (state.peerConnections[d.sid]) {
          state.peerConnections[d.sid].close();
          delete state.peerConnections[d.sid];
        }
      } catch (err) {}
    });

    state.source.addEventListener("teacher:video_state", function () {
      // 老师端忽略自己的推流通知
    });

    // WebRTC 信令
    state.source.addEventListener("signal:answer", function (e) {
      try {
        var d = JSON.parse(e.data);
        var pc = state.peerConnections[d.from_sid];
        if (pc) {
          pc.setRemoteDescription(new RTCSessionDescription(d.answer)).catch(function (err) {
            console.error("setRemote error", err);
          });
        }
      } catch (err) {}
    });

    state.source.addEventListener("signal:ice", function (e) {
      try {
        var d = JSON.parse(e.data);
        var pc = state.peerConnections[d.from_sid];
        if (pc && d.candidate) {
          pc.addIceCandidate(new RTCIceCandidate(d.candidate)).catch(function (err) {
            console.error("addIceCandidate error", err);
          });
        }
      } catch (err) {}
    });

    state.source.onopen = function () {
      dom.liveStatusDot.className = "live-status-dot";
      dom.liveStatusText.textContent = state.isLive ? "直播中" : "已连接";
    };

    state.source.onerror = function () {
      dom.liveStatusDot.className = "live-status-dot offline";
      dom.liveStatusText.textContent = "连接断开";
    };
  }

  function now() {
    return new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  }

  // ── 创建房间 ──

  function createRoom() {
    state.sid = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    fetch("/api/live/create_room", { method: "POST" })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        state.roomId = data.room_id;
        dom.homeScreen.style.display = "none";
        dom.liveRoom.style.display = "flex";
        dom.preBroadcastOverlay.style.display = "flex";
        dom.preBroadcastCode.textContent = data.room_id;
        dom.liveStatusText.textContent = "待开播";
        connectSSE(state.roomId, state.sid, "老师", true);
        initCanvas();
      })
      .catch(function (e) { showToast("创建房间失败"); });
  }

  // ── 开始直播 ──

  function startBroadcast() {
    if (!state.roomId) return;
    state.isLive = true;
    dom.preBroadcastOverlay.style.display = "none";
    dom.roomBadge.style.display = "inline";
    dom.roomBadge.textContent = "\uD83D\uDCFA " + state.roomId;
    dom.boardToolbar.style.display = "flex";
    dom.boardLockedOverlay.style.display = "none";
    dom.toggleSidebarBtn.style.display = "inline-flex";
    dom.liveStatusText.textContent = "直播中";
    showToast("直播已开始，学生可以加入了");
  }

  // ── 学生列表 ──

  function updateStudentList() {
    var sids = Object.keys(state.students);
    if (sids.length === 0) {
      dom.studentList.innerHTML = '<div class="chat-empty">暂无学生加入</div>';
      return;
    }
    dom.studentList.innerHTML = sids.map(function (sid) {
      var s = state.students[sid];
      var initial = s.name ? s.name.charAt(0) : "?";
      return '<div class="student-item"><div class="student-avatar">' + initial + "</div>" + s.name + "</div>";
    }).join("");
  }

  // ── 聊天 ──

  function addChatMessage(data) {
    var empty = dom.chatMessages.querySelector(".chat-empty");
    if (empty) empty.remove();
    var div = document.createElement("div");
    div.className = "chat-msg";
    div.innerHTML =
      '<div class="chat-msg-header">' +
      '<span class="chat-msg-name' + (data.is_teacher ? " teacher" : "") + '">' +
      (data.is_teacher ? "\uD83D\uDC68\u200D\uD83C\uDFEB " : "") + escHtml(data.name) + "</span>" +
      '<span class="chat-msg-time">' + (data.time || "") + "</span>" +
      "</div>" +
      '<div class="chat-msg-body">' + escHtml(data.message) + "</div>";
    dom.chatMessages.appendChild(div);
    dom.chatMessages.scrollTop = dom.chatMessages.scrollHeight;
  }

  function sendChatMessage() {
    var text = dom.teacherChatInput.value.trim();
    if (!text || !state.roomId) return;
    sendAction("chat:send", { message: text });
    dom.teacherChatInput.value = "";
  }

  function escHtml(t) {
    var d = document.createElement("div");
    d.textContent = t;
    return d.innerHTML;
  }

  // ── 白板 ──

  function initCanvas() {
    var rect = dom.boardContainer.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var w = rect.width;
    var h = rect.height;
    dom.canvas.width = w * dpr;
    dom.canvas.height = h * dpr;
    dom.canvas.style.width = w + "px";
    dom.canvas.style.height = h + "px";
    dom.ctx.scale(dpr, dpr);
    dom.ctx.lineCap = "round";
    dom.ctx.lineJoin = "round";
    redrawAll();
  }

  function redrawAll() {
    var ctx = dom.ctx;
    var w = dom.boardContainer.clientWidth;
    var h = dom.boardContainer.clientHeight;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, w, h);
    for (var i = 0; i < state.strokes.length; i++) {
      drawStroke(ctx, state.strokes[i]);
    }
  }

  function drawStroke(ctx, stroke) {
    if (!stroke || !stroke.points || stroke.points.length < 2) return;
    ctx.save();
    ctx.beginPath();
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.size;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.globalCompositeOperation = stroke.isEraser ? "destination-out" : "source-over";
    var pts = stroke.points;
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
    ctx.restore();
  }

  function getCanvasPos(e) {
    var rect = dom.canvas.getBoundingClientRect();
    var x, y;
    if (e.touches) {
      x = (e.touches[0].clientX || e.touches[0].pageX) - rect.left;
      y = (e.touches[0].clientY || e.touches[0].pageY) - rect.top;
    } else {
      x = e.clientX - rect.left;
      y = e.clientY - rect.top;
    }
    return { x: Math.max(0, Math.min(x, rect.width)), y: Math.max(0, Math.min(y, rect.height)) };
  }

  function onPointerDown(e) {
    if (!state.isLive || !state.roomId) return;
    e.preventDefault();
    state.isDrawing = true;
    var pos = getCanvasPos(e);
    state.currentStroke = {
      color: state.isEraser ? "#ffffff" : state.currentColor,
      size: state.currentSize,
      isEraser: state.isEraser,
      points: [pos],
    };
    drawStroke(dom.ctx, state.currentStroke);
  }

  function onPointerMove(e) {
    if (!state.isDrawing || !state.currentStroke) return;
    e.preventDefault();
    state.currentStroke.points.push(getCanvasPos(e));
    drawStroke(dom.ctx, state.currentStroke);
  }

  function onPointerUp(e) {
    if (!state.isDrawing || !state.currentStroke) return;
    e.preventDefault();
    state.isDrawing = false;
    if (state.currentStroke.points.length > 1 && state.isLive) {
      state.strokes.push(state.currentStroke);
      sendAction("board:stroke", { stroke: JSON.parse(JSON.stringify(state.currentStroke)) });
    }
    state.currentStroke = null;
  }

  function undoStroke() {
    if (state.strokes.length === 0 || !state.isLive) return;
    state.strokes.pop();
    sendAction("board:undo", {});
    redrawAll();
  }

  function clearBoard() {
    if (state.strokes.length === 0 || !state.isLive) return;
    state.strokes = [];
    sendAction("board:clear", {});
    redrawAll();
  }

  // ── WebRTC 视频 ──

  async function toggleCamera(forceOn) {
    forceOn = forceOn === true;
    if (state.teacherStream && !forceOn) {
      state.teacherStream.getTracks().forEach(function (t) { t.stop(); });
      state.teacherStream = null;
      dom.teacherVideo.srcObject = null;
      dom.cameraToggle.textContent = "打开摄像头";
      dom.cameraBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg> 摄像头';
      sendAction("teacher:video_toggle", { active: false });
      Object.keys(state.peerConnections).forEach(function (sid) {
        state.peerConnections[sid].close();
        delete state.peerConnections[sid];
      });
      return;
    }
    try {
      var stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: "user" },
        audio: true,
      });
      state.teacherStream = stream;
      dom.teacherVideo.srcObject = stream;
      dom.teacherVideo.play().catch(function () {});
      dom.cameraToggle.textContent = "关闭摄像头";
      dom.cameraBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg> 摄像头';
      sendAction("teacher:video_toggle", { active: true });
      Object.keys(state.students).forEach(function (sid) { createPeerConnection(sid); });
      showToast("摄像头已开启，正在推流...");
    } catch (e) {
      showToast("无法打开摄像头: " + e.message);
    }
  }

  function createPeerConnection(sid) {
    if (!state.teacherStream) return;
    if (state.peerConnections[sid]) {
      state.peerConnections[sid].close();
      delete state.peerConnections[sid];
    }
    var pc = new RTCPeerConnection({
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
      ],
    });
    state.teacherStream.getTracks().forEach(function (track) { pc.addTrack(track, state.teacherStream); });
    pc.onicecandidate = function (event) {
      if (event.candidate && state.roomId) {
        sendAction("signal:ice", { target_sid: sid, candidate: event.candidate });
      }
    };
    pc.onconnectionstatechange = function () {
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        if (state.peerConnections[sid]) delete state.peerConnections[sid];
      }
    };
    pc.createOffer()
      .then(function (offer) { return pc.setLocalDescription(offer); })
      .then(function () {
        sendAction("signal:offer", { target_sid: sid, offer: pc.localDescription });
      })
      .catch(function (e) { console.error("createOffer error", e); });
    state.peerConnections[sid] = pc;
  }

  // ── UI ──

  function setupSidebar() {
    dom.toggleSidebarBtn.addEventListener("click", function () {
      dom.liveSidebar.classList.toggle("open");
      dom.sidebarBackdrop.classList.toggle("open");
    });
    dom.sidebarBackdrop.addEventListener("click", function () {
      dom.liveSidebar.classList.remove("open");
      dom.sidebarBackdrop.classList.remove("open");
    });
    $$(".sidebar-tab").forEach(function (tab) {
      tab.addEventListener("click", function () {
        $$(".sidebar-tab").forEach(function (t) { t.classList.remove("active"); });
        $$(".sidebar-panel").forEach(function (p) { p.classList.remove("active"); });
        tab.classList.add("active");
        var target = document.getElementById(tab.dataset.tab + "Panel");
        if (target) target.classList.add("active");
      });
    });
  }

  function setupClipboard() {
    dom.roomBadge.addEventListener("click", function () {
      if (state.roomId) {
        navigator.clipboard.writeText(state.roomId)
          .then(function () { showToast("已复制房间号: " + state.roomId); })
          .catch(function () { showToast("房间号: " + state.roomId); });
      }
    });
    dom.preBroadcastCode.addEventListener("click", function () {
      if (state.roomId) {
        navigator.clipboard.writeText(state.roomId)
          .then(function () { showToast("已复制房间号: " + state.roomId); })
          .catch(function () { showToast("房间号: " + state.roomId); });
      }
    });
  }

  function setupToolbar() {
    $$(".color-swatch").forEach(function (sw) {
      sw.addEventListener("click", function () {
        $$(".color-swatch").forEach(function (s) { s.classList.remove("active"); });
        sw.classList.add("active");
        state.currentColor = sw.dataset.color;
        state.isEraser = false;
        dom.eraserBtn.classList.remove("active");
      });
    });
    $$(".size-dot").forEach(function (dot) {
      dot.addEventListener("click", function () {
        $$(".size-dot").forEach(function (d) { d.classList.remove("active"); });
        dot.classList.add("active");
        state.currentSize = parseInt(dot.dataset.size);
      });
    });
    dom.eraserBtn.addEventListener("click", function () {
      state.isEraser = !state.isEraser;
      dom.eraserBtn.classList.toggle("active");
    });
    dom.undoBtn.addEventListener("click", undoStroke);
    dom.clearBtn.addEventListener("click", function () {
      if (state.strokes.length === 0 || !state.isLive) return;
      if (confirm("确定要清空白板吗?")) clearBoard();
    });
    document.addEventListener("keydown", function (e) {
      if ((e.key === "z" || e.key === "Z") && (e.ctrlKey || e.metaKey)) { e.preventDefault(); undoStroke(); }
      if (e.key === "e" || e.key === "E") { state.isEraser = !state.isEraser; dom.eraserBtn.classList.toggle("active"); }
    });
  }

  function setupResize() {
    var timer = null;
    window.addEventListener("resize", function () {
      clearTimeout(timer);
      timer = setTimeout(function () { initCanvas(); }, 200);
    });
  }

  function endLive() {
    if (!confirm("确定要结束直播吗? 所有学生将被断开。")) return;
    if (state.teacherStream) state.teacherStream.getTracks().forEach(function (t) { t.stop(); });
    Object.keys(state.peerConnections).forEach(function (sid) { state.peerConnections[sid].close(); });
    if (state.source) state.source.close();
    location.reload();
  }

  // ── 初始化 ──

  function init() {
    cacheDom();

    dom.createRoomBtn.addEventListener("click", createRoom);

    dom.startBroadcastBtn.addEventListener("click", startBroadcast);

    dom.teacherChatSend.addEventListener("click", sendChatMessage);
    dom.teacherChatInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChatMessage(); }
    });

    dom.cameraToggle.addEventListener("click", function () { toggleCamera(); });
    dom.cameraBtn.addEventListener("click", function () { toggleCamera(); });
    dom.endLiveBtn.addEventListener("click", endLive);

    var canvas = dom.canvas;
    canvas.addEventListener("mousedown", onPointerDown);
    canvas.addEventListener("mousemove", onPointerMove);
    canvas.addEventListener("mouseup", onPointerUp);
    canvas.addEventListener("mouseleave", onPointerUp);
    canvas.addEventListener("touchstart", onPointerDown, { passive: false });
    canvas.addEventListener("touchmove", onPointerMove, { passive: false });
    canvas.addEventListener("touchend", onPointerUp, { passive: false });

    setupSidebar();
    setupToolbar();
    setupClipboard();
    setupResize();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
