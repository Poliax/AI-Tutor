import uuid
import json
import time
from flask import Flask, request, jsonify, Response, stream_with_context, send_from_directory
from flask_cors import CORS
from .config import Config
from .ai_tutor import AITutor
from . import live
from .levels_data import LEVELS
from .provinces_data import PROVINCES, PROVINCE_IDS

app = Flask(__name__, static_folder="../frontend", static_url_path="")
app.secret_key = Config.FLASK_SECRET_KEY
CORS(app)

tutor = AITutor()


@app.route("/")
def index():
    return send_from_directory("../frontend", "index.html")


@app.route("/api/chat", methods=["POST"])
def chat():
    """发送高数问题并获取 AI 回复（流式 SSE）"""
    data = request.get_json()
    if not data:
        return jsonify({"error": "请求数据为空"}), 400

    message = data.get("message", "").strip()
    session_id = data.get("session_id", "")

    if not message:
        return jsonify({"error": "消息不能为空"}), 400

    if not session_id or session_id not in tutor.sessions:
        session_id = str(uuid.uuid4())

    def generate():
        yield f"data: {json.dumps({'session_id': session_id, 'type': 'start'}, ensure_ascii=False)}\n\n"
        full_response = ""
        for chunk in tutor.chat(session_id, message):
            full_response += chunk
            yield f"data: {json.dumps({'content': chunk, 'type': 'chunk'}, ensure_ascii=False)}\n\n"
        yield f"data: {json.dumps({'type': 'done'}, ensure_ascii=False)}\n\n"

    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@app.route("/api/reset", methods=["POST"])
def reset_session():
    data = request.get_json()
    session_id = data.get("session_id", "")

    if session_id and session_id in tutor.sessions:
        tutor.reset_session(session_id)
        return jsonify({"status": "ok", "message": "对话已重置"})

    return jsonify({"error": "会话不存在"}), 404


# ════════════════════════════════════════════
# 直播授课 - SSE 实时通信
# ════════════════════════════════════════════

@app.route("/live/teacher")
def live_teacher():
    return send_from_directory("../frontend", "teacher.html")


@app.route("/live/student")
def live_student():
    return send_from_directory("../frontend", "student.html")


@app.route("/live/info")
def live_info():
    return jsonify({"active_rooms": live.get_room_count()})


@app.route("/api/live/create_room", methods=["POST"])
def api_create_room():
    """老师创建直播间"""
    room_id = live.create_room()
    return jsonify({"room_id": room_id})


@app.route("/api/live/join_room", methods=["POST"])
def api_join_room():
    """学生加入房间（先获取 sid 和 event queue）"""
    data = request.get_json()
    room_id = data.get("room_id", "").upper().strip()
    name = data.get("name", "").strip() or "学生"

    if not live.room_exists(room_id):
        return jsonify({"error": "房间不存在或已结束"}), 404

    return jsonify({"room_id": room_id, "name": name})


@app.route("/api/live/stream")
def api_live_stream():
    """SSE 事件流 - 客户端注册并持续接收事件"""
    room_id = request.args.get("room_id", "").upper().strip()
    sid = request.args.get("sid", "")
    name = request.args.get("name", "学生")
    is_teacher = request.args.get("is_teacher", "0") == "1"

    if not room_id or not sid:
        return jsonify({"error": "缺少参数"}), 400

    if not live.room_exists(room_id):
        return jsonify({"error": "房间不存在"}), 404

    return live.sse_stream(room_id, sid, name, is_teacher)


@app.route("/api/live/send", methods=["POST"])
def api_live_send():
    """客户端发送动作（画画、聊天、信令等）"""
    data = request.get_json()
    if not data:
        return jsonify({"error": "空数据"}), 400

    room_id = data.get("room_id", "").upper().strip()
    sender_sid = data.get("sid", "")
    action = data.get("action", "")
    payload = data.get("payload", {})

    if not room_id or not action:
        return jsonify({"error": "缺少参数"}), 400

    room = live.get_room(room_id)
    if not room:
        return jsonify({"error": "房间不存在"}), 404

    # 查找发送者信息
    sender_info = room["students"].get(sender_sid, {})
    sender_name = sender_info.get("name", "未知")
    is_teacher = sender_info.get("is_teacher", False)

    if action == "board:stroke":
        stroke = payload.get("stroke")
        if stroke:
            live.add_stroke(room_id, stroke)
            live.broadcast(room_id, "board:stroke",
                           {"stroke": stroke, "sid": sender_sid},
                           exclude_sid=sender_sid)

    elif action == "board:undo":
        live.undo_stroke(room_id)
        live.broadcast(room_id, "board:undo", {},
                       exclude_sid=sender_sid)

    elif action == "board:clear":
        live.clear_board(room_id)
        live.broadcast(room_id, "board:clear", {},
                       exclude_sid=sender_sid)

    elif action == "board:get_state":
        state = live.get_board_state(room_id)
        live._push_to(room_id, sender_sid, "board:state", state)

    elif action == "chat:send":
        msg = payload.get("message", "").strip()
        if msg:
            live.broadcast(room_id, "chat:message", {
                "message": msg,
                "name": sender_name,
                "is_teacher": is_teacher,
                "time": time.strftime("%H:%M"),
            })

    elif action == "teacher:video_toggle":
        active = payload.get("active", False)
        live.set_video_active(room_id, active)
        live.broadcast(room_id, "teacher:video_state",
                       {"active": active},
                       exclude_sid=sender_sid)

    elif action == "signal:offer":
        target_sid = payload.get("target_sid")
        offer = payload.get("offer")
        if target_sid and offer:
            live._push_to(room_id, target_sid, "signal:offer", {
                "offer": offer,
                "from_sid": sender_sid,
            })

    elif action == "signal:answer":
        target_sid = payload.get("target_sid")
        answer = payload.get("answer")
        if target_sid and answer:
            live._push_to(room_id, target_sid, "signal:answer", {
                "answer": answer,
                "from_sid": sender_sid,
            })

    elif action == "signal:ice":
        target_sid = payload.get("target_sid")
        candidate = payload.get("candidate")
        if target_sid and candidate:
            live._push_to(room_id, target_sid, "signal:ice", {
                "candidate": candidate,
                "from_sid": sender_sid,
            })

    elif action == "student:list":
        students = live.get_student_list(room_id)
        live._push_to(room_id, sender_sid, "student:list", {
            "students": students,
            "count": len(students),
        })

    return jsonify({"status": "ok"})


@app.route("/api/live/broadcast_test", methods=["POST"])
def api_broadcast_test():
    """测试：手动触发广播"""
    data = request.get_json()
    room_id = data.get("room_id", "").upper().strip()
    if room_id:
        live.broadcast(room_id, "test", {"msg": "广播测试"})
        return jsonify({"status": "ok"})
    return jsonify({"error": "no room"}), 400


@app.route("/api/provinces")
def get_provinces():
    """获取支持的省份列表"""
    result = []
    seen = set()
    for l in LEVELS:
        if l["province_id"] not in seen:
            seen.add(l["province_id"])
            result.append({
                "id": l["province_id"],
                "name": l["province_name"],
                "hasLevels": True,
                "totalScore": 100,
            })
    for pid in PROVINCE_IDS:
        if pid not in seen:
            prov = PROVINCES[pid]
            result.append({
                "id": pid,
                "name": prov["name"],
                "hasLevels": False,
                "fullName": prov.get("fullName", prov["name"]),
                "totalScore": prov.get("exam", {}).get("totalScore", ""),
                "chapters": [{"id": c["id"], "name": c["name"]} for c in prov.get("chapters", [])],
                "features": prov.get("features", []),
            })
    return jsonify({"provinces": result})


@app.route("/api/levels/<province_id>")
def get_province_levels(province_id):
    """获取省份的层级列表（如山东Ⅰ/Ⅱ/Ⅲ）"""
    levels = [l for l in LEVELS if l["province_id"] == province_id]
    return jsonify({
        "levels": [{
            "id": l["id"],
            "name": l["level_name"],
            "display": l["display"],
            "chapters": [{"id": c["id"], "name": c["name"]} for c in l["chapters"]],
            "exam": l["exam"],
            "features": l.get("features", []),
        } for l in levels]
    })

@app.route("/api/syllabus")
def get_syllabus():
    """返回考纲结构化数据"""
    return jsonify({
        "name": "专升本高等数学",
        "syllabus": Config.SYLLABUS,
    })


if __name__ == "__main__":
    import sys
    import os
    sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
    app.run(
        host="0.0.0.0",
        port=Config.FLASK_PORT,
        debug=Config.FLASK_DEBUG,
    )
