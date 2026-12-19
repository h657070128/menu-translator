import express from "express";
import Busboy from "busboy";
import { prepareJpeg, recognizeMenu } from "./recognize.mjs";

const maxBytes = Number(process.env.MENU_MAX_IMAGE_BYTES || 10 * 1024 * 1024);
const timeoutMs = Number(process.env.MENU_TIMEOUT_MS || 120000);
const app = express();

function readImage(req) {
  return new Promise((resolve, reject) => {
    const busboy = Busboy({
      headers: req.headers,
      limits: { files: 1, fileSize: maxBytes },
    });
    let fileBuffer = null;
    let tooBig = false;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    busboy.on("file", (_name, file) => {
      const chunks = [];
      file.on("data", (chunk) => chunks.push(chunk));
      file.on("limit", () => {
        tooBig = true;
      });
      file.on("end", () => {
        fileBuffer = Buffer.concat(chunks);
      });
    });
    busboy.on("error", fail);
    busboy.on("finish", () => {
      if (settled) return;
      settled = true;
      if (tooBig) {
        const error = new Error("图片超过大小限制");
        error.code = "too_large";
        reject(error);
        return;
      }
      if (!fileBuffer?.length) {
        const error = new Error("没有收到图片");
        error.code = "no_file";
        reject(error);
        return;
      }
      resolve(fileBuffer);
    });
    req.pipe(busboy);
  });
}

function writeEvent(res, event, id, data) {
  res.write(`event: ${event}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`);
}

app.post("/api/menu/recognize", async (req, res) => {
  const callId = crypto.randomUUID();
  let seq = 0;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, 15000);

  try {
    const image = await readImage(req);
    let jpeg;
    try {
      jpeg = await prepareJpeg(image);
    } catch {
      const error = new Error("这张图片无法解码");
      error.code = "bad_image";
      throw error;
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    writeEvent(res, "call.started", `${callId}:${++seq}`, { callId });

    req.on("close", () => controller.abort());
    const result = await recognizeMenu({
      jpeg,
      signal: controller.signal,
      onItem(dish, index) {
        writeEvent(res, "item.complete", `${callId}:${++seq}`, { callId, index, dish });
      },
    });
    writeEvent(res, "call.ended", `${callId}:${++seq}`, {
      callId,
      ok: true,
      count: result.count,
      empty: result.count === 0,
    });
    res.end();
  } catch (error) {
    const payload = {
      callId,
      ok: false,
      code: error.code || (error.name === "AbortError" ? "timeout" : "recognize_failed"),
      message: error.name === "AbortError" ? "识别超时" : error.message || "识别失败",
    };
    if (!res.headersSent) {
      const status = payload.code === "too_large" || payload.code === "no_file" || payload.code === "bad_image" ? 400 : 500;
      res.status(status).json(payload);
    } else if (!res.writableEnded) {
      writeEvent(res, "call.ended", `${callId}:${++seq}`, payload);
      res.end();
    }
  } finally {
    clearTimeout(timer);
    clearInterval(heartbeat);
  }
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    hasKey: Boolean(process.env.QWEN_API_KEY),
    hasModel: Boolean(process.env.MENU_MODEL),
  });
});

const port = Number(process.env.PORT || 8787);
app.listen(port, () => {
  console.log(`menu server http://127.0.0.1:${port}`);
});
