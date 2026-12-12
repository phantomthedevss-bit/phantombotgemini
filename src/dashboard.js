// src/dashboard.js — password-protected PHANTOM web dashboard API.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Bot } from "grammy";
import { createStore } from "./store.js";
import { chat, MODES, conversationKey, friendlyError } from "./ai.js";
import { COMMANDS } from "./bot.js";

const botId = process.env.BOT_TOKEN ? process.env.BOT_TOKEN.split(":")[0] : "dashboard";
const store = createStore(botId);
const COOKIE = "phantom_admin";
const SESSION_MS = 12 * 60 * 60 * 1000;
const loginAttempts = new Map();

// One dashboard password represents one owner workspace. Keep data stable across logins.
const webUid = () => "web:owner";
const chatKey = (_sid, id) => "webchat:owner:" + id;
export function dashboardHistoryKey(sid, id) {
  return conversationKey(chatKey(sid, id), webUid(sid));
}
const asText = (v, max = 1000) => String(v ?? "").trim().slice(0, max);
const safeEqual = (a, b) => timingSafeEqual(
  createHash("sha256").update(String(a)).digest(),
  createHash("sha256").update(String(b)).digest(),
);

function secret() {
  return process.env.DASHBOARD_SESSION_SECRET || process.env.WEBHOOK_SECRET || "";
}
function sign(value) {
  return createHmac("sha256", secret()).update(value).digest("base64url");
}
function makeSession(sid) {
  const payload = Buffer.from(JSON.stringify({ sid, exp: Date.now() + SESSION_MS })).toString("base64url");
  return payload + "." + sign(payload);
}
function parseCookies(req) {
  const raw = req.headers.cookie || "";
  const out = {};
  for (const piece of raw.split(";")) {
    const i = piece.indexOf("=");
    if (i > 0) {
      try { out[piece.slice(0, i).trim()] = decodeURIComponent(piece.slice(i + 1).trim()); }
      catch { /* ignore malformed cookie fragments */ }
    }
  }
  return out;
}
function readSession(req) {
  if (!secret()) return null;
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const expected = sign(parts[0]);
  if (!safeEqual(parts[1], expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (!data.sid || !/^[a-f0-9]{32}$/.test(data.sid) || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}
function setSessionCookie(req, res, token) {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
  const secure = /localhost|127\.0\.0\.1/i.test(host) ? "" : "; Secure";
  res.setHeader("Set-Cookie", COOKIE + "=" + encodeURIComponent(token) +
    "; Path=/api/dashboard; HttpOnly; SameSite=Strict; Max-Age=" + Math.floor(SESSION_MS / 1000) + secure);
}
function clearSessionCookie(req, res) {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
  const secure = /localhost|127\.0.0.1/i.test(host) ? "" : "; Secure";
  res.setHeader("Set-Cookie", COOKIE + "=; Path=/api/dashboard; HttpOnly; SameSite=Strict; Max-Age=0" + secure);
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
  try { return new URL(origin).host === host; } catch { return false; }
}
function send(res, status, data) {
  return res.status(status).json(data);
}
function defaultSettings() {
  return {
    maintenance: false,
    disabledCommands: [],
    defaultDailyLimit: Math.max(0, Number(process.env.DAILY_MESSAGE_LIMIT || 0)),
  };
}
async function conversationsFor(sid) {
  const uid = webUid(sid);
  let list = await store.getDoc("web-conversations", uid, []);
  if (!Array.isArray(list)) list = [];
  if (!list.length) {
    list = [{ id: randomUUID(), title: "New chat", createdAt: Date.now(), updatedAt: Date.now() }];
    await store.setDoc("web-conversations", uid, list);
  }
  return list;
}
async function snapshot(sid, requestedConversation) {
  const uid = webUid(sid);
  const [users, errors, settings, profile, conversations, vaultItems, tasks] = await Promise.all([
    store.listUsers(),
    store.getRecentErrors(40),
    store.getBotSettings(),
    store.getProfile(uid),
    conversationsFor(sid),
    store.getDoc("web-vault", uid, []),
    store.getDoc("web-tasks", uid, []),
  ]);
  const sorted = users.sort((a, b) => b.lastSeen - a.lastSeen);
  const now = Date.now();
  const active24h = sorted.filter((u) => now - Number(u.lastSeen || 0) < 86400000).length;
  const active7d = sorted.filter((u) => now - Number(u.lastSeen || 0) < 7 * 86400000).length;
  const [usageRows, totalUsageToday] = await Promise.all([
    Promise.all(sorted.slice(0, 250).map(async (u) => ({
      id: u.id,
      used: await store.getUsage(u.id),
    }))),
    store.getTotalUsageToday(),
  ]);
  const usage = new Map(usageRows.map((x) => [String(x.id), x.used]));
  const controls = await Promise.all(sorted.slice(0, 250).map(async (u) => {
    const control = await store.getUserControl(u.id);
    return {
      id: u.id,
      firstName: u.firstName,
      username: u.username,
      chatType: u.chatType,
      firstSeen: u.firstSeen,
      lastSeen: u.lastSeen,
      messages: u.messages,
      blocked: Boolean(control.blocked),
      dailyLimit: control.dailyLimit === undefined ? null : control.dailyLimit,
      usedToday: usage.get(String(u.id)) || 0,
    };
  }));
  const selected = conversations.find((x) => x.id === requestedConversation) || conversations[0];
  const history = await store.getHistory(dashboardHistoryKey(sid, selected.id));
  const activeCount = sorted.reduce((n, u) => n + (now - Number(u.lastSeen || 0) < 86400000 ? 1 : 0), 0);
  return {
    stats: {
      totalUsers: users.length,
      active24h,
      active7d,
      messages: users.reduce((n, u) => n + Number(u.messages || 0), 0),
      aiRequestsToday: totalUsageToday,
      privateUsers: users.filter((u) => Boolean(u.privateChatId)).length,
    },
    users: controls,
    settings: { ...defaultSettings(), ...settings },
    commands: COMMANDS.map((x) => ({ command: x.command, description: x.description })),
    errors,
    system: {
      status: "online",
      uptimeSeconds: Math.round(process.uptime()),
      memoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
      node: process.version,
      database: store.persistent ? "Upstash Redis connected" : "RAM only — data will reset on restart",
      model: process.env.GEMINI_MODEL || "gemini-3.5-flash",
      updatedAt: now,
    },
    profile: { mode: profile.mode || "assistant", facts: profile.facts || [] },
    modes: Object.entries(MODES).filter(([, mode]) => !mode.hidden).map(([key, mode]) => ({ key, label: mode.label })),
    conversations,
    vaultItems: Array.isArray(vaultItems) ? vaultItems : [],
    tasks: Array.isArray(tasks) ? tasks : [],
    activeConversationId: selected.id,
    history,
    activeCount,
  };
}

function getBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  return {};
}

async function ensureConversation(sid, id) {
  const list = await conversationsFor(sid);
  const found = list.find((x) => x.id === id);
  if (!found) throw new Error("That conversation does not exist.");
  return { list, conversation: found };
}

async function handleAction(req, res, sid, body) {
  const uid = webUid(sid);
  switch (body.action) {
    case "bootstrap":
      return send(res, 200, { ok: true, data: await snapshot(sid, body.conversationId) });

    case "newConversation": {
      const list = await conversationsFor(sid);
      const item = { id: randomUUID(), title: "New chat", createdAt: Date.now(), updatedAt: Date.now() };
      list.unshift(item);
      await store.setDoc("web-conversations", uid, list.slice(0, 40));
      return send(res, 200, { ok: true, conversationId: item.id, conversations: list });
    }

    case "selectConversation": {
      const { conversation } = await ensureConversation(sid, asText(body.conversationId, 60));
      return send(res, 200, {
        ok: true,
        conversationId: conversation.id,
        history: await store.getHistory(dashboardHistoryKey(sid, conversation.id)),
      });
    }

    case "deleteConversation": {
      const id = asText(body.conversationId, 60);
      const { list } = await ensureConversation(sid, id);
      const next = list.filter((x) => x.id !== id);
      await store.clearHistory(dashboardHistoryKey(sid, id));
      if (!next.length) next.push({ id: randomUUID(), title: "New chat", createdAt: Date.now(), updatedAt: Date.now() });
      await store.setDoc("web-conversations", uid, next);
      return send(res, 200, { ok: true, conversations: next, activeConversationId: next[0].id });
    }

    case "renameConversation": {
      const id = asText(body.conversationId, 60);
      const { list, conversation } = await ensureConversation(sid, id);
      conversation.title = asText(body.title, 48) || "Untitled chat";
      conversation.updatedAt = Date.now();
      await store.setDoc("web-conversations", uid, list);
      return send(res, 200, { ok: true, conversations: list });
    }

    case "chat": {
      if (String(body.message ?? "").length > 24000) {
        return send(res, 413, { ok: false, error: "Keep each message and its attached text under 24,000 characters." });
      }
      const message = asText(body.message, 24000);
      if (!message) return send(res, 400, { ok: false, error: "Write a message first." });
      const id = asText(body.conversationId, 60);
      const { list, conversation } = await ensureConversation(sid, id);
      const control = await store.getUserControl(uid);
      const settings = await store.getBotSettings();
      const limit = control.dailyLimit == null ? Number(settings.defaultDailyLimit || 0) : Number(control.dailyLimit);
      const used = await store.bumpUsage(uid);
      if (limit > 0 && used > limit) {
        return send(res, 429, { ok: false, error: "The dashboard's daily AI limit has been reached." });
      }
      const answer = await chat({
        store,
        userId: uid,
        chatId: chatKey(sid, id),
        parts: [{ text: message }],
        name: "PHANTOM Dashboard user",
        readOnly: true,
      });
      if (conversation.title === "New chat") conversation.title = message.slice(0, 42);
      conversation.updatedAt = Date.now();
      await store.setDoc("web-conversations", uid, list);
      return send(res, 200, {
        ok: true,
        answer,
        history: await store.getHistory(dashboardHistoryKey(sid, id)),
        conversations: list,
      });
    }

    case "setMode": {
      const mode = asText(body.mode, 32);
      if (!MODES[mode] || MODES[mode].hidden) return send(res, 400, { ok: false, error: "Unknown personality." });
      const profile = await store.getProfile(uid);
      profile.mode = mode;
      await store.saveProfile(uid, profile);
      return send(res, 200, { ok: true, mode });
    }


    case "saveVaultItem": {
      if (String(body.content ?? "").length > 6000) return send(res, 400, { ok: false, error: "Vault items must be 6,000 characters or less." });
      const id = asText(body.id, 60);
      const title = asText(body.title, 100);
      const content = asText(body.content, 6000);
      const category = asText(body.category, 20);
      const allowed = ["note", "snippet", "research", "prompt", "idea"];
      if (!title || !content) return send(res, 400, { ok: false, error: "A title and some content are required." });
      if (!allowed.includes(category)) return send(res, 400, { ok: false, error: "Choose a valid Vault category." });
      const items = await store.getDoc("web-vault", uid, []);
      const previous = Array.isArray(items) ? items : [];
      const existing = id ? previous.find((item) => item.id === id) : null;
      if (id && !existing) return send(res, 404, { ok: false, error: "That Vault item no longer exists." });
      if (!existing && previous.length >= 60) return send(res, 400, { ok: false, error: "The Vault is full. Delete an old item before adding another." });
      const rawTags = Array.isArray(body.tags) ? body.tags : String(body.tags || "").split(",");
      const tags = [...new Set(rawTags.map((tag) => asText(tag, 24).replace(/^#/, "")).filter(Boolean))].slice(0, 8);
      const item = {
        id: existing?.id || randomUUID(),
        title,
        content,
        category,
        tags,
        createdAt: existing?.createdAt || Date.now(),
        updatedAt: Date.now(),
      };
      const next = [item, ...previous.filter((entry) => entry.id !== item.id)]
        .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
        .slice(0, 60);
      await store.setDoc("web-vault", uid, next);
      return send(res, 200, { ok: true, vaultItems: next, item });
    }

    case "deleteVaultItem": {
      const id = asText(body.id, 60);
      if (!id) return send(res, 400, { ok: false, error: "Choose a Vault item to delete." });
      const items = await store.getDoc("web-vault", uid, []);
      const next = (Array.isArray(items) ? items : []).filter((item) => item.id !== id);
      await store.setDoc("web-vault", uid, next);
      return send(res, 200, { ok: true, vaultItems: next });
    }

    case "addTask": {
      const title = asText(body.title, 160);
      const project = asText(body.project, 80) || "General";
      const due = asText(body.due, 10);
      const priority = asText(body.priority, 10);
      if (!title) return send(res, 400, { ok: false, error: "Give the task a title." });
      if (due) {
        const parsed = new Date(due + "T00:00:00Z");
        if (due.length !== 10 || due[4] !== "-" || due[7] !== "-" || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== due) {
          return send(res, 400, { ok: false, error: "Choose a valid due date." });
        }
      }
      if (!["low", "normal", "high"].includes(priority)) return send(res, 400, { ok: false, error: "Choose a valid priority." });
      const tasks = await store.getDoc("web-tasks", uid, []);
      const previous = Array.isArray(tasks) ? tasks : [];
      if (previous.length >= 120) return send(res, 400, { ok: false, error: "The task board is full. Clear some completed tasks first." });
      const task = { id: randomUUID(), title, project, due, priority, stage: "todo", createdAt: Date.now() };
      const next = [task, ...previous];
      await store.setDoc("web-tasks", uid, next);
      return send(res, 200, { ok: true, tasks: next, task });
    }

    case "setTaskStage": {
      const id = asText(body.id, 60);
      const stage = asText(body.stage, 12);
      if (!["todo", "doing", "done"].includes(stage)) return send(res, 400, { ok: false, error: "Choose To do, In progress or Done." });
      const tasks = await store.getDoc("web-tasks", uid, []);
      const next = Array.isArray(tasks) ? tasks : [];
      const task = next.find((item) => item.id === id);
      if (!task) return send(res, 404, { ok: false, error: "That task no longer exists." });
      task.stage = stage;
      task.updatedAt = Date.now();
      await store.setDoc("web-tasks", uid, next);
      return send(res, 200, { ok: true, tasks: next });
    }

    case "deleteTask": {
      const id = asText(body.id, 60);
      const tasks = await store.getDoc("web-tasks", uid, []);
      const next = (Array.isArray(tasks) ? tasks : []).filter((item) => item.id !== id);
      await store.setDoc("web-tasks", uid, next);
      return send(res, 200, { ok: true, tasks: next });
    }

    case "addMemory": {
      const fact = asText(body.fact, 300);
      if (!fact) return send(res, 400, { ok: false, error: "Enter a memory to save." });
      const facts = await store.addFact(uid, fact);
      return send(res, 200, { ok: true, facts });
    }

    case "deleteMemory": {
      const index = Number(body.index);
      if (!Number.isInteger(index) || index < 0) return send(res, 400, { ok: false, error: "Invalid memory number." });
      await store.removeFact(uid, index);
      const profile = await store.getProfile(uid);
      return send(res, 200, { ok: true, facts: profile.facts });
    }

    case "saveSettings": {
      const settings = await store.getBotSettings();
      settings.maintenance = Boolean(body.maintenance);
      settings.disabledCommands = Array.isArray(body.disabledCommands)
        ? [...new Set(body.disabledCommands.map((x) => asText(x, 40).toLowerCase()).filter((x) => COMMANDS.some((c) => c.command === x)))]
        : settings.disabledCommands;
      const limit = Number(body.defaultDailyLimit);
      if (!Number.isInteger(limit) || limit < 0 || limit > 5000) {
        return send(res, 400, { ok: false, error: "The default daily limit must be between 0 and 5000. Use 0 for unlimited." });
      }
      settings.defaultDailyLimit = limit;
      await store.saveBotSettings(settings);
      return send(res, 200, { ok: true, settings });
    }

    case "updateUser": {
      const id = asText(body.userId, 24);
      if (!/^\d{1,20}$/.test(id)) return send(res, 400, { ok: false, error: "Invalid Telegram user ID." });
      const previous = await store.getUserControl(id);
      const dailyLimit = body.dailyLimit === null || body.dailyLimit === "" ? null : Number(body.dailyLimit);
      if (dailyLimit !== null && (!Number.isInteger(dailyLimit) || dailyLimit < 0 || dailyLimit > 5000)) {
        return send(res, 400, { ok: false, error: "A user's daily limit must be 0–5000, or blank to use the default." });
      }
      const updated = await store.saveUserControl(id, {
        ...previous,
        blocked: Boolean(body.blocked),
        dailyLimit,
      });
      return send(res, 200, { ok: true, control: updated });
    }

    case "broadcast": {
      const message = asText(body.message, 3000);
      if (!message) return send(res, 400, { ok: false, error: "Write an announcement first." });
      if (!process.env.BOT_TOKEN) return send(res, 503, { ok: false, error: "BOT_TOKEN is not configured." });
      const users = await store.listUsers();
      const recipients = [];
      for (const user of users) {
        if (!user.privateChatId) continue;
        const control = await store.getUserControl(user.id);
        if (!control.blocked) recipients.push(user);
      }
      const telegram = new Bot(process.env.BOT_TOKEN);
      let delivered = 0;
      let failed = 0;
      const batchSize = 20;
      const capped = recipients.slice(0, 300);
      for (let i = 0; i < capped.length; i += batchSize) {
        const batch = capped.slice(i, i + batchSize);
        const results = await Promise.all(batch.map(async (user) => {
          try {
            await telegram.api.sendMessage(user.privateChatId, message);
            return true;
          } catch {
            return false;
          }
        }));
        delivered += results.filter(Boolean).length;
        failed += results.length - results.filter(Boolean).length;
        // Keep each burst below Telegram's global broadcast rate and leave room for other bot traffic.
        if (i + batchSize < capped.length) await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      return send(res, 200, { ok: true, delivered, failed, skipped: Math.max(0, recipients.length - 300) });
    }

    default:
      return send(res, 400, { ok: false, error: "Unknown dashboard action." });
  }
}

export async function handleDashboard(req, res) {
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "Use POST." });
  if (!sameOrigin(req)) return send(res, 403, { ok: false, error: "Cross-origin request rejected." });
  const body = getBody(req);
  const action = asText(body.action, 40);

  if (action === "login") {
    if (!process.env.DASHBOARD_PASSWORD || !secret()) {
      return send(res, 503, { ok: false, error: "Dashboard setup is incomplete. Configure DASHBOARD_PASSWORD and DASHBOARD_SESSION_SECRET." });
    }
    const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
    const record = loginAttempts.get(ip);
    if (record && record.until > Date.now() && record.count >= 8) {
      return send(res, 429, { ok: false, error: "Too many login attempts. Try again in 15 minutes." });
    }
    if (!safeEqual(asText(body.password, 256), process.env.DASHBOARD_PASSWORD)) {
      const next = record && record.until > Date.now() ? record : { count: 0, until: Date.now() + 15 * 60 * 1000 };
      next.count++;
      loginAttempts.set(ip, next);
      return send(res, 401, { ok: false, error: "Incorrect dashboard password." });
    }
    loginAttempts.delete(ip);
    const sid = randomBytes(16).toString("hex");
    setSessionCookie(req, res, makeSession(sid));
    return send(res, 200, { ok: true });
  }

  if (action === "logout") {
    clearSessionCookie(req, res);
    return send(res, 200, { ok: true });
  }

  const session = readSession(req);
  if (!session) return send(res, 401, { ok: false, error: "Please sign in to the dashboard." });

  try {
    return await handleAction(req, res, session.sid, body);
  } catch (err) {
    const diagnostic = String(err?.message || "Dashboard request failed")
      .replace(/bot\d+:[A-Za-z0-9_-]+/g, "[redacted bot token]")
      .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[redacted Google API key]")
      .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
      .slice(0, 240);
    console.error("[dashboard]", diagnostic);
    await store.recordError({ source: "dashboard", message: diagnostic }).catch(() => {});
    return send(res, 500, {
      ok: false,
      error: friendlyError(err),
      diagnostic,
    });
  }
}
