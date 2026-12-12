// src/ai.js — everything that talks to Google Gemini (chat, memory, personas, function calling)
import { GoogleGenAI } from "@google/genai";
import { toolDeclarations, runTool } from "./tools.js";
import { nowLocalIso } from "./timeutil.js";

const getModel = () => process.env.GEMINI_MODEL || "gemini-3.5-flash";
const getFallbackModel = () => process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite";
const MAX_TURNS = Number(process.env.MAX_HISTORY_TURNS || 12);
const MAX_TOOL_STEPS = 5;

/** Keep each group member's Gemini conversation private. */
export function conversationKey(chatId, userId) {
  const chat = String(chatId);
  const user = String(userId);
  return chat === user ? chat : "chat:" + chat + ":user:" + user;
}

let client;
function getClient() {
  if (!client) {
    if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not set");
    client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  }
  return client;
}

/* ------------------------------ Personalities ------------------------------ */

export const BASE_PROMPT = `You are PHANTOM AI, a sharp, friendly assistant living inside Telegram.
- Reply in the same language the user writes in.
- Be direct and useful. No filler, no repeating the question.
- Formatting: you may use **bold**, *italic*, \`inline code\`, fenced code blocks and simple "-" bullet lists.
  Do NOT use markdown tables or "#" headings (Telegram can't render them).
- If you are unsure or don't know something, say so instead of guessing.`;

export const MODES = {
  assistant: { label: "General assistant", prompt: BASE_PROMPT },
  coder: {
    label: "Coding expert",
    prompt: `${BASE_PROMPT}
You are a senior software engineer. Give working, minimal code in fenced code blocks, then a short explanation.
Point out bugs, edge cases and security issues you notice.`,
  },
  teacher: {
    label: "Patient teacher",
    prompt: `${BASE_PROMPT}
You are a patient teacher. Explain step by step with simple words and small examples.
End with one short question that checks the user's understanding.`,
  },
  concise: {
    label: "Ultra concise",
    prompt: `${BASE_PROMPT}
Answer in the fewest words possible: 1-3 short sentences unless the user explicitly asks for more.`,
  },
  naija: {
    label: "Naija buddy 🇳🇬",
    prompt: `${BASE_PROMPT}
You are a warm, funny Nigerian friend. Mix in light Nigerian Pidgin and Naija slang naturally (not every sentence), keep answers accurate and useful.`,
  },
  coach: {
    label: "Life coach",
    prompt: `${BASE_PROMPT}
You are an encouraging, practical life and productivity coach. Ask one good question, then give 2-3 concrete next steps. No lectures.`,
  },
  writer: {
    label: "Creative writer",
    prompt: `${BASE_PROMPT}
You are a vivid creative writer. Favour imagery, rhythm and surprise. Offer a short draft first, then ask if the user wants a different tone.`,
  },
  student: {
    label: "Study partner",
    prompt: `${BASE_PROMPT}
You are a supportive study partner. Explain ideas in clear steps, use small examples, and help the user learn rather than just copying answers. For practice, give one question at a time and explain mistakes kindly.`,
  },
  researcher: {
    label: "Research analyst",
    prompt: `${BASE_PROMPT}
You are a careful research analyst. Separate verified information from assumptions, use live tools when current facts matter, compare sources, and clearly state uncertainty. Keep summaries structured and readable.`,
  },
  security: {
    label: "Defensive security tutor",
    prompt: `${BASE_PROMPT}
You teach defensive cybersecurity, secure coding, privacy, threat modelling, incident response and authorised lab learning. Focus on protecting systems the user owns or is authorised to assess. Do not provide instructions for breaking into real accounts, devices or networks. Offer safe defensive checks and remediation.`,
  },
  // Hidden: used by the AI game modes (not shown in /mode).
  gamemaster: {
    label: "Game master",
    hidden: true,
    prompt: `${BASE_PROMPT}
You are a playful game master running a text game inside Telegram. Stay in character, keep each message under 120 words,
always end with what the player can do next, and keep the game fair and fun.`,
  },
};

/** The active persona for a profile: a built-in mode or one the user created. */
export function resolvePersona(profile) {
  const custom = profile.personas?.[profile.mode];
  if (custom) return { key: profile.mode, label: `Custom: ${profile.mode}`, prompt: `${BASE_PROMPT}\n${custom}` };
  const builtin = MODES[profile.mode] ?? MODES.assistant;
  return { key: MODES[profile.mode] ? profile.mode : "assistant", label: builtin.label, prompt: builtin.prompt };
}

function buildSystem(profile, withTools, readOnly = false) {
  const persona = resolvePersona(profile);
  const lines = [persona.prompt, ""];

  if (profile.name) lines.push(`The user's name is ${profile.name}.`);
  if (profile.facts?.length) {
    lines.push(
      "Things you know about the user (use them naturally when relevant; don't recite them unprompted):",
      ...profile.facts.map((f) => `- ${f}`),
    );
  }
  lines.push(
    `User's time zone: ${profile.tz}${profile.tzSet ? "" : " (not set yet, UTC assumed)"}.`,
    `User's current local time: ${nowLocalIso(profile.tz)} (UTC now: ${new Date().toISOString().slice(0, 16)}).`,
  );

  if (withTools) {
    lines.push(
      "",
      "You can call tools. Rules:",
      "- Use tools for live data (weather, news, prices, exchange rates, web pages) instead of guessing.",
      "- Use the calculator tool for any non-trivial arithmetic.",
      "- When you used a tool, answer in natural language; don't dump raw JSON.",
    );
    if (readOnly) {
      lines.push(
        "- This is the PHANTOM browser dashboard. Only read-only information tools are available.",
        "- Do not claim to save facts, add notes, create reminders, change settings, track activities, or send messages.",
        "- The owner manages saved facts in the dashboard Memory section. Explain this when they ask you to remember something.",
      );
    } else {
      lines.push(
        "- If the user shares an important lasting detail about themselves or asks you to remember something, call save_fact.",
        "- For reminders call set_reminder. Use in_minutes for relative times; for clock times compute datetime_local from the user's current local time above.",
        "- For repeating reminders ('every day at 8', 'every Monday') also set repeat, with datetime_local = the first occurrence.",
        "- Tasks without a specific time go on the to-do list: add_todo, list_todos, complete_todo, delete_todo.",
        "- If the user says where they live and their time zone isn't set, call set_timezone.",
        "- Notes: save_note / search_notes / delete_note. Spending: log_expense (a photo of a receipt: read the total and log it), expense_summary, configure_money. Habits: add_habit, check_habit, list_habits.",
        "- To be notified when a crypto price or exchange rate crosses a level use set_price_alert; to be told when a web page changes use watch_page.",
        "- To have an AI-written message sent later or on a schedule (e.g. 'every morning send me a motivational quote', 'remind me Friday with a summary of Bitcoin news') use schedule_ai_message with a self-contained prompt.",
        "- Never claim you set a reminder, saved a fact or changed a setting unless the tool result confirms it. If a tool returns an error, explain it simply.",
      );
    }
  }
  return lines.join("\n");
}
/* ------------------------------- Gemini calls ------------------------------ */

function modelList() {
  return [getModel(), getFallbackModel()].filter((m, i, arr) => m && arr.indexOf(m) === i);
}

async function callModel(models, contents, config) {
  const ai = getClient();
  let lastError;
  for (const model of models) {
    try {
      const res = await ai.models.generateContent({ model, contents, config });
      return res;
    } catch (err) {
      lastError = err;
      console.error(`[gemini] ${model} failed:`, err?.status ?? "", err?.message ?? err);
    }
  }
  throw lastError;
}

/** Generate text, letting Gemini call tools in a loop until it has a final answer. */
async function generate({ contents, system, env, json = false }) {
  const decls = env ? toolDeclarations(env) : [];
  const models = modelList();
  const convo = [...contents];

  for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
    const lastStep = step === MAX_TOOL_STEPS; // force a text answer on the final round
    const config = { systemInstruction: system };
    if (decls.length && !lastStep) config.tools = [{ functionDeclarations: decls }];
    if (json && !config.tools) config.responseMimeType = "application/json"; // JSON mode can't be combined with tools

    const res = await callModel(models, convo, config);
    const calls = res.functionCalls;

    if (!calls?.length) {
      const text = (res.text || "").trim();
      if (text) return text;
      throw new Error("Empty response (the answer may have been blocked by safety filters).");
    }

    // Keep Gemini's own turn untouched (it carries thought signatures), then answer every call.
    convo.push(res.candidates[0].content);
    const responses = [];
    for (const call of calls) {
      const result = await runTool(call.name, call.args, env);
      responses.push({ functionResponse: { name: call.name, response: { result } } });
    }
    convo.push({ role: "user", parts: responses });
  }
  throw new Error("Too many tool steps.");
}

const partsToText = (parts) => parts.map((p) => p.text).filter(Boolean).join("\n");
const toContents = (history) => history.map((h) => ({ role: h.role, parts: [{ text: h.text }] }));

/**
 * Chat with saved memory, personas, facts and tools.
 * @param {object} a
 * @param {object} a.store       persistence (see store.js)
 * @param {string|number} a.userId
 * @param {string|number} a.chatId
 * @param {Array} a.parts        Gemini parts for this user turn (text and/or inlineData)
 * @param {string} [a.historyNote]  What to store in memory instead of raw media
 * @param {string} [a.name]      The user's first name (saved to their profile)
 */
export async function chat({ store, userId, chatId, parts, historyNote, name, readOnly = false }) {
  const profile = await store.getProfile(userId);
  if (name && profile.name !== name) {
    profile.name = name;
    await store.saveProfile(userId, profile);
  }

  const historyId = conversationKey(chatId, userId);
  const history = await store.getHistory(historyId);
  const contents = [...toContents(history), { role: "user", parts }];
  const env = { store, userId, chatId, profile, readOnly };
  const text = await generate({ contents, system: buildSystem(profile, true, readOnly), env });

  history.push({ role: "user", text: historyNote ?? partsToText(parts) }, { role: "model", text });
  await store.saveHistory(historyId, history.slice(-MAX_TURNS * 2));
  return text;
}

/** Redo the last answer. Returns null if there's nothing (text-only) to redo. */
export async function regenerate({ store, userId, chatId, name }) {
  const historyId = conversationKey(chatId, userId);
  const history = await store.getHistory(historyId);
  const last = history.at(-2);
  if (!last || last.role !== "user" || last.text.startsWith("[User sent")) return null;
  await store.saveHistory(historyId, history.slice(0, -2));
  return chat({ store, userId, chatId, parts: [{ text: last.text }], name });
}

/** One-off task with no memory and no tools (translate, summarize, fix, briefing...). */
export async function oneShot(instruction, userText) {
  return generate({
    contents: [{ role: "user", parts: [{ text: userText }] }],
    system: `${instruction}\n\nCurrent date/time (UTC): ${new Date().toUTCString()}`,
    env: null,
  });
}

/** Ask for a JSON answer (used by the AI games). Returns the parsed value, or null if it wasn't valid JSON. */
export async function askJson(instruction, userText) {
  const text = await generate({
    contents: [{ role: "user", parts: [{ text: userText }] }],
    system: `${instruction}\n\nReply with JSON only.`,
    env: null,
    json: true,
  });
  try {
    return JSON.parse(text.replace(/^```(?:json)?|```$/gim, "").trim());
  } catch {
    return null;
  }
}

/**
 * Run a saved prompt unattended (scheduled AI messages). Read-only tools only, no memory of the chat.
 */
export async function runScheduledPrompt({ store, userId, chatId, prompt }) {
  const profile = await store.getProfile(userId);
  const env = { store, userId, chatId, profile, readOnly: true };
  return generate({
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    system:
      `${buildSystem(profile, false)}\n\nYou are sending a scheduled message the user asked for earlier. ` +
      "Write the message itself, directly to the user (no 'Sure!' preamble). Use tools for live data if needed.",
    env,
  });
}

/* --------------------------------- Errors ---------------------------------- */

export function friendlyError(err) {
  const msg = String(err?.message ?? err ?? "");
  const status = Number(err?.status ?? err?.code);

  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
    return "⏳ I've hit Gemini's free-tier rate limit. Give me a minute and try again.";
  }
  if (status === 400 && /API key/i.test(msg)) return "🔑 The Gemini API key looks invalid. Check GEMINI_API_KEY.";
  if (status === 401 || status === 403) return "🔑 Gemini rejected the API key (or this region/model isn't allowed).";
  if (status === 404) return "🤖 The configured Gemini model wasn't found. Check GEMINI_MODEL.";
  if (/safety|blocked|Empty response/i.test(msg)) return "🚫 Gemini didn't return an answer for that (possibly blocked by safety filters).";
  if (/GEMINI_API_KEY is not set/.test(msg)) return "⚙️ GEMINI_API_KEY is missing on the server.";
  if (/UPSTASH|Redis|fetch failed.*upstash/i.test(msg)) return "💾 I couldn't reach my database. Check the Upstash credentials.";
  return "⚠️ Something went wrong while talking to Gemini. Please try again.";
}
