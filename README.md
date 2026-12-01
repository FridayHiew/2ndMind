# KnowledgeBot — 4-Bot Telegram AI Workspace & PostgreSQL Knowledge System

KnowledgeBot 是一套支持 **Web 工作台 + 4 个 Telegram Bot 协同 + PostgreSQL 持久化** 的个人与工作智能中枢。

---

## 🤖 4 个 Telegram Bot 分工架构

| Bot 编号 | 环境变量名 | 定位与核心职责 |
| :--- | :--- | :--- |
| **Bot #1 (知识库)** | `TELEGRAM_BOT_TOKEN` | 知识库问答、`/note` 记笔记、网页 URL 自动抓取总结、上传 `<15MB` 文档/图片解析建索引 |
| **Bot #2 (个人提醒)** | `TELEGRAM_REMINDER_BOT_TOKEN` | 个人日程闹钟（提前5分钟响铃 + 5分钟x3次未回应自动追呼）、`1/2/3/0` 快捷查看、Snooze 延后 |
| **Bot #3 (工作项目)** | `TELEGRAM_PROJECT_BOT_TOKEN` | 以 Project 为管理的工作 To-Do（如 `"b2c 查看 themepark 问题"` 自动建项目分配 ID）、`/1` 单项查询、`/0` 全部项目分条发送、早 `08:00` 自动汇总 |
| **Bot #4 (自由对话 Agent)** | `TELEGRAM_AGENT_BOT_TOKEN` | **全能自由对话参谋**：拥有多轮上下文记忆（`agent_messages`），按需跨库读取笔记/项目/日程与你探讨，**每次写入 DB 前先生成待确认提案（`agent_pending_actions`），获你同意后才正式落库** |

---

## 🗄️ PostgreSQL 数据库表结构（自动初始化）

启动服务时，`/server/pgSync.ts` 会自动检测并创建以下 PostgreSQL 表（无需手动执行 SQL）：
- `users`：管理员与账户配置
- `indexed_notes`：知识库笔记与附件元数据
- `chat_threads` & `chat_messages`：Web 端知识库问答会话记录
- `telegram_links`：Telegram Chat ID 绑定关系（一次 `/link` 绑定，4 个 Bot 全部互通）
- `reminders` & `reminder_settings`：个人日程闹钟与每日汇总时间设置
- `work_projects` & `project_tasks`：工作项目（`#1`, `#2`...）与项目待办（`#1-1`, `#1-2`...）
- `agent_messages`：**[新增]** Bot #4 自由对话 Agent 的多轮上下文记忆表
- `agent_pending_actions`：**[新增]** Bot #4 准备写入数据库前的待确认提案队列（点击 `[✅ 确认存入 DB]` 或回复 `确认`/`同意` 后才真正写入目标表）

---

## 🚀 如何上传到 GitHub 并发布到家里本地服务器

### 1. 首次推送到 GitHub
项目已配置好安全的 `.gitignore`（会自动忽略 `.env`、`data/` 本地数据库、上传附件以及密钥文件）：

```bash
git init
git add .
git commit -m "feat: add 4th free-chat AI agent bot with DB consent gate and PostgreSQL sync"
git branch -M main
git remote add origin https://github.com/你的用户名/你的仓库名.git
git push -u origin main
```

### 2. 在家里 Linux 服务器（Ubuntu / Fedora）拉取并配置 `.env`

```bash
git clone https://github.com/你的用户名/你的仓库名.git
cd 你的仓库名
cp .env.example .env
nano .env
```

在 `.env` 中填入你的配置：

```env
GEMINI_API_KEY="你的_GEMINI_API_KEY"
APP_URL="http://localhost:3000"
DATABASE_URL="postgresql://用户名:密码@127.0.0.1:5432/你的数据库名"

TELEGRAM_BOT_TOKEN="第1个Bot_Token_知识库"
TELEGRAM_REMINDER_BOT_TOKEN="第2个Bot_Token_个人闹钟"
TELEGRAM_PROJECT_BOT_TOKEN="第3个Bot_Token_工作Project待办"
TELEGRAM_AGENT_BOT_TOKEN="第4个Bot_Token_自由对话Agent"
```

### 3. 安装依赖、构建并启动服务

```bash
npm install
npm run build

# 方式 A：直接运行生产服务
npm run start

# 方式 B：使用 PM2 后台常驻运行（推荐）
pm2 start "npm run start" --name knowledgebot
pm2 save
```

### 4. 后续更新发布流程
以后在电脑上修改代码并 `git push` 后，在家里服务器只需执行：

```bash
git pull
npm install
npm run build
pm2 restart knowledgebot
```
