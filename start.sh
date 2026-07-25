#!/bin/bash
# 生产环境启动脚本

cd "$(dirname "$0")"

# 如果 .env 存在就加载
if [ -f .env ]; then
    set -a
    source .env
    set +a
fi

# 如果没有 API Key 则报错
if [ -z "$DEEPSEEK_API_KEY" ] || [ "$DEEPSEEK_API_KEY" = "sk-your-deepseek-api-key-here" ]; then
    echo "ERROR: 请在 .env 中配置 DEEPSEEK_API_KEY"
    exit 1
fi

echo "=== 专升本高等数学 AI 答疑老师 ==="
echo "启动中..."

exec gunicorn \
    --bind 0.0.0.0:5001 \
    --workers 2 \
    --threads 4 \
    --timeout 120 \
    --access-logfile - \
    --error-logfile - \
    "backend.app:app"
