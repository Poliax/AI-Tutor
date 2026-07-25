"""
直播授课系统 - SSE (Server-Sent Events) 实时通信
无需 WebSocket/Socket.IO，纯 HTTP 流推送
"""
import uuid
import json
import time
import queue
import threading
from flask import Response, stream_with_context, jsonify, request


rooms = {}
_rooms_lock = threading.Lock()


def _new_sid():
    return uuid.uuid4().hex[:12]


def create_room(name="老师"):
    room_id = uuid.uuid4().hex[:6].upper()
    with _rooms_lock:
        rooms[room_id] = {
            "teacher_sid": None,
            "teacher_name": name,
            "teacher_video_active": False,
            "students": {},
            "board_strokes": [],
            "created_at": time.time(),
        }
    return room_id


def get_room(room_id):
    with _rooms_lock:
        return rooms.get(room_id)


def room_exists(room_id):
    with _rooms_lock:
        return room_id in rooms


def delete_room(room_id):
    with _rooms_lock:
        rooms.pop(room_id, None)


def get_room_count():
    with _rooms_lock:
        return len(rooms)


def register_client(room_id, sid, name, is_teacher=False):
    q = queue.Queue()
    with _rooms_lock:
        room = rooms.get(room_id)
        if not room:
            return None
        if is_teacher:
            room["teacher_sid"] = sid
        room["students"][sid] = {"name": name, "queue": q, "is_teacher": is_teacher}
    return q


def unregister_client(room_id, sid):
    with _rooms_lock:
        room = rooms.get(room_id)
        if room:
            room["students"].pop(sid, None)
            if room.get("teacher_sid") == sid:
                room["teacher_sid"] = None


def get_student_list(room_id):
    with _rooms_lock:
        room = rooms.get(room_id)
        if not room:
            return []
        return [
            {"sid": s, "name": info["name"], "is_teacher": info.get("is_teacher", False)}
            for s, info in room["students"].items()
        ]


def get_teacher_sid(room_id):
    with _rooms_lock:
        room = rooms.get(room_id)
        return room["teacher_sid"] if room else None


def _push_to(room_id, target_sid, event, data):
    with _rooms_lock:
        room = rooms.get(room_id)
        if not room:
            return
        client = room["students"].get(target_sid)
        if client:
            try:
                client["queue"].put_nowait({"event": event, "data": data})
            except queue.Full:
                pass


def broadcast(room_id, event, data, exclude_sid=None):
    with _rooms_lock:
        room = rooms.get(room_id)
        if not room:
            return
        for sid, client in list(room["students"].items()):
            if sid == exclude_sid:
                continue
            try:
                client["queue"].put_nowait({"event": event, "data": data})
            except queue.Full:
                pass


def add_stroke(room_id, stroke):
    with _rooms_lock:
        room = rooms.get(room_id)
        if room:
            room["board_strokes"].append(stroke)


def clear_board(room_id):
    with _rooms_lock:
        room = rooms.get(room_id)
        if room:
            room["board_strokes"] = []


def undo_stroke(room_id):
    with _rooms_lock:
        room = rooms.get(room_id)
        if room and room["board_strokes"]:
            room["board_strokes"].pop()


def get_board_state(room_id):
    with _rooms_lock:
        room = rooms.get(room_id)
        if room:
            return {"strokes": room["board_strokes"], "video_active": room.get("teacher_video_active", False)}
    return {"strokes": [], "video_active": False}


def set_video_active(room_id, active):
    with _rooms_lock:
        room = rooms.get(room_id)
        if room:
            room["teacher_video_active"] = active


def sse_stream(room_id, sid, name, is_teacher):
    q = register_client(room_id, sid, name, is_teacher)
    if q is not None:
        broadcast(room_id, "student:joined", {"sid": sid, "name": name, "count": len(rooms.get(room_id, {}).get("students", {}))}, exclude_sid=sid)

    if q is None:
        return jsonify({"error": "房间不存在"}), 404
    def generate():
        try:
            while True:
                try:
                    msg = q.get(timeout=30)
                    yield "event: " + msg["event"] + "\ndata: " + json.dumps(msg["data"], ensure_ascii=False) + "\n\n"
                except queue.Empty:
                    yield ": keepalive\n\n"
        except GeneratorExit:
            pass
        finally:
            broadcast(room_id, "student:left", {"sid": sid, "name": name, "count": len(rooms.get(room_id, {}).get("students", {}))}, exclude_sid=sid)
            unregister_client(room_id, sid)
    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )