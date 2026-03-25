const http = require("http");
const express = require("express");
const { WebSocketServer } = require("ws");
const OpenAI = require("openai");
const dotenv = require("dotenv");
const { v4: uuidv4 } = require("uuid");

dotenv.config();

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

const PORT = Number(process.env.PORT || 8080);
const MAX_HISTORY_LENGTH = Number(process.env.MAX_HISTORY_LENGTH || 20);
const RATE_LIMIT_PER_MINUTE = Number(process.env.RATE_LIMIT_PER_MINUTE || 20);
const SESSION_TIMEOUT_HOURS = Number(process.env.SESSION_TIMEOUT_HOURS || 1);

const SYSTEM_PROMPT =
  "You are a helpful, friendly AI assistant. Be concise and clear in your responses.";

const groqClient = new OpenAI({
  apiKey: process.env.GROQ_API_KEY,
  baseURL: "https://api.groq.com/openai/v1",
});

const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.1-8b-instant";

const sessions = new Map();

function logWithTime(message) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] ${message}`);
}

function previewText(text, maxLen = 80) {
  if (typeof text !== "string") {
    return "";
  }
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= maxLen) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxLen)}...`;
}

function logSession(sessionId, message) {
  logWithTime(`session=${sessionId} ${message}`);
}

function createSession() {
  const sessionId = uuidv4();
  const now = Date.now();
  const session = {
    id: sessionId,
    messages: [{ role: "system", content: SYSTEM_PROMPT }],
    createdAt: now,
    lastActivity: now,
    rate: { windowStart: now, count: 0 },
  };
  sessions.set(sessionId, session);
  return session;
}

function updateActivity(session) {
  session.lastActivity = Date.now();
}

function checkRateLimit(session) {
  const now = Date.now();
  if (now - session.rate.windowStart > 60 * 1000) {
    session.rate.windowStart = now;
    session.rate.count = 0;
  }
  if (session.rate.count >= RATE_LIMIT_PER_MINUTE) {
    return false;
  }
  session.rate.count += 1;
  return true;
}

function trimHistory(session) {
  const systemMessage = session.messages[0];
  const rest = session.messages.slice(1);
  if (rest.length > MAX_HISTORY_LENGTH) {
    session.messages = [systemMessage, ...rest.slice(-MAX_HISTORY_LENGTH)];
  }
}

function sendJson(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function validateUserMessage(content) {
  if (typeof content !== "string") {
    return "Message content must be a string.";
  }
  const trimmed = content.trim();
  if (!trimmed) {
    return "Message cannot be empty.";
  }
  if (trimmed.length > 4000) {
    return "Message is too long (max 4000 characters).";
  }
  return null;
}

async function handleStreamingMessage(ws, session, content) {
  const validationError = validateUserMessage(content);
  if (validationError) {
    logSession(session.id, `validation_error=${validationError}`);
    sendJson(ws, { type: "error", message: validationError });
    return;
  }

  if (!process.env.GROQ_API_KEY) {
    logSession(session.id, "missing_groq_key=true");
    sendJson(ws, { type: "error", message: "Server is missing GROQ_API_KEY." });
    return;
  }

  if (!checkRateLimit(session)) {
    logSession(session.id, "rate_limit=exceeded");
    sendJson(ws, {
      type: "error",
      message: "Rate limit exceeded. Please wait a moment and try again.",
    });
    return;
  }

  updateActivity(session);

  const messageId = uuidv4();
  const userMessage = { role: "user", content: content.trim() };
  session.messages.push(userMessage);
  trimHistory(session);

  logSession(
    session.id,
    `message_stream start messageId=${messageId} chars=${userMessage.content.length} preview="${previewText(userMessage.content)}"`,
  );

  sendJson(ws, { type: "typing" });
  sendJson(ws, { type: "stream_start", messageId });

  let assistantText = "";
  let chunkCount = 0;

  try {
    logSession(session.id, `groq_request stream=true messageId=${messageId}`);
    const stream = await groqClient.chat.completions.create({
      model: GROQ_MODEL,
      messages: session.messages,
      stream: true,
    });

    for await (const chunk of stream) {
      const delta = chunk?.choices?.[0]?.delta?.content;
      if (delta) {
        assistantText += delta;
        chunkCount += 1;
        sendJson(ws, {
          type: "stream_chunk",
          content: delta,
          messageId,
        });
      }
    }

    sendJson(ws, { type: "stream_end", messageId });
    logSession(
      session.id,
      `stream_end messageId=${messageId} chunks=${chunkCount} chars=${assistantText.length}`,
    );

    if (assistantText.trim()) {
      session.messages.push({ role: "assistant", content: assistantText });
      trimHistory(session);
    }
  } catch (error) {
    logSession(
      session.id,
      `stream_error messageId=${messageId} error=${error.message}`,
    );
    console.error(error);
    sendJson(ws, {
      type: "error",
      message: "Failed to stream response. Please try again.",
    });
  }
}

async function handleNonStreamingMessage(ws, session, content) {
  const validationError = validateUserMessage(content);
  if (validationError) {
    logSession(session.id, `validation_error=${validationError}`);
    sendJson(ws, { type: "error", message: validationError });
    return;
  }

  if (!process.env.GROQ_API_KEY) {
    logSession(session.id, "missing_groq_key=true");
    sendJson(ws, { type: "error", message: "Server is missing GROQ_API_KEY." });
    return;
  }

  if (!checkRateLimit(session)) {
    logSession(session.id, "rate_limit=exceeded");
    sendJson(ws, {
      type: "error",
      message: "Rate limit exceeded. Please wait a moment and try again.",
    });
    return;
  }

  updateActivity(session);

  const messageId = uuidv4();
  const userMessage = { role: "user", content: content.trim() };
  session.messages.push(userMessage);
  trimHistory(session);

  logSession(
    session.id,
    `message start messageId=${messageId} chars=${userMessage.content.length} preview="${previewText(userMessage.content)}"`,
  );

  try {
    logSession(session.id, `groq_request stream=false messageId=${messageId}`);
    const response = await groqClient.chat.completions.create({
      model: GROQ_MODEL,
      messages: session.messages,
      stream: false,
    });

    const assistantText = response?.choices?.[0]?.message?.content || "";

    sendJson(ws, {
      type: "response",
      content: assistantText,
      messageId,
    });

    if (assistantText.trim()) {
      session.messages.push({ role: "assistant", content: assistantText });
      trimHistory(session);
    }
    logSession(
      session.id,
      `response_end messageId=${messageId} chars=${assistantText.length}`,
    );
  } catch (error) {
    logSession(
      session.id,
      `response_error messageId=${messageId} error=${error.message}`,
    );
    console.error(error);
    sendJson(ws, {
      type: "error",
      message: "Failed to get response. Please try again.",
    });
  }
}

wss.on("connection", (ws, req) => {
  const session = createSession();
  const ip = req.socket.remoteAddress || "unknown";

  logSession(session.id, `connected ip=${ip}`);

  sendJson(ws, {
    type: "connected",
    sessionId: session.id,
    message: "Connected! How can I help you today?",
  });

  ws.on("message", async (message) => {
    try {
      let data;
      try {
        data = JSON.parse(message.toString());
      } catch (parseError) {
        logSession(session.id, "invalid_json=true");
        sendJson(ws, {
          type: "error",
          message: "Invalid JSON received.",
        });
        return;
      }

      if (!data || typeof data.type !== "string") {
        logSession(session.id, "missing_type=true");
        sendJson(ws, { type: "error", message: "Message type is required." });
        return;
      }

      logSession(
        session.id,
        `incoming type=${data.type} chars=${typeof data.content === "string" ? data.content.length : 0}`,
      );

      if (!sessions.has(session.id)) {
        sessions.set(session.id, session);
      }

      switch (data.type) {
        case "message_stream":
          await handleStreamingMessage(ws, session, data.content);
          break;
        case "message":
          await handleNonStreamingMessage(ws, session, data.content);
          break;
        case "clear_history":
          session.messages = [{ role: "system", content: SYSTEM_PROMPT }];
          updateActivity(session);
          logSession(session.id, "history_cleared=true");
          sendJson(ws, { type: "history_cleared" });
          break;
        case "ping":
          logSession(session.id, "ping=true");
          sendJson(ws, { type: "pong" });
          break;
        default:
          logSession(session.id, `unknown_type=${data.type}`);
          sendJson(ws, { type: "error", message: "Unknown message type." });
          break;
      }
    } catch (error) {
      logSession(session.id, `handler_error=${error.message}`);
      console.error(error);
      sendJson(ws, {
        type: "error",
        message: "An unexpected error occurred.",
      });
    }
  });

  ws.on("close", () => {
    logSession(session.id, "disconnected=true");
  });
});

setInterval(
  () => {
    const now = Date.now();
    const timeoutMs = SESSION_TIMEOUT_HOURS * 60 * 60 * 1000;
    for (const [sessionId, session] of sessions.entries()) {
      if (now - session.lastActivity > timeoutMs) {
        sessions.delete(sessionId);
        logSession(sessionId, "expired=true");
      }
    }
  },
  30 * 60 * 1000,
);

app.get("/health", (req, res) => {
  res.json({ status: "ok", sessions: sessions.size, uptime: process.uptime() });
});

server.listen(PORT, () => {
  logWithTime(`Server running on port ${PORT}`);
  logWithTime("WebSocket server ready");
});
