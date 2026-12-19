import { JSONParser } from "@streamparser/json";
import Ajv from "ajv";
import { createParser } from "eventsource-parser";
import sharp from "sharp";
import { SYSTEM_PROMPT, userTaskText } from "./prompt.mjs";
import { verifyPrice } from "./price.mjs";

const ajv = new Ajv({ allErrors: true });
const validateItem = ajv.compile({
  type: "object",
  required: ["name_original", "name_zh", "price"],
  properties: {
    name_original: { type: ["string", "null"] },
    name_zh: { type: ["string", "null"] },
    spec: { type: ["string", "null"] },
    description_zh: { type: ["string", "null"] },
    printed_ingredients: { type: ["string", "null"] },
    price: {
      type: "object",
      properties: {
        raw: { type: ["string", "null"] },
        currency: { type: ["string", "null"] },
        amount: { type: ["string", "null"] },
        kind: { type: ["string", "null"] },
      },
    },
  },
});

export async function prepareJpeg(buffer) {
  return sharp(buffer, { failOn: "none" })
    .rotate()
    .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
}

function dishFromModel(value) {
  if (!validateItem(value)) return null;
  return {
    name_original: value.name_original,
    name_zh: value.name_zh,
    spec: value.spec ?? null,
    description_zh: value.description_zh ?? null,
    printed_ingredients: value.printed_ingredients ?? null,
    price: verifyPrice(value.price || {}),
  };
}

export async function recognizeMenu({ jpeg, signal, onItem }) {
  const apiKey = process.env.QWEN_API_KEY;
  const model = process.env.MENU_MODEL;
  if (!apiKey) {
    const error = new Error("缺少 QWEN_API_KEY");
    error.code = "missing_key";
    throw error;
  }
  if (!model) {
    const error = new Error("缺少 MENU_MODEL");
    error.code = "missing_model";
    throw error;
  }

  const base = (process.env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com/compatible-mode/v1").replace(/\/$/, "");
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    signal,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      stream: true,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${jpeg.toString("base64")}` } },
            { type: "text", text: userTaskText() },
          ],
        },
      ],
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    const error = new Error(`模型请求失败（${response.status}）`);
    error.code = "model_http";
    error.detail = detail.slice(0, 500);
    throw error;
  }

  const seen = new Set();
  let count = 0;
  let jsonStarted = false;
  let preamble = "";
  const parser = new JSONParser({ paths: ["$.sections.*.items.*"] });
  parser.onError = () => {};
  parser.onValue = ({ value }) => {
    const dish = dishFromModel(value);
    if (!dish) return;
    const key = JSON.stringify(dish);
    if (seen.has(key)) return;
    seen.add(key);
    count += 1;
    onItem(dish, count);
  };
  const pushModelText = (piece) => {
    if (!piece || parser.isEnded) return;
    if (!jsonStarted) {
      preamble += piece;
      const start = preamble.indexOf("{");
      if (start < 0) return;
      jsonStarted = true;
      piece = preamble.slice(start);
      preamble = "";
    }
    try {
      parser.write(piece);
    } catch {
      // 模型偶尔会在 JSON 后再带说明。已经解析出的菜品仍然可用。
    }
  };

  const sse = createParser({
    onEvent(event) {
      const data = event.data?.trim();
      if (!data || data === "[DONE]") return;
      let payload;
      try {
        payload = JSON.parse(data);
      } catch {
        return;
      }
      const delta = payload.choices?.[0]?.delta?.content;
      const piece = typeof delta === "string" ? delta : Array.isArray(delta) ? delta.map((part) => part?.text || "").join("") : "";
      pushModelText(piece);
    },
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    sse.feed(decoder.decode(value, { stream: true }));
  }
  if (jsonStarted && !parser.isEnded) {
    try {
      parser.end();
    } catch {
      // 流被截断时保留已经通过校验的菜品。
    }
  }
  return { count };
}
