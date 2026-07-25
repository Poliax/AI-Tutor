#!/usr/bin/env python3
"""专升本高等数学 · AI 答疑老师 + 直播授课系统 - 启动入口"""

import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from backend.app import app
from backend.config import Config

if __name__ == "__main__":
    print(f"""
╔═══════════════════════════════════════════╗
║  专升本高数 · AI 答疑 + 直播授课系统        ║
║                                           ║
║  AI 答疑:  http://localhost:{Config.FLASK_PORT}    ║
║  老师直播: http://localhost:{Config.FLASK_PORT}/live/teacher  ║
║  学生看课: http://localhost:{Config.FLASK_PORT}/live/student  ║
║                                           ║
╚═══════════════════════════════════════════╝
""")
    app.run(threaded=True,
        host="0.0.0.0",
        port=Config.FLASK_PORT,
        debug=Config.FLASK_DEBUG,
    )
