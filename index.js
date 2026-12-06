const express = require("express");
const axios = require("axios");
const cors = require("cors");
const { randomUUID } = require("crypto");
require("dotenv").config();

const app = express();

// Allow the production checkout and local development pages to call this API.
const allowedOrigins = new Set([
  "https://www.menzshops.com",
  "http://localhost:5500",
  "http://127.0.0.1:5500",
  ...(process.env.CORS_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
]);

const corsOptions = {
  origin(origin, callback) {
    callback(null, !origin || allowedOrigins.has(origin));
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type"],
  maxAge: 86400,
  optionsSuccessStatus: 204,
};

// Handle the browser's JSON preflight before parsing the POST body.
app.options("/push", cors(corsOptions));
app.use(cors(corsOptions));
app.use(express.json({ limit: "15mb" }));

const LINE_API_URL = "https://api.line.me/v2/bot/message/push";
const TOKEN = process.env.CHANNEL_ACCESS_TOKEN;
const userId = process.env.USER_ID;
const ORDER_DASHBOARD_URL = "https://www.menzshops.com/Dashboard";
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "https://line-api-backend.onrender.com").replace(/\/+$/, "");
const MAX_SLIP_BYTES = 10 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 1024 * 1024;
const SLIP_TTL_MS = 30 * 60 * 1000;
const slipImages = new Map();

function decodeImageDataUrl(dataUrl, maxBytes) {
  const match = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl || "");
  if (!match) throw new Error("Slip must be a JPEG or PNG image");

  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.length > maxBytes) {
    throw new Error("Slip image size is invalid");
  }

  const isJpeg = match[1] === "image/jpeg" && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const isPng = match[1] === "image/png" && buffer.subarray(0, 8).equals(pngSignature);
  if (!isJpeg && !isPng) throw new Error("Slip image content does not match its file type");

  return { contentType: match[1], buffer };
}

app.get("/slips/:id/:size", (req, res) => {
  const slip = slipImages.get(req.params.id);
  if (!slip || slip.expiresAt <= Date.now()) {
    slipImages.delete(req.params.id);
    return res.sendStatus(404);
  }

  const image = slip[req.params.size];
  if (!image) return res.sendStatus(404);

  res.set({
    "Content-Type": image.contentType,
    "Content-Length": String(image.buffer.length),
    "Cache-Control": "public, max-age=1800, immutable",
    "X-Content-Type-Options": "nosniff",
  });
  res.send(image.buffer);
});

app.post("/push", async (req, res) => {
  const { message, slip } = req.body || {};

  if (typeof message !== "string" || !message.trim()) {
    return res.status(400).json({ error: "message is required" });
  }

  let slipId;
  let imageMessage;
  if (slip) {
    try {
      const original = decodeImageDataUrl(slip.originalDataUrl, MAX_SLIP_BYTES);
      const preview = decodeImageDataUrl(slip.previewDataUrl, MAX_PREVIEW_BYTES);
      slipId = randomUUID();
      slipImages.set(slipId, {
        original,
        preview,
        expiresAt: Date.now() + SLIP_TTL_MS,
      });
      const imageUrl = `${PUBLIC_BASE_URL}/slips/${slipId}`;
      imageMessage = {
        type: "image",
        originalContentUrl: `${imageUrl}/original`,
        previewImageUrl: `${imageUrl}/preview`,
      };
      const timer = setTimeout(() => slipImages.delete(slipId), SLIP_TTL_MS);
      if (typeof timer.unref === "function") timer.unref();
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  }

  try {
    const response = await axios.post(
      LINE_API_URL,
      {
        to: userId,
        messages: [
          { type: "text", text: message },
          ...(imageMessage ? [imageMessage] : []),
          {
            type: "flex",
            altText: "ตรวจสอบออเดอร์",
            contents: {
              type: "bubble",
              body: {
                type: "box",
                layout: "vertical",
                contents: [
                  {
                    type: "text",
                    text: "ตรวจสอบออเดอร์",
                    weight: "bold",
                    size: "md",
                  },
                ],
              },
              footer: {
                type: "box",
                layout: "vertical",
                contents: [
                  {
                    type: "button",
                    style: "primary",
                    action: {
                      type: "uri",
                      label: "ตรวจสอบออเดอร์",
                      uri: ORDER_DASHBOARD_URL,
                    },
                  },
                ],
              },
            },
          },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          "Content-Type": "application/json",
        },
      }
    );

    res.json({ success: true });
  } catch (error) {
    if (slipId) slipImages.delete(slipId);
    console.error("❌ LINE API error:", error.response?.data || error.message);
    res.status(500).json({ error: "LINE message failed", details: error.response?.data });
  }
});

app.get("/", (req, res) => {
  res.send("✅ LINE Backend is working!");
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
});
