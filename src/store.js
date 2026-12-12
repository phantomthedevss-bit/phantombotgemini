// src/store.js — persistence. Uses Upstash Redis when configured, otherwise RAM (resets on restart).
import { Redis } from "@upstash/redis";
import { nextOccurrence } from "./timeutil.js";

/* ------------- tiny in-memory stand-in with the Redis commands we use ------------- */
class MemoryRedis {
  constructor() {
    this.kv = new Map();
    this.hashes = new Map();
    this.zsets = new Map();
    this.sets = new Map();
  }
  async get(k) { return this.kv.get(k) ?? null; }
  async set(k, v) { this.kv.set(k, String(v)); return "OK"; }
  async del(k) { return this.kv.delete(k) ? 1 : 0; }
  async hset(k, obj) {
    const h = this.hashes.get(k) ?? new Map();
    for (const [f, v] of Object.entries(obj)) h.set(f, String(v));
    this.hashes.set(k, h);
    return Object.keys(obj).length;
  }
  async hget(k, f) { return this.hashes.get(k)?.get(f) ?? null; }
  async hgetall(k) {
    const h = this.hashes.get(k);
    return h && h.size ? Object.fromEntries(h) : null;
  }
  async hdel(k, f) { return this.hashes.get(k)?.delete(f) ? 1 : 0; }
  async incr(k) {
    const n = Number(this.kv.get(k) ?? 0) + 1;
    this.kv.set(k, String(n));
    return n;
  }
  async expire() { return 1; }
  async zadd(k, { score, member }) {
    const z = this.zsets.get(k) ?? new Map();
    z.set(member, score);
    this.zsets.set(k, z);
    return 1;
  }
  async zrange(k, min, max) {
    const z = this.zsets.get(k) ?? new Map();
    return [...z.entries()].filter(([, s]) => s >= min && s <= max).sort((a, b) => a[1] - b[1]).map(([m]) => m);
  }
  async zrem(k, member) { return this.zsets.get(k)?.delete(member) ? 1 : 0; }
}

// One shared connection per server instance.
let shared;
function connect() {
  if (shared) return shared;
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (url && token) {
    shared = { redis: new Redis({ url, token, automaticDeserialization: false }), persistent: true };
  } else {
    console.warn("[store] No Upstash credentials found: using RAM only (reminders & briefings disabled).");
    shared = { redis: new MemoryRedis(), persistent: false };
  }
  return shared;
}

const json = (v) => JSON.stringify(v);
const parse = (s, fallback = null) => {
  if (s === null || s === undefined) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
};

// The real Upstash client returns HGETALL as a flat [field, value, field, value...] array
// when automatic deserialization is off; the memory stand-in returns an object. Handle both.
function pairsToObject(r) {
  if (!r) return {};
  if (!Array.isArray(r)) return r;
  const out = {};
  for (let i = 0; i < r.length; i += 2) out[r[i]] = r[i + 1];
  return out;
}

const MAX_FACTS = 60;
const defaultProfile = () => ({
  tz: "UTC",
  mode: "assistant",
  facts: [],
  personas: {},
  todos: [], // [{ t: "buy milk", done: false }]
  currency: "", // label shown next to expense amounts, e.g. "₦" or "NGN"
  budget: 0, // monthly spending budget (0 = none)
  scores: {}, // game scoreboard
  briefing: { on: false, h: 7, mi: 30, city: "", topics: [] },
});

const MAX_TODOS = 50;

/** One store per bot. Keys are namespaced with the bot id so two bots never mix data. */
export function createStore(botId) {
  const { redis, persistent } = connect();
  const k = (...parts) => `phantom:${botId}:${parts.join(":")}`;
  const DUE = k("due"); // sorted set: member = "r|userId|reminderId" or "b|userId", score = UTC ms

  return {
    persistent,

    /* ----------------------------- profile ----------------------------- */
    async getProfile(userId) {
      const saved = parse(await redis.get(k("user", userId)), {});
      const base = defaultProfile();
      return { ...base, ...saved, briefing: { ...base.briefing, ...(saved.briefing ?? {}) } };
    },
    async saveProfile(userId, profile) {
      await redis.set(k("user", userId), json(profile));
    },

    async addFact(userId, fact) {
      const p = await this.getProfile(userId);
      const clean = String(fact).trim().slice(0, 300);
      if (!clean) return p.facts;
      if (!p.facts.some((f) => f.toLowerCase() === clean.toLowerCase())) p.facts.push(clean);
      p.facts = p.facts.slice(-MAX_FACTS);
      await this.saveProfile(userId, p);
      return p.facts;
    },
    async removeFact(userId, index) {
      const p = await this.getProfile(userId);
      const [removed] = p.facts.splice(index, 1);
      await this.saveProfile(userId, p);
      return removed;
    },

    /* --------------------- generic per-user documents (JSON) --------------------- */
    // Used for notes, expenses, habits, alerts, page watches and game state.
    // `ex` = optional expiry in seconds (game state expires by itself).
    async getDoc(kind, id, fallback = null) {
      return parse(await redis.get(k("doc", kind, id)), fallback);
    },
    async setDoc(kind, id, value, ex) {
      if (ex) await redis.set(k("doc", kind, id), json(value), { ex });
      else await redis.set(k("doc", kind, id), json(value));
    },
    async delDoc(kind, id) {
      await redis.del(k("doc", kind, id));
    },

    /* -------------------- dashboard control & observability -------------------- */
    async recordActivity(user) {
      if (!user?.id) return null;
      const id = String(user.id);
      const key = k("users");
      const previous = parse(await redis.hget(key, id), {});
      const now = Date.now();
      const chatType = String(user.chatType || previous.chatType || "");
      const record = {
        id,
        firstName: String(user.firstName || previous.firstName || "").slice(0, 80),
        username: String(user.username || previous.username || "").slice(0, 80),
        chatType,
        privateChatId: chatType === "private" ? String(user.chatId || id) : (previous.privateChatId || null),
        firstSeen: Number(previous.firstSeen || now),
        lastSeen: now,
        messages: Number(previous.messages || 0) + (user.isMessage ? 1 : 0),
      };
      await redis.hset(key, { [id]: json(record) });
      return record;
    },

    async listUsers() {
      const raw = pairsToObject(await redis.hgetall(k("users")));
      return Object.values(raw).map((value) => parse(value)).filter(Boolean);
    },

    async getBotSettings() {
      const base = {
        maintenance: false,
        disabledCommands: [],
        defaultDailyLimit: Math.max(0, Number(process.env.DAILY_MESSAGE_LIMIT || 0)),
      };
      const saved = parse(await redis.get(k("admin", "settings")), {});
      return { ...base, ...saved };
    },

    async saveBotSettings(settings) {
      const clean = {
        maintenance: Boolean(settings?.maintenance),
        disabledCommands: Array.isArray(settings?.disabledCommands) ? settings.disabledCommands : [],
        defaultDailyLimit: Math.max(0, Math.min(5000, Number(settings?.defaultDailyLimit) || 0)),
      };
      await redis.set(k("admin", "settings"), json(clean));
      return clean;
    },

    async getUserControl(userId) {
      const saved = parse(await redis.get(k("user-control", userId)), {});
      return { blocked: false, dailyLimit: null, ...saved };
    },

    async saveUserControl(userId, patch) {
      const current = await this.getUserControl(userId);
      const next = {
        ...current,
        ...patch,
        blocked: Boolean(patch?.blocked ?? current.blocked),
        dailyLimit: patch && Object.prototype.hasOwnProperty.call(patch, "dailyLimit")
          ? patch.dailyLimit
          : current.dailyLimit,
      };
      await redis.set(k("user-control", userId), json(next));
      return next;
    },

    async recordError(entry) {
      const at = Date.now();
      const message = String(entry?.message || "Unknown error")
        .replace(/bot\d+:[A-Za-z0-9_-]+/g, "[redacted bot token]")
        .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[redacted Google API key]")
        .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
        .replace(/(api[_-]?key|token|password)\s*[:=]\s*\S+/gi, "$1=[redacted]")
        .slice(0, 500);
      const record = {
        at,
        source: String(entry?.source || "runtime").slice(0, 60),
        message,
      };
      await redis.zadd(k("admin", "errors"), { score: at, member: json(record) });
      const all = await redis.zrange(k("admin", "errors"), 0, at, { byScore: true });
      if (all.length > 200) await redis.zrem(k("admin", "errors"), all[0]);
      return record;
    },

    async getRecentErrors(limit = 40) {
      const all = await redis.zrange(k("admin", "errors"), 0, Date.now(), { byScore: true });
      return all.slice(-Math.max(1, Math.min(100, Number(limit) || 40))).reverse()
        .map((value) => parse(value)).filter(Boolean);
    },

    /* ----------------- scheduled items (reminders, alerts, watches) ----------------- */
    // member format: "<kind>|<userId>|<id>"  (r = reminder, a = price alert, w = page watch, b = briefing)
    async scheduleItem(member, atMs) {
      if (persistent) await redis.zadd(DUE, { score: atMs, member });
    },
    async unscheduleItem(member) {
      if (persistent) await redis.zrem(DUE, member);
    },

    /* ------------------------------- to-do list ------------------------------ */
    async addTodo(userId, text) {
      const p = await this.getProfile(userId);
      const clean = String(text).trim().slice(0, 200);
      if (!clean) return p.todos;
      if (p.todos.length >= MAX_TODOS) throw new Error(`The to-do list is full (${MAX_TODOS} items). Clear some first.`);
      p.todos.push({ t: clean, done: false });
      await this.saveProfile(userId, p);
      return p.todos;
    },
    /** done = true/false to set, or undefined to toggle. Returns the item, or null if the index is wrong. */
    async setTodoDone(userId, index, done) {
      const p = await this.getProfile(userId);
      const item = p.todos[index];
      if (!item) return null;
      item.done = done === undefined ? !item.done : done;
      await this.saveProfile(userId, p);
      return item;
    },
    async removeTodo(userId, index) {
      const p = await this.getProfile(userId);
      const [removed] = p.todos.splice(index, 1);
      await this.saveProfile(userId, p);
      return removed ?? null;
    },
    async clearDoneTodos(userId) {
      const p = await this.getProfile(userId);
      const before = p.todos.length;
      p.todos = p.todos.filter((x) => !x.done);
      await this.saveProfile(userId, p);
      return before - p.todos.length;
    },

    /* ------------------------------ daily usage ------------------------------ */
    // Only used when DAILY_MESSAGE_LIMIT is set, so it costs nothing otherwise.
    async bumpUsage(userId) {
      const day = new Date().toISOString().slice(0, 10);
      const key = k("usage", userId, day);
      const n = Number(await redis.incr(key));
      if (n === 1) await redis.expire(key, 172_800);
      const totalKey = k("usage-total", day);
      const total = Number(await redis.incr(totalKey));
      if (total === 1) await redis.expire(totalKey, 172_800);
      return n;
    },
    async getUsage(userId) {
      return Number((await redis.get(k("usage", userId, new Date().toISOString().slice(0, 10)))) ?? 0);
    },
    async getTotalUsageToday() {
      return Number((await redis.get(k("usage-total", new Date().toISOString().slice(0, 10)))) ?? 0);
    },

    /* ----------------------------- history ----------------------------- */
    async getHistory(chatId) {
      return parse(await redis.get(k("hist", chatId)), []);
    },
    async saveHistory(chatId, history) {
      await redis.set(k("hist", chatId), json(history));
    },
    async clearHistory(chatId) {
      await redis.del(k("hist", chatId));
    },

    /* ---------------------------- reminders ---------------------------- */
    async addReminder({ userId, chatId, text, dueAt, repeat, ai }) {
      const id = Math.random().toString(36).slice(2, 8);
      await redis.hset(k("rem", userId), { [id]: json({ id, chatId, text, dueAt, repeat: repeat || undefined, ai: ai || undefined }) });
      await redis.zadd(DUE, { score: dueAt, member: `r|${userId}|${id}` });
      return id;
    },
    /** Move a (repeating) reminder to its next time. */
    async rescheduleReminder(userId, reminder, dueAt) {
      await redis.hset(k("rem", userId), { [reminder.id]: json({ ...reminder, dueAt }) });
      await redis.zadd(DUE, { score: dueAt, member: `r|${userId}|${reminder.id}` });
    },
    async listReminders(userId) {
      const all = pairsToObject(await redis.hgetall(k("rem", userId)));
      return Object.values(all).map((v) => parse(v)).filter(Boolean).sort((a, b) => a.dueAt - b.dueAt);
    },
    async cancelReminder(userId, id) {
      const existed = await redis.hdel(k("rem", userId), id);
      await redis.zrem(DUE, `r|${userId}|${id}`);
      return existed > 0;
    },
    async getReminder(userId, id) {
      return parse(await redis.hget(k("rem", userId), id));
    },
    async deleteReminderData(userId, id) {
      await redis.hdel(k("rem", userId), id);
    },

    /* ------------------------ time zone & briefing ---------------------- */
    async scheduleBriefing(userId, atMs) {
      await redis.zadd(DUE, { score: atMs, member: `b|${userId}` });
    },
    async unscheduleBriefing(userId) {
      await redis.zrem(DUE, `b|${userId}`);
    },

    /** Change briefing settings and (re)schedule the next send. Returns the updated profile. */
    async configureBriefing(userId, patch) {
      const p = await this.getProfile(userId);
      p.briefing = { ...p.briefing, ...patch };
      await this.saveProfile(userId, p);
      if (persistent) {
        if (p.briefing.on) await this.scheduleBriefing(userId, nextOccurrence(p.briefing.h, p.briefing.mi, p.tz));
        else await this.unscheduleBriefing(userId);
      }
      return p;
    },

    async setTimezone(userId, tz) {
      const p = await this.getProfile(userId);
      p.tz = tz;
      p.tzSet = true;
      await this.saveProfile(userId, p);
      if (persistent && p.briefing.on) {
        await this.scheduleBriefing(userId, nextOccurrence(p.briefing.h, p.briefing.mi, tz));
      }
      return p;
    },

    /* --------------------------- due scheduler -------------------------- */
    /** Returns the due items that THIS call successfully claimed (safe if two crons overlap). */
    async claimDue(now = Date.now()) {
      const members = await redis.zrange(DUE, 0, now, { byScore: true });
      const claimed = [];
      for (const member of members) {
        if ((await redis.zrem(DUE, member)) === 1) claimed.push(member);
      }
      return claimed;
    },
  };
}
