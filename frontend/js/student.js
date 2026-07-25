/**
 * 直播授课系统 · 学生看课端
 * 使用 SSE + HTTP POST 进行实时通信
 */
(function () {
  "use strict";

  var state = {
    roomId: null,
    sid: null,
    source: null,
    name: "",
    strokes: [],
    pc: null,
    teacherSid: null,
    teacherVideoActive: false,
  };

  var $ = function (s, p) { return (p || document).querySelector(s); };
  var $$ = function (s, p) {
    return Array.prototype.slice.call((p || document).querySelectorAll(s));
  };

  var dom = {};

  function cacheDom() {
    dom.joinScreen = $("#joinScreen");
    dom.liveRoom = $("#liveRoom");
    dom.roomCodeInput = $("#roomCodeInput");
    dom.studentNameInput = $("#studentNameInput");
    dom.joinRoomBtn = $("#joinRoomBtn");
    dom.joinError = $("#joinError");
    dom.roomBadge = $("#roomBadge");
    dom.liveStatusDot = $("#liveStatusDot");
    dom.liveStatusText = $("#liveStatusText");
    dom.studentCountNum = $("#studentCountNum");
    dom.boardContainer = $("#boardContainer");
    dom.canvas = $("#boardCanvas");
    dom.ctx = dom.canvas.getContext("2d");
    dom.chatMessages = $("#chatMessages");
    dom.studentChatInput = $("#studentChatInput");
    dom.studentChatSend = $("#studentChatSend");
    dom.teacherVideo = $("#teacherVideo");
    dom.videoOverlay = $("#videoOverlay");
    dom.leaveBtn = $("#leaveBtn");
    dom.toast = $("#liveToast");
  }

  var toastTimer = null;
  function showToast(msg, duration) {
    duration = duration || 2000;
    dom.toast.textContent = msg;
    dom.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { dom.toast.classList.remove("show"); }, duration);
  }

  function escHtml(t) {
    var d = document.createElement("div");
    d.textContent = t;
    return d.innerHTML;
  }

  function now() {
    return new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  }

  // ── API ──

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

  function connectSSE(roomId, sid, name) {
    var url = "/api/live/stream?room_id=" + encodeURIComponent(roomId)
      + "&sid=" + encodeURIComponent(sid)
      + "&name=" + encodeURIComponent(name)
      + "&is_teacher=0";

    state.source = new EventSource(url);

    state.source.addEventListener("board:stroke", function (e) {
      try {
        var d = JSON.parse(e.data);
        if (d.stroke) {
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
        dom.studentCountNum.textContent = d.count;
        if (d.sid !== state.sid) {
          addChatMessage({ name: "系统", message: d.name + " 加入了课堂", is_teacher: false, time: now() });
        }
      } catch (err) {}
    });

    state.source.addEventListener("student:left", function (e) {
      try {
        var d = JSON.parse(e.data);
        dom.studentCountNum.textContent = d.count;
        if (d.name) {
          addChatMessage({ name: "系统", message: d.name + " 离开了课堂", is_teacher: false, time: now() });
        }
      } catch (err) {}
    });

    state.source.addEventListener("teacher:video_state", function (e) {
      try {
        var d = JSON.parse(e.data);
        state.teacherVideoActive = d.active;
        if (!d.active) {
          dom.teacherVideo.srcObject = null;
          dom.videoOverlay.style.display = "flex";
        } else {
          dom.videoOverlay.style.display = "none";
        }
      } catch (err) {}
    });

    // WebRTC 信令
    state.source.addEventListener("signal:offer", function (e) {
      try {
        var d = JSON.parse(e.data);
        state.teacherSid = d.from_sid;
        handleOffer(d.offer);
      } catch (err) {}
    });

    state.source.addEventListener("signal:ice", function (e) {
      try {
        var d = JSON.parse(e.data);
        if (state.pc && d.candidate) {
          state.pc.addIceCandidate(new RTCIceCandidate(d.candidate)).catch(function () {});
        }
      } catch (err) {}
    });

    state.source.onopen = function () {
      dom.liveStatusDot.className = "live-status-dot";
      dom.liveStatusText.textContent = "已加入";

      // 连接后请求白板状态和视频状态
      setTimeout(function () {
        sendAction("board:get_state", {});
        sendAction("student:list", {});
      }, 500);
    };

    state.source.onerror = function () {
      dom.liveStatusDot.className = "live-status-dot offline";
    };

    // 老师断开时
    state.source.addEventListener("teacher_disconnected", function () {
      showToast("老师已结束直播", 3000);
      dom.liveStatusText.textContent = "直播已结束";
      dom.liveStatusDot.className = "live-status-dot offline";
    });
  }

  // ── WebRTC ──

  async function handleOffer(offer) {
    if (state.pc) state.pc.close();
    state.pc = new RTCPeerConnection({
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
      ],
    });

    state.pc.ontrack = function (event) {
      if (event.streams && event.streams[0]) {
        dom.teacherVideo.srcObject = event.streams[0];
        dom.videoOverlay.style.display = "none";
        dom.teacherVideo.play().catch(function () {});
      }
    };

    state.pc.onicecandidate = function (event) {
      if (event.candidate && state.roomId && state.teacherSid) {
        sendAction("signal:ice", { target_sid: state.teacherSid, candidate: event.candidate });
      }
    };

    try {
      await state.pc.setRemoteDescription(new RTCSessionDescription(offer));
      var answer = await state.pc.createAnswer();
      await state.pc.setLocalDescription(answer);
      sendAction("signal:answer", { target_sid: state.teacherSid, answer: state.pc.localDescription });
    } catch (e) {
      console.error("WebRTC handleOffer error:", e);
    }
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

  function setupResize() {
    var timer = null;
    window.addEventListener("resize", function () {
      clearTimeout(timer);
      timer = setTimeout(function () { initCanvas(); }, 200);
    });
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
      (data.is_teacher ? "\uD83D\uDC68\u200D\uD83C\uDFEB " : "") + escHtml(data.name) +
      "</span>" +
      '<span class="chat-msg-time">' + (data.time || "") + "</span>" +
      "</div>" +
      '<div class="chat-msg-body">' + escHtml(data.message) + "</div>";
    dom.chatMessages.appendChild(div);
    dom.chatMessages.scrollTop = dom.chatMessages.scrollHeight;
  }

  function sendChatMessage() {
    var text = dom.studentChatInput.value.trim();
    if (!text || !state.roomId) return;
    sendAction("chat:send", { message: text });
    dom.studentChatInput.value = "";
  }

  // ── 加入流程 ──

  function joinRoom() {
    var code = dom.roomCodeInput.value.trim().toUpperCase();
    var name = dom.studentNameInput.value.trim();
    if (code.length < 4) {
      dom.joinError.textContent = "房间号至少4位";
      dom.joinError.classList.add("show");
      return;
    }
    if (!name) {
      dom.joinError.textContent = "请输入昵称";
      dom.joinError.classList.add("show");
      return;
    }

    state.name = name;
    state.sid = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    state.roomId = code;

    dom.joinRoomBtn.disabled = true;
    dom.joinRoomBtn.textContent = "加入中...";

    // 先验证房间存在
    fetch("/api/live/join_room", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ room_id: code, name: name }),
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data.error) {
          dom.joinError.textContent = data.error;
          dom.joinError.classList.add("show");
          dom.joinRoomBtn.disabled = false;
          dom.joinRoomBtn.textContent = "加入课堂";
          return;
        }
        // 加入成功
        dom.joinScreen.style.display = "none";
        dom.liveRoom.style.display = "flex";
        dom.roomBadge.textContent = "\uD83D\uDCFA " + data.room_id;
        initCanvas();
        connectSSE(code, state.sid, name);
      })
      .catch(function () {
        dom.joinError.textContent = "服务器连接失败";
        dom.joinError.classList.add("show");
        dom.joinRoomBtn.disabled = false;
        dom.joinRoomBtn.textContent = "加入课堂";
      });
  }

  // ── 初始化 ──

  function init() {
    cacheDom();

    dom.roomCodeInput.addEventListener("input", function () {
      dom.roomCodeInput.value = dom.roomCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
      dom.joinError.classList.remove("show");
      dom.joinRoomBtn.disabled = !(dom.roomCodeInput.value.length >= 4 && dom.studentNameInput.value.trim());
    });

    dom.studentNameInput.addEventListener("input", function () {
      dom.joinError.classList.remove("show");
      dom.joinRoomBtn.disabled = !(dom.roomCodeInput.value.length >= 4 && dom.studentNameInput.value.trim());
    });

    dom.joinRoomBtn.addEventListener("click", joinRoom);

    dom.roomCodeInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !dom.joinRoomBtn.disabled) dom.joinRoomBtn.click();
    });
    dom.studentNameInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !dom.joinRoomBtn.disabled) dom.joinRoomBtn.click();
    });

    dom.leaveBtn.addEventListener("click", function () {
      if (confirm("确定要退出课堂吗?")) {
        if (state.pc) state.pc.close();
        if (state.source) state.source.close();
        location.reload();
      }
    });

    dom.studentChatSend.addEventListener("click", sendChatMessage);
    dom.studentChatInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChatMessage(); }
    });

    initCanvas();
    setupResize();

    // URL 参数
    var params = new URLSearchParams(window.location.search);
    var roomFromUrl = params.get("room");
    if (roomFromUrl) dom.roomCodeInput.value = roomFromUrl.toUpperCase();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
