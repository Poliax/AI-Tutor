# 部署指南 — 专升本高等数学 AI 答疑老师

## 方式一：Docker 部署（推荐）

### 1. 服务器准备
买一台云服务器（推荐 2核2G 以上）：
- **阿里云** / **腾讯云** 轻量应用服务器
- 系统：Ubuntu 22.04 或 CentOS 7+
- 安全组开放 **5001 端口**

### 2. 安装 Docker
```bash
curl -fsSL https://get.docker.com | bash
```

### 3. 部署
```bash
# 登录服务器后执行：
git clone https://github.com/你的用户名/AI-edu.git
cd AI-edu

# 配置 API Key
cp .env.example .env
vi .env   # 填入 DEEPSEEK_API_KEY

# 构建并启动
docker build -t math-tutor .
docker run -d \
  --name math-tutor \
  -p 5001:5001 \
  -v $(pwd)/.env:/app/.env \
  --restart unless-stopped \
  math-tutor
```

### 4. 验证
浏览器访问：`http://你的服务器IP:5001`

---

## 方式二：直接部署（不使用 Docker）

```bash
# 安装 Python 3.11+
apt install python3 python3-pip

# 克隆项目
git clone https://github.com/你的用户名/AI-edu.git
cd AI-edu

# 安装依赖
pip3 install -r requirements.txt

# 配置
cp .env.example .env
vi .env

# 启动
bash start.sh
```

---

## 配置说明

### 环境变量 (.env)
| 变量 | 说明 | 必填 |
|------|------|------|
| `DEEPSEEK_API_KEY` | DeepSeek API 密钥 | 是 |
| `DEEPSEEK_BASE_URL` | API 地址（默认 https://api.deepseek.com） | 否 |
| `DEEPSEEK_MODEL` | 模型名（默认 deepseek-v4-pro） | 否 |
| `FLASK_PORT` | 监听端口（默认 5001） | 否 |

### 添加新省份
在 `backend/syllabuses/` 下新建 JSON 文件即可，无需修改代码。

---

## Nginx 反向代理（可选）
如果有自己的域名，可以用 Nginx 做反向代理：

```nginx
server {
    listen 80;
    server_name your-domain.com;

    location / {
        proxy_pass http://127.0.0.1:5001;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_buffering off;  # 必须，用于流式 SSE
    }
}
```

然后用 certbot 加 HTTPS。
---

## 文件结构说明
```
AI-edu/
├── backend/
│   ├── app.py              # Flask 服务器
│   ├── ai_tutor.py         # AI 对话逻辑
│   ├── config.py           # 通用配置
│   ├── live.py             # 直播授课 SSE
│   ├── provinces_data.py   # 省份数据（自动生成）
│   ├── levels_data.py      # 层级数据（自动生成）
│   └── syllabuses/         # 省份考纲 JSON
│       ├── shandong.json
│       └── zhejiang.json
├── frontend/
│   ├── index.html          # 主页面
│   ├── css/style.css
│   └── js/app.js
├── Dockerfile
├── docker-compose.yml
├── start.sh                # 生产启动脚本
├── run.py                  # 开发启动脚本
└── .env.example
```
