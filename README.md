<div align="center">

<img src="https://deplaoapp.com/assets/icon-CuJ0M91u.png" alt="Deplao" width="120" />

# Deplao

**App Desktop integration Zalo personal, Facebook Page, Messenger, Whatsapp, Instagram, Telegram personal & Telegram bot**

[Website](https://deplaoapp.com/) · [Tiếng Việt](./README.vi.md)

![Version](https://img.shields.io/badge/version-26.12.7-22c55e)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Ubuntu-3b82f6)
![Electron](https://img.shields.io/badge/Electron-41-47848f?logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-18-61dafb?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22+-339933?logo=node.js&logoColor=white)
![License](https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-f59e0b)
![Stars](https://img.shields.io/github/stars/babyvibe/deplao-builder?style=social)
![Forks](https://img.shields.io/github/forks/babyvibe/deplao-builder?style=social)

</div>

<p align="center">
  <a href="#download">Download</a> &nbsp;|&nbsp;
  <a href="#features">Features</a> &nbsp;|&nbsp;
  <a href="#security">Security</a> &nbsp;|&nbsp;
  <a href="#tech-stack">Tech Stack</a> &nbsp;|&nbsp;
  <a href="#installation">Install</a> &nbsp;|&nbsp;
  <a href="#public-api">Public API</a> &nbsp;|&nbsp;
  <a href="#license">License</a> &nbsp;|&nbsp;
  <a href="#contact">Contact</a>
</p>

---

> [!NOTE]
> Deplao connects to multiple messaging platforms in one app. Most channels — Zalo, Messenger, Facebook Page, WhatsApp and Instagram — use unofficial libraries or protocols that simulate a signed-in app/web session. Only **Telegram** uses official APIs (the Bot API for bots and MTProto for user accounts). These connections power the unified inbox, multi-account login, message sync, labels, CRM, campaigns, workflows, AI replies and Public API actions. Deplao is local-first: account sessions stay on your machine and are encrypted with the OS key, as described in [Security](#security).

> [!WARNING]
> The unofficial connections are not affiliated with, endorsed by, or supported by the platforms they connect to, and those platforms can change their services at any time. Using them may trigger verification, feature restrictions, a temporary lock or a permanent account ban. Deplao and its contributors are not responsible for account restrictions, lost messages or data, missed campaigns, or any other loss. Use them only with accounts you own or are authorized to manage, comply with each platform's terms, avoid spam and bulk messaging, test with a low-value account first, and keep backups of important data. This warning applies to the unofficial channels; Telegram uses official APIs. Use at your own risk.

<a id="download"></a>

## ⬇️ Download

<table>
<tr>
<td align="center" width="50%">

<a href="https://github.com/babyvibe/deplao-builder/releases/latest/download/Deplao-Setup-26.12.7.exe">
<img src="https://img.shields.io/badge/Windows_10/11-v26.12.7-0078d4?style=for-the-badge&logo=windows&logoColor=white" alt="Download Windows" />
</a>

<big><strong>Deplao-Setup-26.12.7.exe</strong></big>

</td>
<td align="center" width="50%">

<a href="https://github.com/babyvibe/deplao-builder/releases/latest/download/Deplao-26.12.7-arm64.dmg">
<img src="https://img.shields.io/badge/macOS_M1+-v26.12.7-000000?style=for-the-badge&logo=apple&logoColor=white" alt="Download macOS Apple Silicon" />
</a>

<big><strong>Deplao-26.12.7-arm64.dmg</strong></big>

</td>
</tr>
<tr>
<td align="center" width="50%">

<a href="https://github.com/babyvibe/deplao-builder/releases/latest/download/Deplao-26.12.7.AppImage">
<img src="https://img.shields.io/badge/Ubuntu_Linux-v26.12.7-e95420?style=for-the-badge&logo=ubuntu&logoColor=white" alt="Download Ubuntu" />
</a>

<big><strong>Deplao-26.12.7.AppImage</strong></big><br>
<big>works on any distro - <code>chmod +x</code> & run</big>

</td>
<td align="center" width="50%">

<a href="https://github.com/babyvibe/deplao-builder/releases/latest/download/Deplao-26.12.7.dmg">
<img src="https://img.shields.io/badge/macOS_Intel-v26.12.7-555555?style=for-the-badge&logo=apple&logoColor=white" alt="Download macOS Intel" />
</a>

<big><strong>Deplao-26.12.7.dmg</strong></big>

</td>
</tr>
</table>

<p align="center">
<strong><a href="https://github.com/babyvibe/deplao-builder/releases">View all releases</a></strong>
</p>

<details>
<summary>Security warning on first launch (blocked by Windows / macOS / Linux)</summary>

Deplao is not code-signed (we're bootstrapped), so your OS may show a warning when opening the installer.

---

### Windows (.exe)

Windows may show **"Windows protected your PC"**:

How to proceed:
1. Click **More info**
2. Click **Run anyway**

---

### macOS (.dmg)

macOS may show **"cannot be opened because it is from an unidentified developer"**

How to proceed:

**Option 1:**
- Right-click the file → **Open**
- Click **Open** again

**Option 2 (if still blocked):**
1. Go to **System Settings → Privacy & Security**
2. Scroll down to Security
3. Click **Open Anyway**

---

### Ubuntu Linux (.AppImage)

After downloading the `.AppImage` file:

```bash
chmod +x Deplao-*.AppImage
./Deplao-*.AppImage
```

> If you get "FUSE: fuse2 not available", install `libfuse2`:
> ```bash
> sudo apt install libfuse2
> ```

Or install the `.deb` package:
```bash
sudo dpkg -i Deplao_*_amd64.deb
```

</details>

## 🚀 What is Deplao?

At a glance, Deplao is:

- **An operations hub**: multiple Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram accounts, a unified inbox, quick replies, chat history sync
- **A customer management layer**: CRM, labels, interaction history, campaigns for friends and customers who have messaged you
- **An automation layer**: workflows, AI, triggers and actions running in the background
- **A business connection layer**: POS, shipping, payments, Public API, webhooks and your own apps
- **An internal management layer**: reports, ERP, permissions, employee workspaces, cloud backups

## ✨ Highlights

- **Multi-account Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram Bot, Telegram User** - unlimited accounts, fast switching
- **Unified inbox** - merged mode consolidates conversations from multiple accounts into one view
- **Old message sync** - by time range: pull Zalo and WhatsApp chat history from your phone, and Messenger, Facebook Page, Instagram and personal Telegram history from the server
- **Facebook Page messages and comments** - in one list with your other chats: reply publicly or privately, hide comments, see which ad a customer came from
- **CRM & Campaign** - contacts, labels, internal notes, re-engagement; campaigns for friends and customers who have messaged you, with a chat-style content preview and realtime stats
- **Workflow automation** - drag-and-drop Trigger → Node → Action or chat with the AI copilot to build flows, test them in Simulation mode, run 24/7 with no code
- **AI Assistant** - reply suggestions, in-chat AI Q&A, message classification and 24/7 auto-replies
- **External integrations** - POS, shipping, payments, Google Sheets, Telegram, Email, HTTP Request... usable in chat or workflows
- **Apps & Public API** - 300+ APIs, webhooks, realtime events and your own apps running inside Deplao
- **AI Agent Connections (MCP)** - connect AI agents (Claude, ChatGPT, Cursor, VS Code, Gemini CLI, n8n...) to read chats, draft or send replies, look up customers, prices and orders, build workflows, draft campaigns and make reports in Deplao; off by default, each agent with its own permissions
- **Internet & Cloud** - a fixed Internet address through your own Cloudflare; media plus encrypted DB backup + sync on Cloudflare R2 or Google Drive (Google One), with usage and estimated cost; restore to a new machine
- **Reports & analytics** - track messages, contacts, labels, employees, campaigns, workflows, AI
- **Internal ERP** - tasks, calendars, notes and team coordination within the same system
- **Boss ↔ Employee workspaces** - connect via **LAN or the Internet**, automatic reconnects, two-way realtime sync, fine-grained permissions and per-employee performance tracking
- **Light / Dark UI** - one color system and component set, a compact navigation bar with a "Tools" group
- **Per-account proxy** - assign a dedicated proxy to each account, add / change / remove it anytime without logging in again
- **Local-first data** - prioritizes data ownership and security on the user's machine


## 🎯 Who is it for?

Deplao is a great fit for:

- Workflow automation and customer care, with campaigns for friends and customers who have messaged you
- SMEs needing multiple staff handling inboxes simultaneously
- Marketing agencies or freelancers managing multiple client accounts
- Spas, clinics, education, F&B and businesses requiring recurring customer care
- Teams wanting chat, CRM, workflow, AI and ERP in a single desktop app
- Developers who want to connect Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram to their own systems via the API, webhooks or custom apps

<a id="features"></a>

## 🧩 Core feature groups

### 1) Multi-account & unified inbox
- Log in to multiple Zalo (personal / Business), Messenger, Facebook Page (pick it from the Messenger account that manages it, no extra login), WhatsApp (QR code or pairing code), Instagram (username and password), Telegram bot and Telegram user accounts
- Visual account management dashboard; re-login Messenger, WhatsApp and Instagram in place when the session expires
- Merge multiple accounts into one unified inbox
- Accent-insensitive search by name, nickname, phone number
- Quick filters: unread, unanswered, personal or group, comments, customers from ads, mentions, notes, appointments, labels (Local / Zalo) and channel
- Sent, delivered and read marks right in the conversation list (Telegram, Messenger, Facebook Page, WhatsApp, Instagram)
- Quick actions: create groups, join a group by link, add friends, add appointments and notes
- Mark many conversations as read at once by the time of the last message (runs in the background), synced to Zalo, Telegram, Messenger, Facebook Page, WhatsApp, Instagram
- Sync old Zalo and WhatsApp messages from your phone; sync Messenger, Facebook Page, Instagram and personal Telegram history per account and time range
- Assign a dedicated proxy per account

### 2) Full-featured chat
- Send rich text, images, albums, videos, files, voice messages
- Send emoji, stickers, replies, member mentions, reactions
- Send polls, group notes, reminders, contact cards
- Calling and Video call
- Quick messages: save message templates and trigger them by keyword
- Unlimited pinned messages, Starred messages, Zalo My Documents, media and file management
- Correct forwarding for every Zalo message type, date markers while scrolling, photo gallery
- Telegram: create groups / channels and manage them (member permissions, admin rights, invite links, join requests, admin log), contacts, call log, Sticker · GIF panel synced with your account
- Telegram Bot: edit the command menu customers tap, employees reply through the bot
- Facebook Page: customer messages and post comments; public replies, private messages, reactions, hide, edit or delete comments; a window with the Page posts and every comment under them; the ad or post a customer came from
- WhatsApp: polls, locations, contact cards, view-once media, disappearing messages, edit and unsend, groups, communities and channels, voice messages with waveform
- Instagram: shared posts, reels and stories, view-once media, voice messages, message requests (accept, delete or block), group chats, edit and unsend

### 3) CRM & customer care
- Sync friends, joined groups and contact profiles
- Store phone number, gender, birthday, internal notes
- Two-way Zalo label sync and Local labels shared across accounts
- Filter contacts by multiple criteria for targeted outreach
- Send campaigns to friends and customers who have messaged you (messages, group invites) with realtime progress; chat-style content preview, send image first / text first or merge image + text
- Campaigns also run on WhatsApp, Instagram and Facebook Page (only to customers who have messaged the Page): WhatsApp numbers are checked before sending, and a campaign stops by itself if the platform asks for verification or limits the account

### 4) Workflow automation
- No-code drag-and-drop workflows with an auto-layout button
- Chat-style AI copilot to create and edit workflows from prompts (see section 7)
- Simulation mode to test runs without sending real messages
- Triggers: messages, labels, reactions, cron schedules, group events, webhooks...; filters by sender role, only when @mentioned
- Actions: send messages, images/files, find users, manage groups, mute, forward, recall...
- WhatsApp and Instagram have their own triggers and actions (send text, media, voice, reactions, typing, read marks; WhatsApp also locations, polls and group members)
- Facebook Page: start a workflow from a new message or a new comment; reply, message privately, hide comments, react; ready-made templates
- Integrations: logic, Google Sheets, AI, Telegram, Email, Notion and HTTP Request
- Execution history for easy debugging

### 5) Sales integrations
- POS: KiotViet, Haravan, Sapo, Nhanh.vn, Pancake POS
- Shipping: Ship Nhanh (ship.nhanh.vn): create shipments right in chat, compare rates across carriers (SPX Express, GHN, J&T Express, Viettel Post...) and update customers when an order changes status
- Payments: Sepay, Casso
- AI Assistant for reply suggestions and in-chat Q&A (see section 7)
- Combine into closed-loop sales and customer care workflows

### 6) Reports, ERP & employee management
- Reports: messages, contacts, campaigns, workflows, AI, employees
- Internal ERP: Tasks, Calendar, Notes; work alerts to employees via Zalo (new tasks, due soon, leave requests)
- Boss ↔ Employee model with module-level permissions; employees only see their assigned accounts
- Employees connect over LAN or the Internet, reconnect automatically, realtime sync including edits / deletes / reactions
- Track individual and team performance across time periods

### 7) AI Assistant
- Smart reply suggestions in conversations
- Ask AI questions directly in the chat window
- Create and edit workflows with Vietnamese prompts through the AI copilot — no drag-and-drop needed
- Use AI nodes in workflows to build 24/7 auto-reply chatbots
- Multi-platform AI support: OpenAI, Claude, Gemini, DeepSeek, Grok, … and local AI gateways like 9Router, OpenRouter, etc.

### 8) Apps, Public API & Webhook
- Public API v1 with more than 300 operations, API keys scoped by permission / account / IP / expiry, request log
- Realtime events and signed outgoing webhooks, a docs page + OpenAPI
- Install or write your own apps that run inside Deplao, with an SDK and CLI (see [Public API](#public-api))

<a id="mcp"></a>

### 9) AI Agent Connections (MCP)
- Open **Tools → AI Agent Connections (MCP)** with four tabs: **Connect**, **Logs**, **Settings** and **Introduction** (Introduction shows real use cases)
- Supported agents: Claude Desktop, Claude Code, ChatGPT (app and Codex CLI), Cursor, VS Code (GitHub Copilot), Gemini CLI, Antigravity, Windsurf, Cline, Zed, LM Studio, n8n and JetBrains; Deplao fills in the agent's own config file for you where it can, otherwise shows the config to copy
- What an agent can do: read, search and summarize chats and group chats on every channel and account; draft replies into the reply box or send them; reactions, mark as read and labels; look up customers and add notes; create tasks and calendar appointments
- Sales lookups, view only: prices, stock and a customer's orders in Nhanh.vn, KiotViet, Haravan, Sapo and Pancake POS, payments received in Casso and SePay; agents also open the PDF, Word and Excel files customers send
- Automation, campaigns and reports: build workflows and run the ones you made; draft campaigns where each customer can get their own message (for example from your spreadsheet); make reports such as message counts, how fast each employee replies, Ship Nhanh delivery orders and cash on delivery
- Control and safety: off by default and only on this machine (other machines on your network are opt-in); one token and one set of permissions per agent, revoked in one tap
- Send modes: **Draft**, **Ask before sending** (an approval card for each message or workflow run) or **Send now**; workflows an agent creates stay switched off and its campaigns stay drafts until you check and start them; a log of every call that never stores message text; in an employee workspace the agent never gets more than that employee's permissions

### 10) Internet & Cloud (Cloudflare · Google Drive)
- One place to configure your Internet address (temporary address, automatic Cloudflare, ngrok, manual Cloudflare) for remote employees, webhooks and payments
- Choose where to store: Cloudflare R2 or Google Drive (Google One) — sign in to Google in your browser; Deplao only sees the files it created
- Store media on the chosen storage, fetch it back when local files are missing, optionally free up disk space
- Back up & sync the DB to the chosen storage, encrypted on your machine; restore to a new or standby machine
- Usage & cost: % of the free tier and billing thresholds, this month's estimated cost (R2), what counts as a write / read / download

<a id="security"></a>

## 🔒 Security & data

Deplao is designed to run locally on the user's machine:

- All messages, contacts, CRM data, settings and media are stored locally
- Zalo logs in with a QR code and no password is stored; login sessions (cookies, tokens) stay on the machine and are encrypted with the OS key (Zalo, WhatsApp, Instagram and Telegram sessions, bot tokens, Messenger cookies)
- Storage directory can be moved to another drive at any time
- The cloud is optional and uses your own Cloudflare / Google account (on Google Drive, Deplao only gets access to the files it created); DB backups are encrypted on the machine before upload
- The Public API is off by default, API keys are limited by permission, account and IP; apps run only within the permissions you approved
- AI Agent Connections (MCP) are off by default and local only (other machines on your network are opt-in); each AI agent has its own token and permissions, revocable in one tap; the activity log never stores message text; chat content an agent reads goes to that agent's own AI provider
- Employees can only access their assigned accounts; locking an employee or changing their password revokes their session immediately
- Ideal for teams wanting tighter internal data control
- Deplao is a tool for managing your own accounts: follow the terms of Zalo, Facebook, WhatsApp, Instagram, Telegram and the personal data protection rules that apply to you; do not use it to send spam or collect data unlawfully

## 💻 Runtime requirements

- Stable 24/7 internet connection for conversation sync and automation
- Keep the app running if using workflows or team operations

---

<a id="tech-stack"></a>

## 🛠️ Tech Stack

Deplao is built on the following core technologies:

- **Messaging libraries:** zca-js (Zalo), fbchat-v2 (Messenger, a Go bridge based on mautrix-meta), Deplao's own connector (Facebook Page, TypeScript), whatsmeow (WhatsApp, a Go bridge), instameow from mautrix-meta (Instagram, a Go bridge), GramJS (Telegram User), Telegram Bot API
- **AI Gateway:** 9router, OpenRouter or direct OpenAI, Claude, Gemini...
- **Languages:** TypeScript, JavaScript, Go, SQL, HTML, CSS
- **Desktop:** Electron, React, Vite
- **UI:** Tailwind CSS, PostCSS
- **Local storage:** SQLite via `better-sqlite3`
- **State & UI specialized:** Zustand, React Flow, Recharts, Quill
- **Realtime & API:** Socket.IO, REST API v1 + OpenAPI, webhooks
- **Cloud (optional):** Cloudflare Tunnel, Cloudflare R2, Google Drive API (Google One)
- **Integrations & automation:** Axios, Google APIs / Google Sheets, node-cron, Telegram Bot API, etc.

---

<a id="installation"></a>

## 📦 Installation

<details open>
<summary>Build from source</summary>

### Requirements

- Windows 10/11, macOS (Apple Silicon / Intel), or Ubuntu 20.04+
- Node.js 22.12 or newer
- npm 9+

### Install dependencies

```powershell
npm install --legacy-peer-deps
```

### Run in development mode

```powershell
npm run dev
```

### Build production app

```powershell
npm run production
```

### Local data

- App data is stored in local SQLite
- Storage directory can be changed in `Settings`

</details>

## 🗺️ Architecture & Flow Diagrams

---

### 1) Build Pipeline

```mermaid
flowchart LR
    subgraph SRC["Source Code"]
        E("electron/\n*.ts")
        S("services/\n*.ts")
        R("src/ui/\n*.tsx")
        G("bridge-*/\nGo")
    end

    subgraph COMPILE["Compile"]
        TSC("tsc\ntsconfig.electron")
        VITE("vite build\n+ Tailwind CSS")
        GO("go build\nMessenger · WhatsApp\nInstagram bridges")
    end

    subgraph OUT["Output"]
        DE("dist-electron/\nmain · services · ipc")
        D("dist/\nindex.html · assets")
        B("bridge-*/build/\nbridge binaries")
    end

    subgraph PKG["Package"]
        EB(("electron\nbuilder"))
        WIN("Windows\n.exe / dir")
        MAC("macOS\n.dmg arm64 · x64")
        LIN("Linux\n.AppImage · .deb")
    end

    E & S --> TSC --> DE
    R --> VITE --> D
    G --> GO --> B
    DE & D & B --> EB --> WIN & MAC & LIN
```

---

### 2) Runtime Architecture

```mermaid
mindmap
  root((Deplao))
    Main Process
      IPC Handlers
        login · zalo · facebook · telegram
        facebook page · whatsapp · instagram
        crm · workflow · erp
        api · mcp · plugins · cloudflare
      Services
        DatabaseService
        WorkspaceManager
        WorkflowEngineService
        CRMQueueService
        HttpRelayService
        ApiRouter · Webhook
        PluginManager
        AIAssistantService
    Renderer
      React Pages
        Dashboard
        Chat & Inbox
        CRM & Campaign
        Workflow Editor
        Integrations · Apps
        ERP · Settings
      Zustand State
        accountStore
        chatStore
        workspaceStore
        employeeStore
    Messaging channels
      zca-js · Zalo
      fbchat-v2 · Messenger
      Built-in connector · Facebook Page
      GramJS · Telegram User
      Bot API · Telegram Bot
      whatsmeow · WhatsApp
      instameow · Instagram
    External APIs
      OpenAI · Claude · Gemini
      Google Sheets
      Nhanh.vn · KiotViet · Haravan
      Sapo · Pancake POS
      Casso · SePay
      Ship Nhanh
      Cloudflare Tunnel · R2
      Google Drive
```

---

### 3) Boss ↔ Employee Model (REST API)

```mermaid
flowchart TB
    subgraph BOSS["BOSS Machine - Local Workspace"]
        BZ("Zalo · Messenger · Facebook Page\nWhatsApp · Instagram · Telegram accounts")
        BSV("Services\nCRM · ERP · AI · Workflow · Library")
        BSD[("SQLite DB\n+ Media Files")]
        BRL("Relay Server\nHTTP REST + Socket.IO :9900")
        BRS("REST API Handlers\n/api/query | /api/command\n/api/library | /api/media")
    end

    subgraph NET["Connection"]
        LAN("LAN\n192.168.x.x:9900")
        WAN("Internet\nCloudflare Tunnel / ngrok")
    end

    subgraph EMP["Employee - Remote Workspace"]
        EA("Deplao App\nEmployee Mode")
        DA("DataAccessor\nauto routing")
        RQ("RestQueryService\nHTTP REST client")
        EP("Permission Filter\nerp · crm · workflow · ...")
        EU("UI\nassigned accounts only")
        MC("Media Cache\nworkspace → Boss → CDN")
        EC("Employee Cache\nconversations · messages · labels")
    end

    BZ --> BSV
    BSV <--> BSD
    BSV --> BRL
    BRL --> BRS
    BRL <-->|HTTP REST + Socket.IO| LAN & WAN
    LAN <-->|HTTP fetch| RQ
    WAN <-->|HTTP fetch| RQ
    RQ -->|/api/query · /api/command| BRS
    RQ -->|/api/media| MC
    RQ -->|/api/library| BSV
    EA --> DA -->|boss mode → IPC| EU
    DA -->|employee → REST| RQ
    EA --> EP --> EU
    EA --> EC
    EA --> MC
```

> Employees fetch data through the **REST API** (HTTP fetch → Boss) instead of syncing the whole DB. DataAccessor routes automatically: standalone/boss → direct IPC, employee → RestQueryService → Boss. Socket.IO carries realtime events, with automatic reconnects and missed-event catch-up. Media is cached locally with a workspace → Boss → CDN cascade. Everything an employee does on a chat account runs through the Boss machine, on every channel. Remote employees connect through a fixed Internet address (Cloudflare Tunnel) or ngrok.

---

### 4) Multi-account & Local Storage

```mermaid
flowchart LR
    subgraph ACCS["Accounts"]
        Z1("Zalo #1\nzca-js")
        ZN("Zalo #N\nzca-js")
        FB("Messenger\nfbchat-v2 bridge")
        FP("Facebook Page\nbuilt-in connector")
        TG("Telegram\nUser · Bot")
        WH("WhatsApp\nwhatsmeow bridge")
        IG("Instagram\ninstameow bridge")
    end

    subgraph STORE["Local Storage"]
        DB[("SQLite\ndeplao-tool.db\nmessages · contacts\ncrm · workflow · erp")]
        MED("FileStorage\n~/media/\nphotos · videos · files")
        ES("electron-store\n+ encrypted session files\ncookies · tokens · settings")
    end

    subgraph WS["Workspace Manager"]
        WA("Local WS\nDefault")
        WB("Remote WS\nBoss")
        WC("Custom WS\ncustom path")
    end

    subgraph CLOUD["Cloudflare R2 / Google Drive (optional)"]
        R2M("Media")
        R2B("DB backups\nencrypted on device")
    end

    Z1 & ZN & FB & FP & TG & WH & IG -->|"messages · contacts"| DB
    Z1 & ZN & FB & FP & TG & WH & IG -->|"photos · videos · files"| MED
    ES -->|"login sessions"| Z1 & ZN & FB & FP & TG & WH & IG
    DB & ES <-->|"path resolve\nswitch workspace"| WS
    WA & WB & WC -.-|"each WS = own DB"| DB
    MED -.->|"background upload"| R2M
    DB -.->|"hourly / realtime"| R2B
```

> Each **Workspace** has its own DB + media folder — switch or move to another drive without losing data. Media and the DB can also be backed up to your own Cloudflare R2 or Google Drive (Google One) and restored on a new machine.

---


<a id="public-api"></a>

## 🌐 Public API & Extension Apps

Deplao ships a **Public API v1** with more than 300 operations (accounts, Zalo / Messenger / Facebook Page / WhatsApp / Instagram / Telegram chat, Page posts and comments, groups, labels, contacts, CRM, workflows, integrations, ERP, AI, reports, media, employees) to connect your website, n8n, sales software or your own systems. The API runs **on the machine where Deplao is installed** (default port `9900`) and is **off by default** until you enable it. Every call goes through the app's normal flow: a message sent via the API shows up in the chat window, is saved to the DB and triggers workflows just like one you send yourself.

### Quick start

1. Open **Tools → Apps, API & Webhook → API** and turn on the **API server**.
2. Click **Create API key**, choose scopes and allowed accounts. The `dpk_...` key is shown only once.
3. Try it:

```bash
curl -H "Authorization: Bearer dpk_xxx" http://127.0.0.1:9900/api/v1/accounts
```

- Full docs (guides, endpoint list, "Try it" button, curl commands): `http://127.0.0.1:9900/docs`
- OpenAPI for Postman / Insomnia / SDK generation: `http://127.0.0.1:9900/api/v1/openapi.json`
- Realtime events (Socket.IO, SSE, polling) and **outgoing webhooks** with HMAC signatures and retries
- Remote access (employees, incoming webhooks, payments): use the Internet address from **Settings → Internet & Cloud**

### Build your own apps

Apps (plugins) run inside Deplao: their own page, chat side panels, composer buttons, settings, workflow nodes and schedules. Install from a zip file or a folder and review permissions before they run; an app can only call the API within the permissions you approved and on the accounts you granted. The toolkit lives in [`packages/`](./packages): the `@deplao/plugin-sdk` SDK and the `deplao-plugin` CLI.

```bash
node packages/plugin-cli/bin/deplao-plugin.js create my-app --runtime web
node packages/plugin-cli/bin/deplao-plugin.js validate my-app
node packages/plugin-cli/bin/deplao-plugin.js pack my-app --out my-app.zip
```


---------------------------------------------------------------------------------------------------------------------------------------------

<a id="contact"></a>

## 📣 Contact & support

- Bug reports, feedback or support: [Open an issue](https://github.com/babyvibe/deplao-builder/issues)

---

<a id="license"></a>

## 📝 License

Deplao is source-available under the [PolyForm Shield License 1.0.0](LICENSE): you can use it, change it and share it for
any purpose, including running it for your own business, but not to build or offer a product that competes with Deplao.

- The Messenger and Instagram bridges (`src/bridge-e2ee`, `src/bridge-instagram`) and the Facebook Page connector
  (`src/services/facebookPage`) are AGPL-3.0. Other third-party parts are listed in
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- The license does not cover the Deplao name and logo: see [TRADEMARKS.md](TRADEMARKS.md).

---
