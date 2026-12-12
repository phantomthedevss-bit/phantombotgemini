// src/bot.js — the bot itself. Shared by BOTH the Render server and the Vercel function.
import { Bot, InlineKeyboard, InputFile } from "grammy";
import { chat, regenerate, oneShot, MODES, resolvePersona, friendlyError, conversationKey } from "./ai.js";
import { createStore } from "./store.js";
import { generateSpeech, SPEAK_VOICES, isSupportedVoice, friendlySpeechError } from "./voice.js";
import { fetchWeather, fetchNews, getAssetPrice, calculate, convertCurrency, lookupWikipedia, searchWeb, sha256, createUuid, textStats, inspectUrl } from "./tools.js";
import { replyLong, sendLongTo } from "./format.js";
import { buildBriefing } from "./scheduler.js";
import { isValidTimeZone, formatLocal, parseHHMM, REPEAT_LABELS } from "./timeutil.js";
import * as G from "./games.js";
import {
  viewNotes, viewNoteSearch, viewExpenses, viewHabits, viewAlerts, viewWatches,
} from "./extras.js";
import {
  addNote, deleteNote, addExpense, parseAmount, fmtMoney, addHabit, removeHabit, checkHabit,
  removeAlert, removeWatch,
} from "./features.js";

/** Shown in Telegram's "/" command menu (set automatically on startup / setup). */
export const COMMANDS = [
  { command: "menu", description: "Open the button menu" },
  { command: "help", description: "What I can do" },
  { command: "mode", description: "Switch personality" },
  { command: "persona", description: "Create your own personality" },
  { command: "remember", description: "Save a fact about you" },
  { command: "facts", description: "See / delete what I know about you" },
  { command: "forget", description: "Delete one or all saved facts" },
  { command: "remind", description: "/remind call mum in 2 hours" },
  { command: "reminders", description: "See / cancel reminders" },
  { command: "todo", description: "Your to-do list" },
  { command: "briefing", description: "Daily morning briefing" },
  { command: "games", description: "🎮 Trivia, hangman, puzzles & more" },
  { command: "note", description: "Save a quick note" },
  { command: "notes", description: "See / search your notes" },
  { command: "findnote", description: "Search saved notes by keyword" },
  { command: "spent", description: "/spent 5000 lunch — log an expense" },
  { command: "expenses", description: "Spending summary & budget" },
  { command: "habit", description: "Track a daily habit" },
  { command: "habits", description: "Your habits & streaks" },
  { command: "alerts", description: "Your price alerts" },
  { command: "watching", description: "Pages you're watching for changes" },
  { command: "timezone", description: "/timezone Europe/London" },
  { command: "translate", description: "/translate french Good morning" },
  { command: "summarize", description: "Summarize text or a replied message" },
  { command: "fix", description: "Fix grammar and spelling" },
  { command: "speak", description: "Turn text into a Gemini voice file" },
  { command: "about", description: "About PHANTOM AI and its creator" },
  { command: "tools", description: "Open the PHANTOM utilities toolbox" },
  { command: "weather", description: "Get live weather for a city" },
  { command: "news", description: "Get live headlines or topic news" },
  { command: "price", description: "Get a crypto price or currency pair" },
  { command: "convert", description: "Convert money between currencies" },
  { command: "calc", description: "Calculate a maths expression" },
  { command: "wiki", description: "Look up a Wikipedia topic" },
  { command: "search", description: "Search the live web (Tavily key)" },
  { command: "urlcheck", description: "Inspect a URL for common warning signs" },
  { command: "hash", description: "Create a SHA-256 text fingerprint" },
  { command: "uuid", description: "Generate a random UUID" },
  { command: "textstats", description: "Count words, characters and reading time" },
  { command: "poll", description: "Create a Telegram poll using | separators" },
  { command: "status", description: "Show bot runtime and storage status" },
  { command: "export", description: "Export your personal bot data privately" },
  { command: "privacy", description: "Explain what PHANTOM stores" },
  { command: "budget", description: "Set or view your monthly budget" },
  { command: "currency", description: "Set your expense display currency" },
  { command: "reset", description: "Start a fresh chat" },
  { command: "time", description: "/time Asia/Tokyo" },
  { command: "me", description: "Your profile & settings" },
  { command: "id", description: "Show your Telegram ID" },
  { command: "start", description: "Wake up PHANTOM AI" },
];

export const ALLOWED_UPDATES = ["message", "callback_query"];

const MAX_FILE_BYTES = 15 * 1024 * 1024;

const HELP = `👻 PHANTOM AI — what I can do

💬 Just talk to me. I remember our conversation, even after restarts.
🖼 Send a photo · 🎤 a voice note · 📄 a PDF or .txt, and ask me about it.
🔗 Send me a link and ask me to summarize it.

I can also DO things when you ask in plain words:
• "What's the weather in Paris?"
• "Latest news about football"
• "Price of bitcoin in USD" · "Convert 200 USD to NGN"
• "Remind me tomorrow at 9am to call mum"
• "Remind me every weekday at 8am to take my vitamins"
• "Add milk and bread to my to-do list"
• "Remember that I'm vegetarian"
• "Send me a daily briefing at 7:30 with tech news"
• "Note this: idea for the weekend"
• "I spent 2k on transport today" · "How much have I spent this month?"
• "Track a habit called gym" · "I did my workout today"
• "Tell me when bitcoin goes above 70000"
• "Watch this page and tell me if it changes" (send a link)
• "Every morning send me a motivating quote" (AI-written scheduled message)

🎮 Games — /games for trivia, hangman, riddles, emoji quiz, would-you-rather,
truth or dare, tic-tac-toe, rock-paper-scissors, guess the number, word chain and more.
All offline, free, no API needed.

Commands
/menu — button menu · /games — games menu · /about — bot info
/mode — switch personality · /persona — create your own
/remember <fact> · /facts · /forget <number|all> — saved facts
/remind <text> · /reminders — your reminders (one-off or repeating)
/todo — your to-do list (tap to tick items off)
/briefing — daily morning briefing
/note <text> · /notes · /findnote <word> — quick notes
/spent <amount> <what> · /expenses — spending tracker
/habit add <name> · /habits — habit streaks
/alerts — price alerts · /watching — watched pages
/timezone <Area/City> — needed for reminders & briefing
/translate <language> <text> · /summarize · /fix
/speak <text> — create a WAV voice file (reply to a message also works)
/tools — live data + utilities toolbox
/weather <city> · /news [topic] · /price <asset> · /convert <amount> USD NGN
/calc <expression> · /wiki <topic> · /search <query> (optional Tavily key)
/urlcheck <url> · /hash <text> · /uuid · /textstats <text>
/poll question | option A | option B · /status · /export · /privacy
/budget <amount> · /currency <NGN or ₦>
/reset — fresh chat · /me — your settings · /id

In groups, mention me (@username) or reply to one of my messages.`;

/* ----------------------------- keyboard helpers ----------------------------- */

/** rows = [[label, callbackData], ...][] -> InlineKeyboard (no empty rows). */
const kb = (rows) =>
  InlineKeyboard.from(rows.filter((r) => r.length).map((r) => r.map(([label, data]) => InlineKeyboard.text(label, data))));

const chunkRows = (buttons, n) => {
  const rows = [];
  for (let i = 0; i < buttons.length; i += n) rows.push(buttons.slice(i, i + n));
  return rows;
};

const BACK = [["⬅️ Menu", "menu:main"]];

const answerButtons = () => kb([[["🔄 Regenerate", "ai:regen"], ["✂️ Shorter", "ai:short"], ["🧹 New chat", "ai:reset"]]]);

const PERSONA_NAME = /^[a-z0-9_-]{1,20}$/;
const NEEDS_DB = "💾 This feature needs the database. Connect Upstash Redis (free): see the README, step “Add the database”.";

export function createBot(token) {
  const bot = new Bot(token);
  const store = createStore(token.split(":")[0]);
  bot.store = store; // used by the scheduler (server.js and api/cron.js)

  const allowed = (process.env.ALLOWED_USER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // Only these explicitly configured Telegram IDs bypass dashboard maintenance and user blocks.
  const dashboardAdmins = new Set(
    (process.env.DASHBOARD_ADMIN_TELEGRAM_IDS || "")
      .split(",").map((s) => s.trim()).filter(Boolean),
  );

  bot.use(async (ctx, next) => {
    const user = ctx.from;
    if (user?.id && !user.is_bot) {
      const telegramId = String(user.id);
      const isAdmin = dashboardAdmins.has(telegramId);
      // Do not track or broadcast accounts rejected by the private-bot allowlist.
      const isAllowlisted = !allowed.length || allowed.includes(telegramId) || isAdmin;
      if (!isAllowlisted) return next();
      try {
        await store.recordActivity({
          id: user.id,
          firstName: user.first_name,
          username: user.username,
          chatType: ctx.chat?.type,
          chatId: ctx.chat?.id,
          isMessage: Boolean(ctx.message),
        });
        const [settings, control] = await Promise.all([
          store.getBotSettings(),
          store.getUserControl(user.id),
        ]);
        let blockedReason = "";
        if (!isAdmin && control.blocked) blockedReason = "⛔ Your access to PHANTOM AI has been disabled by its administrator.";
        else if (!isAdmin && settings.maintenance) blockedReason = "🛠 PHANTOM AI is in maintenance mode. Please try again later.";
        const command = ctx.message?.text?.match(/^\/([a-z0-9_]+)/i)?.[1]?.toLowerCase();
        if (!blockedReason && !isAdmin && command && settings.disabledCommands?.includes(command)) {
          blockedReason = "⚙️ The /" + command + " command is temporarily disabled.";
        }
        if (blockedReason) {
          if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: blockedReason, show_alert: true }).catch(() => {});
          else if (ctx.message) await ctx.reply(blockedReason).catch(() => {});
          return;
        }
      } catch (err) {
        console.error("[control middleware]", err?.message || err);
        await store.recordError({ source: "bot-control", message: err?.message || "Control middleware failed" }).catch(() => {});
        // A database outage must not make Telegram completely unusable.
      }
    }
    return next();
  });

  /* ----------------------------- small helpers ----------------------------- */

  const isPrivate = (ctx) => ctx.chat?.type === "private";

  // Groups: only react when mentioned or when someone replies to the bot.
  function shouldRespond(ctx) {
    if (isPrivate(ctx)) return true;
    const text = ctx.message?.text ?? ctx.message?.caption ?? "";
    const mentioned = text.toLowerCase().includes(`@${ctx.me.username.toLowerCase()}`);
    const repliedToMe = ctx.message?.reply_to_message?.from?.id === ctx.me.id;
    return mentioned || repliedToMe;
  }

  const cleanText = (ctx, text = "") => text.replace(new RegExp(`@${ctx.me.username}`, "gi"), "").trim();

  const replyOpts = (ctx) =>
    ctx.message && !isPrivate(ctx) ? { reply_parameters: { message_id: ctx.message.message_id } } : {};

  const repliedText = (ctx) =>
    ctx.message?.reply_to_message?.text ?? ctx.message?.reply_to_message?.caption ?? "";

  async function downloadFile(ctx, fileId) {
    const file = await ctx.api.getFile(fileId);
    const res = await fetch(`https://api.telegram.org/file/bot${ctx.api.token}/${file.file_path}`);
    if (!res.ok) throw new Error(`Telegram file download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  /** Send an AI answer; in private chats it gets Regenerate / Shorter / New chat buttons. */
  const replyAnswer = (ctx, text) =>
    replyLong(ctx, text, replyOpts(ctx), isPrivate(ctx) ? { reply_markup: answerButtons() } : {});

  // Daily usage is counted even when unlimited, so the Owner Control Centre can show real usage.
  const DAILY_LIMIT = Number(process.env.DAILY_MESSAGE_LIMIT || 0);
  async function withinLimit(userId) {
    const [settings, control] = await Promise.all([
      store.getBotSettings(),
      store.getUserControl(userId),
    ]);
    const limit = control.dailyLimit == null ? Number(settings.defaultDailyLimit ?? DAILY_LIMIT) : Number(control.dailyLimit);
    const used = await store.bumpUsage(userId);
    return !limit || used <= limit;
  }
  const limitText = () => `📊 You've reached your daily AI message limit. It resets at midnight UTC.`;

  /** Talk to Gemini with memory + tools and reply. */
  async function askAI(ctx, parts, historyNote) {
    if (!(await withinLimit(ctx.from.id))) return ctx.reply(limitText());
    await ctx.replyWithChatAction("typing");
    try {
      const answer = await chat({
        store,
        userId: ctx.from.id,
        chatId: ctx.chat.id,
        parts,
        historyNote,
        name: ctx.from.first_name,
      });
      await replyAnswer(ctx, answer);
    } catch (err) {
      console.error("[askAI]", err?.message ?? err);
      await store.recordError({ source: "telegram-ai", message: err?.message ?? err }).catch(() => {});
      await ctx.reply(friendlyError(err));
    }
  }

  /** One-off AI task without memory (translate, summarize, fix). */
  async function runTask(ctx, instruction, text) {
    if (!(await withinLimit(ctx.from.id))) return ctx.reply(limitText());
    await ctx.replyWithChatAction("typing");
    try {
      await replyLong(ctx, await oneShot(instruction, text), replyOpts(ctx));
    } catch (err) {
      await store.recordError({ source: "telegram-task", message: err?.message ?? err }).catch(() => {});
      await ctx.reply(friendlyError(err));
    }
  }

  /* --------------------------------- views --------------------------------- */
  // A view = { text, kb }. Commands send them; button presses edit the message in place.

  const viewMain = () => ({
    text: "👻 PHANTOM AI — what would you like to do?",
    kb: kb([
      [["🎭 Personality", "menu:mode"], ["🧠 What I know about you", "menu:facts"]],
      [["⏰ Reminders", "menu:rem"], ["✅ To-do list", "menu:todo"]],
      [["🌅 Daily briefing", "menu:brief"], ["🎮 Games", "menu:games"]],
      [["📝 Notes", "menu:notes"], ["💰 Expenses", "menu:exp"]],
      [["🔁 Habits", "menu:habits"], ["🔔 Alerts", "menu:alerts"]],
      [["👀 Page watches", "menu:watching"], ["🧰 Toolbox", "menu:tools"]],
      [["🧹 New chat", "ai:reset"]],
      [["❓ Help", "menu:help"]],
    ]),
  });

  const viewHelp = () => ({ text: HELP, kb: kb([BACK]) });

  const viewTools = () => ({
    text: "🧰 *PHANTOM TOOLBOX — v3.1.2*\n\n🌦 Live data\n/weather Lagos · /news technology · /price btc · /convert 250 USD NGN\n\n🧠 Knowledge & maths\n/wiki Ada Lovelace · /search latest AI news · /calc (15% of 2000)\n\n🛡️ Safe utilities\n/urlcheck example.com · /hash text · /uuid · /textstats your text\n\n📊 Telegram & account\n/poll Question? | Option A | Option B · /status · /export · /privacy\n\nPersonal settings\n/budget 50000 · /currency NGN",
    kb: kb([BACK]),
  });

  async function viewMode(userId) {
    const p = await store.getProfile(userId);
    const active = resolvePersona(p).key;
    const entries = [
      ...Object.entries(MODES).map(([key, m]) => [key, m.label]),
      ...Object.keys(p.personas).map((key) => [key, `⭐ ${key}`]),
    ];
    const buttons = entries.map(([key, label]) => [`${key === active ? "✅ " : ""}${label}`, `mode:${key}`]);
    return {
      text:
        `🎭 Personality\nActive: ${active}\n\n` +
        `Create your own:\n/persona add pirate | You are a funny pirate. Answer in pirate speak.\n` +
        `Delete one: /persona delete pirate`,
      kb: kb([...chunkRows(buttons, 2), BACK]),
    };
  }

  async function viewFacts(userId) {
    const p = await store.getProfile(userId);
    if (!p.facts.length) {
      return {
        text:
          "🧠 I don't know anything about you yet.\n\nTell me things like “Remember that I'm vegetarian” " +
          "or use /remember <fact>.",
        kb: kb([BACK]),
      };
    }
    const list = p.facts.map((f, i) => `${i + 1}. ${f}`).join("\n");
    const buttons = p.facts.slice(0, 20).map((_, i) => [`🗑 ${i + 1}`, `fact:del:${i}`]);
    return {
      text: `🧠 What I know about you:\n\n${list}\n\nTap a number to delete that fact.`,
      kb: kb([...chunkRows(buttons, 5), BACK]),
    };
  }

  async function viewReminders(userId) {
    if (!store.persistent) return { text: NEEDS_DB, kb: kb([BACK]) };
    const p = await store.getProfile(userId);
    const list = await store.listReminders(userId);
    if (!list.length) {
      return {
        text: "⏰ No reminders.\n\nTry: “Remind me tomorrow at 9am to call mum” or /remind in 30 minutes drink water.",
        kb: kb([BACK]),
      };
    }
    const lines = list
      .map((r, i) => `${i + 1}. ${formatLocal(r.dueAt, p.tz)} — ${r.text}${r.repeat ? ` 🔁 ${REPEAT_LABELS[r.repeat]}` : ""}`)
      .join("\n");
    const buttons = list.slice(0, 20).map((r, i) => [`❌ ${i + 1}`, `rem:del:${r.id}`]);
    return {
      text: `⏰ Your reminders (${p.tz}):\n\n${lines}\n\nTap a number to cancel it.`,
      kb: kb([...chunkRows(buttons, 5), BACK]),
    };
  }

  async function viewTodos(userId) {
    const { todos } = await store.getProfile(userId);
    if (!todos.length) {
      return {
        text: "✅ Your to-do list is empty.\n\nAdd things with /todo buy milk, or just say “add milk to my to-do list”.",
        kb: kb([BACK]),
      };
    }
    const list = todos.map((x, i) => `${x.done ? "✅" : "⬜"} ${i + 1}. ${x.t}`).join("\n");
    const buttons = todos.slice(0, 25).map((x, i) => [`${x.done ? "✅" : "⬜"} ${i + 1}`, `todo:tg:${i}`]);
    const hasDone = todos.some((x) => x.done);
    return {
      text: `✅ To-do list\n\n${list}\n\nTap a number to tick / untick it.`,
      kb: kb([...chunkRows(buttons, 5), [...(hasDone ? [["🧹 Clear done", "todo:clr"]] : []), ["⬅️ Menu", "menu:main"]]]),
    };
  }

  async function viewBriefing(userId) {
    if (!store.persistent) return { text: NEEDS_DB, kb: kb([BACK]) };
    const p = await store.getProfile(userId);
    const b = p.briefing;
    const hhmm = `${String(b.h).padStart(2, "0")}:${String(b.mi).padStart(2, "0")}`;
    const text =
      `🌅 Daily briefing: ${b.on ? "ON ✅" : "OFF"}\n` +
      `Time: ${hhmm} (${p.tz})${p.tzSet ? "" : "  ⚠️ time zone not set, send /timezone Continent/City"}\n` +
      `City (weather): ${b.city || "not set"}\n` +
      `News topics: ${b.topics.length ? b.topics.join(", ") : "top headlines"}\n\n` +
      `Change it:\n/briefing time 07:30\n/briefing city Paris\n/briefing topics tech, football\n` +
      `…or just say “send me a briefing every day at 7am”.`;
    return {
      text,
      kb: kb([[[b.on ? "⏸ Turn off" : "▶️ Turn on", "brief:toggle"], ["📨 Send now", "brief:now"]], BACK]),
    };
  }

  async function show(ctx, view) {
    const opts = { reply_markup: view.kb, link_preview_options: { is_disabled: true }, parse_mode: "Markdown" };
    try {
      await ctx.editMessageText(view.text, opts);
    } catch (err) {
      if (!/not modified/i.test(err?.description ?? err?.message ?? "")) {
        await ctx.reply(view.text, opts);
      }
    }
  }

  /** Route a `g:<game>:<action>:<extra>` button press to the right games.js call. */
  async function routeGame(game, action, extra, chatId, uid) {
    switch (`${game}:${action}`) {
      case "games:menu": return G.viewGames();
      case "triv:menu": return G.viewTriviaMenu();
      case "triv:cat": return G.startTrivia(store, chatId, uid, extra);
      case "triv:a": return G.answerTrivia(store, chatId, uid, Number(extra));
      case "hang:menu": return G.viewHangmanMenu();
      case "hang:cat": return G.startHangman(store, chatId, uid, extra);
      case "hang:g": return G.guessHangman(store, chatId, uid, extra);
      case "ridl:go": return G.viewRiddle(store, chatId, uid);
      case "ridl:reveal": return G.revealRiddle(store, chatId, uid);
      case "emoj:go": return G.viewEmoji();
      case "emoj:rev": return G.revealEmoji(extra);
      case "wyr:go": return G.viewWyr();
      case "td:menu": return G.viewTruthOrDare();
      case "td:truth": return G.viewTruth();
      case "td:dare": return G.viewDare();
      case "joke:go": return G.viewJoke();
      case "quote:go": return G.viewQuote();
      case "fact:go": return G.viewFact();
      case "ball:go": return G.viewEightBall();
      case "num:start": return G.startNumberGame(store, chatId, uid);
      case "num:g": return G.guessNumber(store, chatId, uid, Number(extra));
      case "num:giveup": return G.giveUpNumber(store, chatId);
      case "ttt:start": return G.startTtt(store, chatId, uid);
      case "ttt:m": return G.moveTtt(store, chatId, uid, Number(extra));
      case "rps:menu": return G.viewRpsMenu();
      case "rps:p": return G.playRps(store, uid, extra);
      case "rand:menu": return G.viewRandomMenu();
      case "rand:coin": return G.flipCoin();
      case "rand:dice": return G.rollDice();
      case "rand:num": return G.randomNumber();
      case "rand:card": return G.pickCard();
      case "chain:start": return G.startWordChain(store, chatId);
      case "chain:end": return G.endWordChain(store, chatId);
      case "score:show": return G.viewScoreboard(store, uid);
      default: return G.viewGames();
    }
  }

  /* ------------------------ access control ----------------------- */

  bot.use(async (ctx, next) => {
    if (ctx.message?.text?.startsWith("/id")) return next(); // always allow, so you can find your ID
    if (allowed.length && !allowed.includes(String(ctx.from?.id)) && !dashboardAdmins.has(String(ctx.from?.id))) {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: "🔒 Private bot", show_alert: true });
      else if (isPrivate(ctx)) await ctx.reply("🔒 This is a private bot.");
      return;
    }
    return next();
  });

  /* --------------------------- basic commands -------------------------- */

  bot.command("start", (ctx) =>
    ctx.reply(
      `👻 Hey ${ctx.from?.first_name ?? "there"}! I'm PHANTOM AI, powered by Google Gemini.\n\n` +
        `Ask me anything, send a photo, a voice note or a PDF. I can also check weather, news and prices, create polls, ` +
        `set reminders, remember things about you, export your data and use the new /tools toolbox.\n\n` +
        `Tap /menu for buttons or /help for everything I can do.\n` +
        `First, set your time zone (for reminders): /timezone Europe/London`,
    ),
  );

  bot.command("help", (ctx) => ctx.reply(HELP));
  bot.command("about", (ctx) => ctx.reply("👻 PHANTOM AI v3.1.2\nPowered by Google Gemini.\nBuilt and maintained by PHQNTOM.\n\nOpen the deployed project website for the private Owner Control Centre and browser AI workspace.\nUse /tools for utilities and /help for every command."));
  bot.command("menu", (ctx) => ctx.reply(viewMain().text, { reply_markup: viewMain().kb }));

  bot.command("id", (ctx) => ctx.reply(`🪪 Your user ID: ${ctx.from?.id}\n💬 This chat ID: ${ctx.chat.id}`));

  bot.command("reset", async (ctx) => {
    await store.clearHistory(conversationKey(ctx.chat.id, ctx.from.id));
    return ctx.reply("🧹 Fresh start! (I still remember the facts you saved. Manage them with /facts.)");
  });

  bot.command("time", async (ctx) => {
    const p = await store.getProfile(ctx.from.id);
    const tz = ctx.match.trim() || p.tz;
    if (!isValidTimeZone(tz)) return ctx.reply("Unknown time zone. Try /time Asia/Tokyo or /time America/New_York");
    const now = new Intl.DateTimeFormat("en-GB", { timeZone: tz, dateStyle: "full", timeStyle: "medium" }).format(new Date());
    return ctx.reply(`🕒 ${tz}\n${now}`);
  });

  bot.command("me", async (ctx) => {
    const p = await store.getProfile(ctx.from.id);
    const rems = store.persistent ? (await store.listReminders(ctx.from.id)).length : "n/a";
    const b = p.briefing;
    return ctx.reply(
      `👤 ${p.name ?? ctx.from.first_name}\n` +
        `🌍 Time zone: ${p.tz}${p.tzSet ? "" : " (not set)"}\n` +
        `🎭 Personality: ${resolvePersona(p).key}\n` +
        `🧠 Saved facts: ${p.facts.length}\n` +
        `⏰ Reminders: ${rems}\n` +
        `✅ To-do items: ${p.todos.filter((x) => !x.done).length} open\n` +
        (DAILY_LIMIT ? `📊 AI messages today: ${await store.getUsage(ctx.from.id)} / ${DAILY_LIMIT}\n` : "") +
        `🌅 Briefing: ${b.on ? `on at ${String(b.h).padStart(2, "0")}:${String(b.mi).padStart(2, "0")}` : "off"}\n` +
        `💾 Storage: ${store.persistent ? "permanent (Upstash) ✅" : "temporary, RAM only ⚠️ (connect Upstash)"}`,
    );
  });

  /* -------------------------- PHANTOM v3.1.2 toolbox -------------------------- */
  bot.command("tools",async ctx=>{const v=viewTools();return ctx.reply(v.text,{reply_markup:v.kb,parse_mode:"Markdown"});});
  bot.command("weather",async ctx=>{
    const city=ctx.match.trim();if(!city)return ctx.reply("Usage: /weather Lagos");
    try{const d=await fetchWeather(city),c=d.now,days=d.forecast.slice(0,3).map(x=>x.date+": "+x.conditions+", "+x.min_c+"–"+x.max_c+"°C, rain "+x.rain_chance_percent+"%");
      return ctx.reply("🌦 WEATHER — "+d.place+"\n\nNow: "+c.conditions+"\nTemperature: "+c.temperature_c+"°C (feels like "+c.feels_like_c+"°C)\nHumidity: "+c.humidity_percent+"% · Wind: "+c.wind_kmh+" km/h\n\n3-day outlook\n"+days.join("\n"));
    }catch(e){return ctx.reply("⚠️ Weather lookup failed: "+e.message);}
  });
  bot.command("news",async ctx=>{
    const topic=ctx.match.trim();try{const items=await fetchNews(topic||null,5);if(!items.length)return ctx.reply("📰 No headlines came back.");
      return ctx.reply("📰 "+(topic?"NEWS — "+topic:"TOP HEADLINES")+"\n\n"+items.map((x,i)=>(i+1)+". "+x.title+(x.source?" — "+x.source:"")+(x.link?"\n"+x.link:"")).join("\n\n"));
    }catch(e){return ctx.reply("⚠️ News lookup failed: "+e.message);}
  });
  bot.command("price",async ctx=>{
    const asset=ctx.match.trim();if(!asset)return ctx.reply("Usage: /price btc, /price ethereum/ngn or /price usd/ngn");
    try{const d=await getAssetPrice(asset);return ctx.reply("💹 "+d.label+": "+Number(d.price).toLocaleString("en-US",{maximumFractionDigits:8})+(d.unit?" "+d.unit:"")+"\nSource: CoinGecko / ExchangeRate API. Live quote; not investment advice.");}
    catch(e){return ctx.reply("⚠️ Price lookup failed: "+e.message);}
  });
  bot.command("convert",async ctx=>{
    const m=ctx.match.trim().match(/^(.+?)\s+([a-z]{3})\s+(?:to\s+)?([a-z]{3})$/i);
    if(!m)return ctx.reply("Usage: /convert 250 USD NGN (also accepts 5k or 1.5m)");
    const amount=parseAmount(m[1]);if(!amount)return ctx.reply("Enter a valid positive amount.");
    try{const d=await convertCurrency(amount,m[2],m[3]);return ctx.reply("💱 "+d.amount.toLocaleString("en-US")+" "+d.from+" = "+d.result.toLocaleString("en-US",{maximumFractionDigits:4})+" "+d.to+"\nRate: 1 "+d.from+" = "+d.rate+" "+d.to+(d.rates_updated?"\nUpdated: "+d.rates_updated:""));}
    catch(e){return ctx.reply("⚠️ Conversion failed: "+e.message);}
  });
  bot.command("calc",ctx=>{
    const q=ctx.match.trim();if(!q)return ctx.reply("Usage: /calc (1250 * 12) + 15% of 2000");
    try{return ctx.reply("🧮 "+q+" = "+calculate(q).toLocaleString("en-US",{maximumFractionDigits:10}));}
    catch(e){return ctx.reply("⚠️ "+e.message);}
  });
  bot.command("wiki",async ctx=>{
    const q=ctx.match.trim();if(!q)return ctx.reply("Usage: /wiki Ada Lovelace");
    try{const d=await lookupWikipedia(q);return ctx.reply(("📚 "+d.title+"\n\n"+d.summary+(d.url?"\n\n"+d.url:"")).slice(0,3900),{link_preview_options:{is_disabled:true}});}
    catch(e){return ctx.reply("⚠️ Wikipedia lookup failed: "+e.message);}
  });
  bot.command("search",async ctx=>{
    const q=ctx.match.trim();if(!q)return ctx.reply("Usage: /search latest technology news");
    try{const d=await searchWeb(q),items=(d.results||[]).slice(0,5).map((x,i)=>(i+1)+". "+x.title+"\n"+x.url+(x.snippet?"\n"+x.snippet:""));
      return ctx.reply(("🔎 "+(d.answer||"Search results")+(items.length?"\n\n"+items.join("\n\n"):"")).slice(0,3900),{link_preview_options:{is_disabled:true}});
    }catch(e){return ctx.reply("⚠️ "+e.message);}
  });
  bot.command("urlcheck",async ctx=>{
    const raw=ctx.match.trim()||repliedText(ctx);if(!raw)return ctx.reply("Usage: /urlcheck example.com (or reply to a message)");
    const url=raw.match(/https?:\/\/[^\s]+/i)?.[0]||raw.split(/\s/u)[0];
    try{const d=inspectUrl(url),lines=d.findings.length?d.findings.map(x=>(x.level==="high"?"🔴 ":x.level==="medium"?"🟠 ":"🟡 ")+x.text):["✅ No obvious warning patterns found."];
      return ctx.reply("🛡️ URL CHECK — "+d.risk.toUpperCase()+" RISK\n"+d.hostname+"\n\n"+lines.join("\n")+"\n\n"+d.note,{link_preview_options:{is_disabled:true}});
    }catch(e){return ctx.reply("⚠️ "+e.message);}
  });
  bot.command("hash",async ctx=>{const q=ctx.match.trim()||repliedText(ctx);if(!q)return ctx.reply("Usage: /hash some text (or reply to a message)");return ctx.reply("🔐 SHA-256\n\n"+sha256(q)+"\n\nOne-way text fingerprint, not encryption.");});
  bot.command("uuid",ctx=>ctx.reply("🧩 "+createUuid()));
  bot.command("textstats",async ctx=>{
    const q=ctx.match.trim()||repliedText(ctx);if(!q)return ctx.reply("Usage: /textstats paste text here (or reply to a message)");
    const d=textStats(q);return ctx.reply("📝 TEXT STATS\n\nWords: "+d.words+"\nCharacters: "+d.characters+"\nCharacters (no spaces): "+d.charactersNoSpaces+"\nSentences: "+d.sentences+"\nParagraphs: "+d.paragraphs+"\nEstimated reading time: "+d.readingMinutes+" min");
  });
  bot.command("poll",async ctx=>{
    const parts=ctx.match.split("|").map(x=>x.trim()).filter(Boolean);
    if(parts.length<3||parts.length>11)return ctx.reply("Usage: /poll Your question? | Option A | Option B (up to 10 options)");
    const [q,...options]=parts;if(q.length>300||options.some(x=>x.length>100))return ctx.reply("Keep the question under 300 characters and each option under 100.");
    try{return await ctx.api.sendPoll(ctx.chat.id,q,options,{is_anonymous:false});}catch(e){return ctx.reply("⚠️ Could not create the poll: "+e.message);}
  });
  bot.command("status",async ctx=>{
    const m=process.memoryUsage(),p=await store.getProfile(ctx.from.id),u=Math.floor(process.uptime());
    return ctx.reply("🛰️ PHANTOM AI v3.1.2 STATUS\n\nRuntime: online ✅\nNode.js: "+process.version+"\nUptime: "+Math.floor(u/3600)+"h "+Math.floor((u%3600)/60)+"m "+(u%60)+"s\nMemory: "+(m.rss/1048576).toFixed(1)+" MB RSS\nStorage: "+(store.persistent?"Upstash persistent ✅":"RAM only ⚠️")+"\nYour mode: "+resolvePersona(p).key+"\nAI model: "+(process.env.GEMINI_MODEL||"gemini-3.5-flash"));
  });
  bot.command("export",async ctx=>{
    if(!isPrivate(ctx))return ctx.reply("🔒 For privacy, use /export in your private chat with PHANTOM.");
    await ctx.replyWithChatAction("upload_document");
    try{
      const id=ctx.from.id,data={format:"PHANTOM AI personal data export",version:"3.1.2",exportedAt:new Date().toISOString(),
        profile:await store.getProfile(id),privateChatHistory:await store.getHistory(id),
        notes:await store.getDoc("notes",id,[]),expenses:await store.getDoc("expenses",id,[]),habits:await store.getDoc("habits",id,[]),
        priceAlerts:await store.getDoc("alerts",id,[]),watchedPages:await store.getDoc("watches",id,[]),
        reminders:store.persistent?await store.listReminders(id):[],aiMessagesToday:await store.getUsage(id),
        exclusions:"Group-chat histories and server/API credentials are not included."};
      const json=JSON.stringify(data,null,2);if(Buffer.byteLength(json,"utf8")>18*1024*1024)return ctx.reply("📦 Your export is too large for a Telegram document.");
      return ctx.replyWithDocument(new InputFile(Buffer.from(json,"utf8"),"PHANTOM-AI-personal-backup.json"),{caption:"📦 Your PHANTOM AI v3.1.2 personal data backup. Keep this file private."});
    }catch(e){return ctx.reply("⚠️ Export failed: "+e.message);}
  });
  bot.command("privacy",ctx=>ctx.reply("🔐 PHANTOM PRIVACY\n\n• Saved facts, settings, tasks, notes, expenses, habits and reminders belong to your bot account.\n• Conversation history is used for context. Group history is separated per member.\n• /export creates a private JSON backup of profile and personal records.\n• /reset clears current conversation history. /forget all removes saved facts.\n• Do not send passwords, API keys or secrets to an AI bot.\n\nUse /me to check whether Upstash storage is connected."));
  bot.command("budget",async ctx=>{
    const arg=ctx.match.trim(),p=await store.getProfile(ctx.from.id);
    if(!arg)return ctx.reply("🎯 Monthly budget: "+(p.budget?fmtMoney(p.budget,p.currency):"not set")+"\nSet /budget 50000. Use /budget 0 to clear.");
    const amount=parseAmount(arg);if(amount===null&&arg!=="0")return ctx.reply("Usage: /budget 50000 or /budget 0 to clear.");
    p.budget=arg==="0"?0:amount;await store.saveProfile(ctx.from.id,p);
    return ctx.reply(p.budget?"✅ Monthly budget set to "+fmtMoney(p.budget,p.currency):"✅ Monthly budget cleared.");
  });
  bot.command("currency",async ctx=>{
    const value=ctx.match.trim(),p=await store.getProfile(ctx.from.id);
    if(!value)return ctx.reply("💱 Display currency: "+(p.currency||"not set")+"\nExample: /currency NGN or /currency ₦");
    if(!/^[A-Za-z]{3}$/.test(value)&&!/^[$₦£€]$/u.test(value))return ctx.reply("Use a three-letter currency code or one symbol such as ₦.");
    p.currency=value.toUpperCase();await store.saveProfile(ctx.from.id,p);return ctx.reply("✅ Expense display currency set to "+p.currency+".");
  });

  /* ------------------------------ time zone ---------------------------- */

  bot.command("timezone", async (ctx) => {
    const arg = ctx.match.trim();
    const p = await store.getProfile(ctx.from.id);
    if (!arg) {
      return ctx.reply(
        `🌍 Your time zone: ${p.tz}${p.tzSet ? "" : " (not set yet)"}\n\n` +
          `Set it with /timezone Continent/City, for example:\n/timezone Africa/Lagos\n/timezone Europe/London\n` +
          `/timezone America/New_York\n\nOr just tell me where you live.`,
      );
    }
    if (!isValidTimeZone(arg)) {
      return ctx.reply("❓ I don't know that time zone. Use the form Continent/City, e.g. Europe/Paris or Asia/Dubai.");
    }
    const canonical = new Intl.DateTimeFormat("en", { timeZone: arg }).resolvedOptions().timeZone;
    await store.setTimezone(ctx.from.id, canonical);
    const now = new Intl.DateTimeFormat("en-GB", { timeZone: canonical, timeStyle: "short", dateStyle: "medium" }).format(new Date());
    return ctx.reply(`✅ Time zone set to ${canonical}. Your local time is ${now}.`);
  });

  /* ---------------------- personalities (modes/personas) --------------------- */

  bot.command("mode", async (ctx) => {
    const wanted = ctx.match.trim().toLowerCase();
    if (!wanted) {
      const v = await viewMode(ctx.from.id);
      return ctx.reply(v.text, { reply_markup: v.kb });
    }
    const p = await store.getProfile(ctx.from.id);
    if (!MODES[wanted] && !p.personas[wanted]) {
      return ctx.reply("I don't know that personality. Send /mode to see the buttons.");
    }
    p.mode = wanted;
    await store.saveProfile(ctx.from.id, p);
    return ctx.reply(`✅ Personality: ${wanted}`);
  });

  bot.command("persona", async (ctx) => {
    const arg = ctx.match.trim();
    const p = await store.getProfile(ctx.from.id);

    const add = arg.match(/^add\s+([^|]+)\|([\s\S]+)$/i);
    if (add) {
      const name = add[1].trim().toLowerCase().replace(/\s+/g, "-");
      const prompt = add[2].trim().slice(0, 1500);
      if (!PERSONA_NAME.test(name)) return ctx.reply("Name must be 1-20 characters: letters, numbers, - or _.");
      if (MODES[name]) return ctx.reply(`“${name}” is a built-in personality. Pick another name.`);
      if (!p.personas[name] && Object.keys(p.personas).length >= 10) return ctx.reply("You can have up to 10 custom personas. Delete one first.");
      p.personas[name] = prompt;
      p.mode = name;
      await store.saveProfile(ctx.from.id, p);
      return ctx.reply(`⭐ Persona “${name}” saved and activated. Switch any time with /mode.`);
    }

    const del = arg.match(/^(?:delete|remove)\s+(\S+)$/i);
    if (del) {
      const name = del[1].toLowerCase();
      if (!p.personas[name]) return ctx.reply("No custom persona with that name.");
      delete p.personas[name];
      if (p.mode === name) p.mode = "assistant";
      await store.saveProfile(ctx.from.id, p);
      return ctx.reply(`🗑 Persona “${name}” deleted.`);
    }

    const names = Object.keys(p.personas);
    return ctx.reply(
      `⭐ Your custom personas: ${names.length ? names.join(", ") : "none yet"}\n\n` +
        `Create:\n/persona add <name> | <instructions>\nExample:\n/persona add pirate | You are a funny pirate. Answer in pirate speak.\n\n` +
        `Delete: /persona delete <name>\nSwitch: /mode`,
    );
  });

  /* ------------------------------ saved facts ------------------------------ */

  bot.command("remember", async (ctx) => {
    const fact = ctx.match.trim() || repliedText(ctx);
    if (!fact) return ctx.reply("Usage: /remember <something about you>\nExample: /remember I'm vegetarian");
    const facts = await store.addFact(ctx.from.id, fact);
    return ctx.reply(`🧠 Saved! I now know ${facts.length} thing${facts.length === 1 ? "" : "s"} about you. See them with /facts.`);
  });

  bot.command("facts", async (ctx) => {
    const v = await viewFacts(ctx.from.id);
    return ctx.reply(v.text, { reply_markup: v.kb });
  });

  bot.command("forget", async (ctx) => {
    const arg = ctx.match.trim().toLowerCase();
    const p = await store.getProfile(ctx.from.id);
    if (arg === "all") {
      p.facts = [];
      await store.saveProfile(ctx.from.id, p);
      return ctx.reply("🗑 I forgot everything I knew about you.");
    }
    const n = Number(arg);
    if (!Number.isInteger(n) || n < 1 || n > p.facts.length) {
      return ctx.reply("Usage: /forget <number> or /forget all. See the numbers with /facts.");
    }
    const removed = await store.removeFact(ctx.from.id, n - 1);
    return ctx.reply(`🗑 Forgot: ${removed}`);
  });

  /* ------------------------------- reminders ------------------------------- */

  bot.command("remind", async (ctx) => {
    const arg = ctx.match.trim();
    if (!arg) {
      return ctx.reply("Usage: /remind <when and what>\nExamples:\n/remind in 30 minutes drink water\n/remind tomorrow 9am call mum");
    }
    if (!store.persistent) return ctx.reply(NEEDS_DB);
    return askAI(ctx, [{ text: `Set a reminder: ${arg}` }]);
  });

  bot.command("reminders", async (ctx) => {
    const v = await viewReminders(ctx.from.id);
    return ctx.reply(v.text, { reply_markup: v.kb });
  });

  /* -------------------------------- to-do list ------------------------------- */

  bot.command("todo", async (ctx) => {
    const arg = ctx.match.trim();
    const uid = ctx.from.id;
    const showList = async () => {
      const v = await viewTodos(uid);
      return ctx.reply(v.text, { reply_markup: v.kb });
    };
    try {
      if (!arg) return showList();

      const act = arg.match(/^(done|check|del|delete|remove)\s+(\d+)$/i);
      if (act) {
        const i = Number(act[2]) - 1;
        const isDone = /^(done|check)$/i.test(act[1]);
        const hit = isDone ? await store.setTodoDone(uid, i, true) : await store.removeTodo(uid, i);
        if (!hit) return ctx.reply("There's no item with that number. Send /todo to see the list.");
        return showList();
      }
      if (/^clear$/i.test(arg)) {
        const n = await store.clearDoneTodos(uid);
        await ctx.reply(`🧹 Removed ${n} finished item${n === 1 ? "" : "s"}.`);
        return showList();
      }
      await store.addTodo(uid, arg.replace(/^add\s+/i, ""));
      return showList();
    } catch (err) {
      return ctx.reply(`⚠️ ${err.message}`);
    }
  });

  /* ------------------------------ daily briefing ---------------------------- */

  bot.command("briefing", async (ctx) => {
    if (!store.persistent) return ctx.reply(NEEDS_DB);
    const arg = ctx.match.trim();
    const [sub = "", ...rest] = arg.split(/\s+/);
    const value = rest.join(" ").trim();
    const uid = ctx.from.id;

    try {
      switch (sub.toLowerCase()) {
        case "": {
          const v = await viewBriefing(uid);
          return ctx.reply(v.text, { reply_markup: v.kb });
        }
        case "on":
        case "off": {
          await store.configureBriefing(uid, { on: sub.toLowerCase() === "on" });
          const v = await viewBriefing(uid);
          return ctx.reply(v.text, { reply_markup: v.kb });
        }
        case "time": {
          const t = parseHHMM(value);
          if (!t) return ctx.reply("Use a time like 07:30 or 7am. Example: /briefing time 07:30");
          await store.configureBriefing(uid, { h: t.h, mi: t.mi, on: true });
          const v = await viewBriefing(uid);
          return ctx.reply(v.text, { reply_markup: v.kb });
        }
        case "city": {
          if (!value) return ctx.reply("Example: /briefing city Paris");
          await store.configureBriefing(uid, { city: value.slice(0, 80) });
          const v = await viewBriefing(uid);
          return ctx.reply(v.text, { reply_markup: v.kb });
        }
        case "topics": {
          const topics = value.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 5);
          await store.configureBriefing(uid, { topics });
          const v = await viewBriefing(uid);
          return ctx.reply(v.text, { reply_markup: v.kb });
        }
        case "now": {
          await ctx.replyWithChatAction("typing");
          const p = await store.getProfile(uid);
          return sendLongTo(ctx.api, ctx.chat.id, `🌅 ${await buildBriefing(store, uid, p)}`);
        }
        default:
          return ctx.reply("Try /briefing, /briefing on, /briefing off, /briefing time 07:30, /briefing city Paris, /briefing topics tech, football or /briefing now");
      }
    } catch (err) {
      console.error("[briefing]", err?.message ?? err);
      return ctx.reply(friendlyError(err));
    }
  });

  /* --------------------------- one-off AI commands --------------------------- */

  bot.command("translate", async (ctx) => {
    const arg = ctx.match.trim();
    const replied = repliedText(ctx);
    let lang;
    let text;

    if (replied && arg && !/\s/.test(arg)) {
      lang = arg;
      text = replied;
    } else {
      const m = arg.match(/^(\S+)\s+([\s\S]+)$/);
      if (m) [, lang, text] = m;
    }

    if (!lang || !text) {
      return ctx.reply("Usage:\n/translate french Good morning\nor reply to any message with /translate spanish");
    }
    return runTask(
      ctx,
      `You are a professional translator. Translate the user's text into ${lang}. ` +
        `Keep the tone and formatting. Output ONLY the translation, nothing else.`,
      text,
    );
  });

  bot.command("summarize", async (ctx) => {
    const text = ctx.match.trim() || repliedText(ctx);
    if (!text) return ctx.reply("Usage: /summarize <text> — or reply to a message with /summarize");
    return runTask(
      ctx,
      "Summarize the user's text. Start with a one-line TL;DR, then up to 5 short bullet points with the key facts. " +
        "Use the same language as the text.",
      text,
    );
  });

  bot.command("fix", async (ctx) => {
    const text = ctx.match.trim() || repliedText(ctx);
    if (!text) return ctx.reply("Usage: /fix <text> — or reply to a message with /fix");
    return runTask(
      ctx,
      "Fix the grammar, spelling and punctuation of the user's text. Keep the meaning, tone and language. " +
        "Output ONLY the corrected text.",
      text,
    );
  });

  /* -------------------------------- voice output ------------------------------- */

  bot.command("speak", async (ctx) => {
    const raw = ctx.match.trim() || repliedText(ctx);
    if (!raw) {
      return ctx.reply("Usage: /speak <text>\nReply to a message with /speak, or choose a voice: /speak Puck | Hello there!");
    }
    let text = raw;
    let voice = process.env.GEMINI_TTS_VOICE || "Kore";
    const selected = raw.match(/^([a-z0-9_-]+)\s*\|\s*([\s\S]+)$/i);
    if (selected) {
      voice = selected[1];
      text = selected[2].trim();
    }
    if (!isSupportedVoice(voice)) return ctx.reply("Unknown voice. Choose one of: " + SPEAK_VOICES.join(", "));
    if (text.length > 3000) return ctx.reply("✂️ Keep the text under 3,000 characters.");
    if (!(await withinLimit(ctx.from.id))) return ctx.reply(limitText());

    await ctx.replyWithChatAction("upload_document");
    try {
      const audio = await generateSpeech(text, { voice, style: "Warm, natural, clear conversational delivery." });
      return ctx.replyWithDocument(new InputFile(audio, "PHANTOM-AI-" + voice + ".wav"), {
        caption: "🎙️ PHANTOM AI voice · " + voice,
        ...replyOpts(ctx),
      });
    } catch (err) {
      console.error("[speak]", err && err.message ? err.message : err);
      return ctx.reply(friendlySpeechError(err));
    }
  });

  /* ----------------------------------- games ---------------------------------- */

  bot.command("games", async (ctx) => {
    const v = G.viewGames();
    return ctx.reply(v.text, { reply_markup: v.kb, parse_mode: "Markdown" });
  });

  /* ----------------------------------- notes ----------------------------------- */

  bot.command("note", async (ctx) => {
    const text = ctx.match.trim();
    if (!text) {
      const v = await viewNotes(store, ctx.from.id);
      return ctx.reply(v.text, { reply_markup: v.kb });
    }
    try {
      await addNote(store, ctx.from.id, text);
      return ctx.reply("📝 Saved. See all with /notes.");
    } catch (err) {
      return ctx.reply(`⚠️ ${err.message}`);
    }
  });

  bot.command("notes", async (ctx) => {
    const v = await viewNotes(store, ctx.from.id);
    return ctx.reply(v.text, { reply_markup: v.kb });
  });

  bot.command("findnote", async (ctx) => {
    const q = ctx.match.trim();
    if (!q) return ctx.reply("Usage: /findnote <word>");
    const v = await viewNoteSearch(store, ctx.from.id, q);
    return ctx.reply(v.text, { reply_markup: v.kb });
  });

  /* --------------------------------- expenses --------------------------------- */

  bot.command("spent", async (ctx) => {
    const arg = ctx.match.trim();
    if (!arg) {
      const v = await viewExpenses(store, ctx.from.id, await store.getProfile(ctx.from.id));
      return ctx.reply(v.text, { reply_markup: v.kb, parse_mode: "Markdown" });
    }
    const m = arg.match(/^(\S+)\s*(.*)$/);
    const amount = m ? parseAmount(m[1]) : null;
    if (!amount) return ctx.reply("Usage: /spent 5000 lunch (also accepts 5k, 1.5k, 2m)");
    try {
      await addExpense(store, ctx.from.id, { amount, text: m[2] });
      return ctx.reply(`💰 Logged ${fmtMoney(amount, (await store.getProfile(ctx.from.id)).currency)}. See /expenses for a summary.`);
    } catch (err) {
      return ctx.reply(`⚠️ ${err.message}`);
    }
  });

  bot.command("expenses", async (ctx) => {
    const p = await store.getProfile(ctx.from.id);
    const v = await viewExpenses(store, ctx.from.id, p);
    return ctx.reply(v.text, { reply_markup: v.kb, parse_mode: "Markdown" });
  });

  /* ----------------------------------- habits ---------------------------------- */

  bot.command("habit", async (ctx) => {
    const arg = ctx.match.trim();
    const uid = ctx.from.id;
    const add = arg.match(/^add\s+(.+)$/i);
    const del = arg.match(/^(?:del|delete|remove)\s+(\d+)$/i);
    try {
      if (add) {
        await addHabit(store, uid, add[1]);
        return ctx.reply(`🔁 Tracking “${add[1].trim()}”. See /habits.`);
      }
      if (del) {
        const removed = await removeHabit(store, uid, Number(del[1]) - 1);
        return ctx.reply(removed ? `🗑 Stopped tracking “${removed.n}”.` : "No habit with that number.");
      }
      const p = await store.getProfile(uid);
      const v = await viewHabits(store, uid, p.tz);
      return ctx.reply(v.text, { reply_markup: v.kb, parse_mode: "Markdown" });
    } catch (err) {
      return ctx.reply(`⚠️ ${err.message}`);
    }
  });

  bot.command("habits", async (ctx) => {
    const p = await store.getProfile(ctx.from.id);
    const v = await viewHabits(store, ctx.from.id, p.tz);
    return ctx.reply(v.text, { reply_markup: v.kb, parse_mode: "Markdown" });
  });

  /* ------------------------------ alerts & watches ------------------------------ */

  bot.command("alerts", async (ctx) => {
    if (!store.persistent) return ctx.reply(NEEDS_DB);
    const v = await viewAlerts(store, ctx.from.id);
    return ctx.reply(v.text, { reply_markup: v.kb });
  });

  bot.command("watching", async (ctx) => {
    if (!store.persistent) return ctx.reply(NEEDS_DB);
    const v = await viewWatches(store, ctx.from.id);
    return ctx.reply(v.text, { reply_markup: v.kb });
  });

  /* ------------------------------- button presses ---------------------------- */

  bot.on("callback_query:data", async (ctx) => {
    const [ns, a, b, c] = ctx.callbackQuery.data.split(":");
    const uid = ctx.from.id;
    const chatId = ctx.chat?.id ?? uid;
    const clearButtons = () => ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }).catch(() => {});

    try {
      /* ---- buttons under AI answers ---- */
      if (ns === "ai") {
        if (a === "reset") {
          await store.clearHistory(conversationKey(chatId, uid));
          await ctx.answerCallbackQuery({ text: "🧹 Fresh chat" });
          await clearButtons();
          return;
        }
        if (!(await withinLimit(uid))) return ctx.answerCallbackQuery({ text: limitText(), show_alert: true });
        await ctx.answerCallbackQuery({ text: a === "regen" ? "🔄 Regenerating…" : "✂️ Shortening…" });
        await clearButtons();
        await ctx.replyWithChatAction("typing");
        const name = ctx.from.first_name;
        const answer =
          a === "regen"
            ? await regenerate({ store, userId: uid, chatId, name })
            : await chat({
                store, userId: uid, chatId, name,
                parts: [{ text: "Rewrite your previous answer much shorter, keeping only the essentials." }],
              });
        if (answer === null) return ctx.reply("I can only regenerate text answers. Please ask again.");
        return replyAnswer(ctx, answer);
      }

      /* ---- menus ---- */
      if (ns === "menu") {
        const p = await store.getProfile(uid);
        const views = {
          main: viewMain, help: viewHelp, mode: () => viewMode(uid), facts: () => viewFacts(uid),
          rem: () => viewReminders(uid), todo: () => viewTodos(uid), brief: () => viewBriefing(uid),
          games: G.viewGames, notes: () => viewNotes(store, uid), exp: () => viewExpenses(store, uid, p),
          habits: () => viewHabits(store, uid, p.tz), alerts: () => viewAlerts(store, uid),
          watching: () => viewWatches(store, uid), tools: viewTools,
        };
        await ctx.answerCallbackQuery();
        return show(ctx, await (views[a] ?? viewMain)());
      }

      /* ---- games ---- */
      if (ns === "g") {
        if (a === "noop") return ctx.answerCallbackQuery();
        await ctx.answerCallbackQuery();
        const view = await routeGame(a, b, c, chatId, uid);
        if (view) return show(ctx, view);
        return;
      }

      /* ---- notes ---- */
      if (ns === "note" && a === "del") {
        await deleteNote(store, uid, b);
        await ctx.answerCallbackQuery({ text: "🗑 Deleted" });
        return show(ctx, await viewNotes(store, uid));
      }

      /* ---- habits ---- */
      if (ns === "habit" && a === "tg") {
        await checkHabit(store, uid, b, (await store.getProfile(uid)).tz);
        await ctx.answerCallbackQuery({ text: "✅ Marked" });
        return show(ctx, await viewHabits(store, uid, (await store.getProfile(uid)).tz));
      }

      /* ---- expenses period switcher ---- */
      if (ns === "exp" && a === "p") {
        const p2 = await store.getProfile(uid);
        await ctx.answerCallbackQuery();
        return show(ctx, await viewExpenses(store, uid, p2, b));
      }

      /* ---- price alerts ---- */
      if (ns === "alert" && a === "del") {
        await removeAlert(store, uid, b);
        await ctx.answerCallbackQuery({ text: "❌ Cancelled" });
        return show(ctx, await viewAlerts(store, uid));
      }

      /* ---- page watches ---- */
      if (ns === "watch" && a === "del") {
        await removeWatch(store, uid, b);
        await ctx.answerCallbackQuery({ text: "❌ Stopped" });
        return show(ctx, await viewWatches(store, uid));
      }

      if (ns === "mode") {
        const p = await store.getProfile(uid);
        if (!MODES[a] && !p.personas[a]) return ctx.answerCallbackQuery({ text: "Unknown personality" });
        p.mode = a;
        await store.saveProfile(uid, p);
        await ctx.answerCallbackQuery({ text: `✅ ${a}` });
        return show(ctx, await viewMode(uid));
      }

      if (ns === "fact" && a === "del") {
        await store.removeFact(uid, Number(b));
        await ctx.answerCallbackQuery({ text: "🗑 Deleted" });
        return show(ctx, await viewFacts(uid));
      }

      if (ns === "todo") {
        if (a === "tg") await store.setTodoDone(uid, Number(b));
        else if (a === "clr") await store.clearDoneTodos(uid);
        await ctx.answerCallbackQuery();
        return show(ctx, await viewTodos(uid));
      }

      if (ns === "rem" && a === "del") {
        await store.cancelReminder(uid, b);
        await ctx.answerCallbackQuery({ text: "❌ Cancelled" });
        return show(ctx, await viewReminders(uid));
      }

      if (ns === "brief") {
        if (!store.persistent) return ctx.answerCallbackQuery({ text: "Connect Upstash first (see README)", show_alert: true });
        if (a === "toggle") {
          const p = await store.getProfile(uid);
          await store.configureBriefing(uid, { on: !p.briefing.on });
          await ctx.answerCallbackQuery({ text: p.briefing.on ? "⏸ Off" : "▶️ On" });
          return show(ctx, await viewBriefing(uid));
        }
        if (a === "now") {
          await ctx.answerCallbackQuery({ text: "📨 Preparing…" });
          await ctx.replyWithChatAction("typing");
          const p = await store.getProfile(uid);
          return sendLongTo(ctx.api, chatId, `🌅 ${await buildBriefing(store, uid, p)}`);
        }
      }

      await ctx.answerCallbackQuery();
    } catch (err) {
      console.error("[callback]", err?.message ?? err);
      await ctx.answerCallbackQuery({ text: "Something went wrong" }).catch(() => {});
      await ctx.reply(friendlyError(err)).catch(() => {});
    }
  });

  /* ------------------------ normal messages ---------------------- */

  bot.on("message:text", async (ctx) => {
    const raw = ctx.message.text;

    if (raw.startsWith("/")) {
      if (isPrivate(ctx)) await ctx.reply("🤔 Unknown command. Try /help");
      return;
    }
    // Active chat games accept plain-text moves in groups; normal group chat still needs a mention/reply.
    const game = await G.loadGame(store, ctx.chat.id);
    const gameAcceptsPlainText = game?.kind === "number" || game?.kind === "chain";
    if (!shouldRespond(ctx) && !gameAcceptsPlainText) return;

    const text = cleanText(ctx, raw);
    if (!text) return;

    // An active game in this chat intercepts plain text before it reaches the AI.
    if (game?.kind === "number") {
      if (/^-?\d+$/.test(text.trim())) {
        const v = await G.guessNumber(store, ctx.chat.id, ctx.from.id, Number(text.trim()));
        if (v) return ctx.reply(v.text, { reply_markup: v.kb, parse_mode: "Markdown", ...replyOpts(ctx) });
      } else if (!shouldRespond(ctx)) return;
    }
    if (game?.kind === "chain") {
      const v = await G.tryWordChain(store, ctx.chat.id, ctx.from.id, text);
      if (v) return ctx.reply(v.text, { reply_markup: v.kb, parse_mode: "Markdown", ...replyOpts(ctx) });
      if (!shouldRespond(ctx)) return;
    }

    // If the user replies to someone else's message, give Gemini that message as context.
    const quoted = repliedText(ctx);
    const repliedToMe = ctx.message.reply_to_message?.from?.id === ctx.me.id;
    const prompt =
      quoted && !repliedToMe ? `Context (the message I'm replying to):\n"""\n${quoted}\n"""\n\n${text}` : text;

    await askAI(ctx, [{ text: prompt }]);
  });

  // Photos, voice notes and files all go through the same path.
  async function handleMedia(ctx, { fileId, mimeType, size, defaultPrompt, label }) {
    if (!shouldRespond(ctx)) return;
    if (size && size > MAX_FILE_BYTES) {
      return ctx.reply("📦 That file is too big for me (limit is about 15 MB).");
    }

    await ctx.replyWithChatAction("typing");
    try {
      const buf = await downloadFile(ctx, fileId);
      const userText = cleanText(ctx, ctx.message.caption) || defaultPrompt;

      const filePart = mimeType.startsWith("text/")
        ? { text: `File content:\n${buf.toString("utf8").slice(0, 100_000)}` }
        : { inlineData: { mimeType, data: buf.toString("base64") } };

      await askAI(ctx, [filePart, { text: userText }], `[User sent ${label}] ${userText}`);
    } catch (err) {
      console.error("[media]", err);
      await ctx.reply(friendlyError(err));
    }
  }

  bot.on("message:photo", (ctx) =>
    handleMedia(ctx, {
      fileId: ctx.message.photo.at(-1).file_id, // biggest size
      size: ctx.message.photo.at(-1).file_size,
      mimeType: "image/jpeg",
      defaultPrompt: "Describe this image in detail and tell me anything interesting or useful about it.",
      label: "a photo",
    }),
  );

  bot.on("message:voice", (ctx) =>
    handleMedia(ctx, {
      fileId: ctx.message.voice.file_id,
      size: ctx.message.voice.file_size,
      mimeType: ctx.message.voice.mime_type || "audio/ogg",
      defaultPrompt: "Listen to this voice message and reply to it naturally, in the speaker's language.",
      label: "a voice message",
    }),
  );

  bot.on("message:document", (ctx) => {
    const doc = ctx.message.document;
    const mime = doc.mime_type || "";
    const ok = mime === "application/pdf" || mime.startsWith("image/") || mime.startsWith("text/");
    if (!ok) {
      return isPrivate(ctx) ? ctx.reply("📄 I can read PDFs, images and plain-text files.") : undefined;
    }
    return handleMedia(ctx, {
      fileId: doc.file_id,
      size: doc.file_size,
      mimeType: mime,
      defaultPrompt: "Summarize this file and point out the most important parts.",
      label: `a file (${doc.file_name ?? mime})`,
    });
  });

  bot.catch((err) => console.error("[bot] unhandled error:", err.error ?? err));

  return bot;
}

/* ------------------- webhook processing (shared) ------------------- */

const initialized = new WeakSet();
const seenUpdates = new Set(); // protects against Telegram re-delivering the same update

export async function processUpdate(bot, update) {
  if (!update || typeof update.update_id !== "number") return;

  if (seenUpdates.has(update.update_id)) return;
  seenUpdates.add(update.update_id);
  if (seenUpdates.size > 500) seenUpdates.delete(seenUpdates.values().next().value);

  if (!initialized.has(bot)) {
    await bot.init(); // fetches bot username etc. once
    initialized.add(bot);
  }
  await bot.handleUpdate(update);
}
