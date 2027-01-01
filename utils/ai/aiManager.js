'use strict';

const { GoogleGenAI } = require('@google/genai');
const { getPersona } = require('./personaManager');
const aiConfig = require('../../data/ai/persona.json');
const { localEvent, localHelp } = require('./localFeatures');

// Fail closed: a saved key by itself must never turn on a possibly billed service.
function isGeminiEnabled() {
    return process.env.AI_MODE === 'gemini' && Boolean(process.env.GEMINI_API_KEY?.trim());
}

let ai;
function provider() {
    if (!isGeminiEnabled()) throw Object.assign(Error('Gemini 未啟用'), { code: 'AI_DISABLED' });
    if (!ai) ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    return ai;
}

const model = process.env.GEMINI_CHAT_MODEL || 'gemini-2.5-flash';
const sessions = new Map();
const lifetime = 60 * 60 * 1000;
const keyFor = (guildId, channelId) => {
    if (!channelId) throw new Error('缺少頻道編號');
    return `${guildId || 'dm'}:${channelId}`;
};

function clearMemory(guildId, channelId) {
    sessions.delete(keyFor(guildId, channelId));
}

setInterval(() => {
    for (const [id, session] of sessions) {
        if (Date.now() - session.lastUsed >= lifetime) sessions.delete(id);
    }
}, 600000).unref();

async function ask(chat, prompt, persona) {
    const instruction = persona?.systemInstruction || '你是一位理性且冷靜的助手，請用繁體中文回答。';
    const result = await chat.sendMessage({
        message: instruction + '\n\n' + prompt,
        config: { maxOutputTokens: persona?.maxOutputTokens || 512 }
    });
    const text = (result?.text || result?.response?.text || result?.choices?.[0]?.message?.content)?.trim();
    if (!text) throw new Error('AI 沒有回傳內容');
    return text;
}

async function getAIResponse(prompt, guildId, channelId) {
    if (!isGeminiEnabled()) return localHelp();
    const id = keyFor(guildId, channelId);
    const persona = getPersona(guildId);
    let session = sessions.get(id);
    if (!session || session.persona !== persona || Date.now() - session.lastUsed >= lifetime) {
        session = { persona, chat: provider().chats.create({ model }) };
        sessions.set(id, session);
    }
    session.lastUsed = Date.now();
    return ask(session.chat, prompt, aiConfig[persona]);
}

function generateEvent(prompt, guildId) {
    if (!isGeminiEnabled()) return localEvent();
    const persona = aiConfig[getPersona(guildId)];
    return ask(provider().chats.create({ model }), prompt, { ...persona, maxOutputTokens: 2048 });
}

// --- 塔羅使用函式 ---
/**
 * 獲取塔羅牌解讀的回應（使用 @google/genai）。
 * 此函式為單次請求，不包含任何對話歷史紀錄。
 * @param {string} rawPrompt - 使用者的問題，通常包含抽到的牌卡。
 * @returns {Promise<string>} - AI 生成的塔羅解讀內容。
 */
async function getTarotAIResponse(rawPrompt) {
  if (!isGeminiEnabled()) throw Object.assign(Error('Gemini 未啟用'), { code: 'AI_DISABLED' });
  const personaName = "master";
  const personaConfig = aiConfig[personaName];

  const systemInstruction = personaConfig.systemInstruction || "你是一個塔羅解讀 AI。協助理解牌面象徵。保持繁體中文。";
  const maxOutputTokens = personaConfig.maxOutputTokens || 500;

  console.log("[AI Manager] Sending Tarot request to Gemini...");

  try {
    const result = await provider().models.generateContent({
      model: "models/gemini-3-flash-preview",
      contents: [
        {
          role: "user",
          parts: [{ text: `${systemInstruction}\n\n${rawPrompt}` }],
        },
      ],
      generationConfig: {
        maxOutputTokens: maxOutputTokens,
        temperature: 0.7,
      },
    });

    const text = result.candidates?.[0]?.content?.parts?.[0]?.text;

    console.log("[AI Manager] Tarot API response received.");

    return text || "🔮 牌卡沉默了，請稍後再試。";

  } catch (error) {
    console.error("[AI Manager] Tarot AI call error:", error);
    return "目前無法解讀牌意，宇宙的能量似乎有些混亂。";
  }
}


module.exports = {
  getAIResponse, clearMemory, generateEvent,
  getTarotAIResponse, isGeminiEnabled
};