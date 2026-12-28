// Lightweight, secret-free summary of an active chat request for the live concurrency UI.
import crypto from "node:crypto";
import { extractClientSessionId } from "../../utils/sessionManager.js";

const DATA_URL_RE = /^data:[^;]+;base64,/i;
const MAX_PREVIEW_CHARS = 100;
const MAX_SESSION_NAME_CHARS = 32;
const MAX_SESSION_FULL_NAME_CHARS = 120;
const HASH_INPUT_CAP_CHARS = 4000;
const ASSISTANT_HASH_CAP_CHARS = 50;
const BASE64_MIN_LEN = 2000;

function sha16(text) {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function isLikelyBase64(str) {
  if (str.length >= BASE64_MIN_LEN && !/\s/.test(str.slice(0, 200))) return true;
  return DATA_URL_RE.test(str);
}

function cleanPreviewText(str) {
  return str.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
}

function truncateText(str, maxChars) {
  const cleaned = cleanPreviewText(str);
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars)}…`;
}

function truncatePreview(str) {
  return truncateText(str, MAX_PREVIEW_CHARS);
}

function walkContent(value, stats, depth = 0) {
  if (value == null || depth > 8) return "";
  if (typeof value === "string") {
    if (isLikelyBase64(value)) {
      stats.imageCount++;
      return "";
    }
    stats.inputChars += value.length;
    return value;
  }
  if (Array.isArray(value)) {
    let text = "";
    for (let i = 0; i < value.length; i++) {
      const part = value[i];
      if (!part) continue;
      if (typeof part === "string") {
        const s = walkContent(part, stats, depth + 1);
        if (s) text = text ? `${text} ${s}` : s;
        continue;
      }
      if (typeof part !== "object") continue;
      const type = part.type;
      if (type === "image" || type === "image_url" || type === "input_image" || part.inlineData || part.inline_data) {
        stats.imageCount++;
        continue;
      }
      if (typeof part.text === "string") {
        const s = walkContent(part.text, stats, depth + 1);
        if (s) text = text ? `${text} ${s}` : s;
      } else if (typeof part.content === "string" || Array.isArray(part.content)) {
        const s = walkContent(part.content, stats, depth + 1);
        if (s) text = text ? `${text} ${s}` : s;
      } else if (typeof part.thinking === "string") {
        walkContent(part.thinking, stats, depth + 1);
      } else if (typeof part.arguments === "string") {
        walkContent(part.arguments, stats, depth + 1);
      } else if (part.functionCall?.args) {
        try {
          stats.inputChars += JSON.stringify(part.functionCall.args).length;
        } catch { /* ignore */ }
      }
    }
    return text;
  }
  if (typeof value === "object") {
    if (value.inlineData || value.inline_data || value.type === "image" || value.type === "image_url" || value.type === "input_image") {
      stats.imageCount++;
      return "";
    }
    if (typeof value.text === "string") return walkContent(value.text, stats, depth + 1);
    if (value.content !== undefined) return walkContent(value.content, stats, depth + 1);
  }
  return "";
}

function extractMessageText(msg, stats) {
  if (!msg || typeof msg !== "object") return "";
  if (msg.parts !== undefined) return walkContent(msg.parts, stats);
  if (msg.content !== undefined) return walkContent(msg.content, stats);
  if (Array.isArray(msg.summary)) return walkContent(msg.summary, stats);
  if (typeof msg.text === "string") return walkContent(msg.text, stats);
  return "";
}

function isUserRole(msg) {
  const role = typeof msg?.role === "string" ? msg.role.toLowerCase() : "";
  return role === "user";
}

function isAssistantRole(msg) {
  const role = typeof msg?.role === "string" ? msg.role.toLowerCase() : "";
  return role === "assistant" || role === "model";
}

function normalizeForHash(str, maxChars = HASH_INPUT_CAP_CHARS) {
  return cleanPreviewText(str).toLowerCase().slice(0, maxChars);
}

function countToolChars(tools) {
  if (!Array.isArray(tools) || !tools.length) return 0;
  try {
    return JSON.stringify(tools).length;
  } catch {
    return 0;
  }
}

export function summarizeRequestContext({ translatedBody, body, clientRawRequest, stream = true, attempt = 1 } = {}) {
  const src = translatedBody || body || {};
  const rawBody = body || clientRawRequest?.body || src;
  const list = Array.isArray(src.messages)
    ? src.messages
    : Array.isArray(src.input)
      ? src.input
      : Array.isArray(src.contents)
        ? src.contents
        : Array.isArray(src.request?.contents)
          ? src.request.contents
          : Array.isArray(body?.messages)
            ? body.messages
            : Array.isArray(body?.input)
              ? body.input
              : [];

  const stats = { inputChars: 0, imageCount: 0 };
  if (src.system !== undefined) walkContent(src.system, stats);
  if (src.instructions !== undefined) walkContent(src.instructions, stats);
  if (src.systemInstruction !== undefined) walkContent(src.systemInstruction, stats);
  if (src.request?.systemInstruction !== undefined) walkContent(src.request.systemInstruction, stats);

  let firstUserText = "";
  let firstAssistantText = "";
  let lastUserPreview = "";
  let lastAnyPreview = "";

  for (let i = 0; i < list.length; i++) {
    const msg = list[i];
    const msgText = extractMessageText(msg, stats);
    if (msgText) {
      const cleaned = cleanPreviewText(msgText);
      if (cleaned) {
        lastAnyPreview = cleaned;
        if (isUserRole(msg)) {
          if (!firstUserText) firstUserText = cleaned;
          lastUserPreview = cleaned;
        } else if (isAssistantRole(msg) && !firstAssistantText) {
          firstAssistantText = cleaned;
        }
      }
    }
    if (Array.isArray(msg?.tool_calls)) {
      try {
        stats.inputChars += JSON.stringify(msg.tool_calls).length;
      } catch { /* ignore */ }
    }
  }

  const tools = Array.isArray(src.tools) ? src.tools : Array.isArray(body?.tools) ? body.tools : [];
  stats.inputChars += countToolChars(tools);

  const estTokens = Math.ceil(stats.inputChars / 4) + stats.imageCount * 256;
  const preview = truncatePreview(lastUserPreview || lastAnyPreview);
  const endpoint = typeof clientRawRequest?.endpoint === "string" ? clientRawRequest.endpoint : null;
  const clientModel = typeof clientRawRequest?.body?.model === "string" ? clientRawRequest.body.model : null;

  // Hybrid session recognition: explicit conversation id first, else first user + first assistant(50).
  const rawExplicitSession = extractClientSessionId(clientRawRequest?.headers, rawBody, "", true);
  const explicitSessionHash = rawExplicitSession ? sha16(rawExplicitSession) : null;
  const normalizedFirstUser = firstUserText ? normalizeForHash(firstUserText) : "";
  const normalizedFirstAssistant = firstAssistantText ? normalizeForHash(firstAssistantText, ASSISTANT_HASH_CAP_CHARS) : "";
  const firstUserHash = normalizedFirstUser ? sha16(normalizedFirstUser) : null;
  const firstAssistantHash = normalizedFirstAssistant ? sha16(normalizedFirstAssistant) : null;
  const sessionName = truncateText(firstUserText, MAX_SESSION_NAME_CHARS) || null;
  const sessionFullName = truncateText(firstUserText, MAX_SESSION_FULL_NAME_CHARS) || null;

  return {
    msgCount: list.length,
    toolCount: tools.length,
    inputChars: stats.inputChars,
    estTokens,
    imageCount: stats.imageCount,
    stream: Boolean(stream),
    attempt: Math.max(1, Number(attempt) || 1),
    ...(endpoint ? { endpoint } : {}),
    ...(clientModel ? { clientModel } : {}),
    ...(preview ? { contextPreview: preview } : {}),
    ...(explicitSessionHash || firstUserHash ? {
      sessionInfo: {
        explicitKey: explicitSessionHash ? `cid:${explicitSessionHash}` : null,
        firstUserHash,
        firstAssistantHash,
        name: sessionName,
        fullName: sessionFullName,
      },
    } : {}),
  };
}
