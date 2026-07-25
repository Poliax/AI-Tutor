FROM python:3.11-slim

WORKDIR /app

# 安装系统依赖
RUN apt-get update && apt-get install -y --no-install-recommends \
    fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

# 安装 Python 依赖
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# 复制项目代码
COPY . .

# 生产环境配置
ENV FLASK_DEBUG=false
ENV PYTHONUNBUFFERED=1

# 暴露端口
EXPOSE 5001

# 启动命令
CMD ["./start.sh"]
