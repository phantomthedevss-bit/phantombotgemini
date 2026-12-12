// src/voice.js — Gemini text-to-speech for PHANTOM AI.
const DEFAULT_MODEL = "gemini-3.8-flash-lite-tts";
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const MAX_TEXT_LENGTH = 3000;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

export const SPEAK_VOICES = [
  "Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede",
  "Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba",
  "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar",
  "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi",
  "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat",
];

const VOICE_SET = new Set(SPEAK_VOICES);

export function isSupportedVoice(voice) {
  return VOICE_SET.has(String(voice || ""));
}

export async function generateSpeech(text, options = {}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

  const voice = options.voice || "Kore";
  if (!isSupportedVoice(voice)) throw new Error("Unsupported voice");

  const transcript = String(text || "").trim();
  if (!transcript) throw new Error("The text is empty.");
  if (transcript.length > MAX_TEXT_LENGTH) {
    throw new Error("Text is too long. Keep it under " + MAX_TEXT_LENGTH + " characters.");
  }

  let response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        model: process.env.GEMINI_TTS_MODEL || DEFAULT_MODEL,
        input: [{
          type: "user_input",
          content: [{
            type: "text",
            text: transcript,
            annotations: [{
              type: "speech_metadata",
              style: String(options.style || "clear, warm, natural delivery").slice(0, 160),
            }],
          }],
        }],
        response_format: { type: "audio" },
        generation_config: { speech_config: [{ voice: voice }] },
      }),
      signal: AbortSignal.timeout(50000),
    });
  } catch (err) {
    if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new Error("Voice generation timed out. Try a shorter passage.");
    }
    throw new Error("Could not reach Gemini TTS: " + (err && err.message ? err.message : "network error"));
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Gemini TTS returned an unreadable response (HTTP " + response.status + ").");
  }
  if (!response.ok) {
    const error = new Error(payload && payload.error && payload.error.message
      ? payload.error.message
      : "Gemini TTS request failed (HTTP " + response.status + ").");
    error.status = response.status;
    throw error;
  }

  // The raw REST API exposes audio blocks under steps[].content[].data.
  // output_audio.data is also accepted for SDK-shaped responses.
  const audioBlocks = Array.isArray(payload.steps)
    ? payload.steps
        .filter((step) => step && step.type === "model_output")
        .flatMap((step) => Array.isArray(step.content) ? step.content : [])
        .filter((block) => block && block.type === "audio" && typeof block.data === "string")
    : [];
  const encoded = audioBlocks.length
    ? audioBlocks[audioBlocks.length - 1].data
    : payload.output_audio && payload.output_audio.data;
  if (typeof encoded !== "string" || !encoded) {
    throw new Error("Gemini TTS completed without returning audio.");
  }
  const audio = Buffer.from(encoded, "base64");
  const validWave = audio.length >= 44
    && audio.subarray(0, 4).toString("ascii") === "RIFF"
    && audio.subarray(8, 12).toString("ascii") === "WAVE";
  if (!validWave) throw new Error("Gemini TTS did not return a valid WAV file.");
  if (audio.length > MAX_AUDIO_BYTES) throw new Error("The generated audio is too large for Telegram.");
  return audio;
}

export function friendlySpeechError(err) {
  const status = Number((err && (err.status || err.code)) || 0);
  const message = String((err && err.message) || err || "Unknown error");
  if (/GEMINI_API_KEY is not set/i.test(message)) return "⚙️ GEMINI_API_KEY is missing on the server.";
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(message)) {
    return "⏳ Gemini TTS is rate-limited right now. Try again in a little while.";
  }
  if (status === 401 || status === 403) return "🔑 Google rejected the TTS request. Check your Gemini API key and TTS access.";
  if (status === 404) return "🎙️ The TTS model was not found. Check GEMINI_TTS_MODEL or remove it to use the default.";
  if (/timed out/i.test(message)) return "⏳ Voice generation took too long. Try a shorter passage.";
  return "⚠️ Voice generation failed: " + message.slice(0, 180);
}
