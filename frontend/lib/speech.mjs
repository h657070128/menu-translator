export function encodeWav(chunks, sampleRate) {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);
  const write = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, length * 2, true);
  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      const sample = Math.max(-1, Math.min(1, chunk[i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export function rms(chunks) {
  let sum = 0;
  let count = 0;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      sum += chunk[i] * chunk[i];
      count += 1;
    }
  }
  return count ? Math.sqrt(sum / count) : 0;
}

function splitSpeech(text, limit = 180) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const parts = [];
  let rest = clean;
  while (rest) {
    if (rest.length <= limit) {
      parts.push(rest);
      break;
    }
    const window = rest.slice(0, limit);
    const cut = Math.max(window.lastIndexOf("。"), window.lastIndexOf("！"), window.lastIndexOf("？"), window.lastIndexOf("."));
    const end = cut >= limit / 3 ? cut + 1 : limit;
    parts.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  return parts.filter(Boolean);
}

let speechToken = 0;
let currentAbort = null;
let currentAudio = null;

function stopped(token, signal) {
  return token !== speechToken || Boolean(signal?.aborted);
}

export function stopSpeech() {
  speechToken += 1;
  currentAbort?.abort();
  currentAbort = null;
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.removeAttribute("src");
    currentAudio.load();
    currentAudio = null;
  }
  if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
}

async function playBlob(blob, token, signal) {
  if (stopped(token, signal)) return false;
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  currentAudio = audio;
  try {
    await audio.play();
    await new Promise((resolve) => {
      const done = () => resolve();
      audio.onended = done;
      audio.onerror = done;
      signal?.addEventListener("abort", () => {
        audio.pause();
        done();
      }, { once: true });
    });
    return !stopped(token, signal);
  } catch {
    return false;
  } finally {
    if (currentAudio === audio) currentAudio = null;
    URL.revokeObjectURL(url);
  }
}

async function speakBrowser(text, lang, token, signal) {
  if (!window.speechSynthesis || stopped(token, signal)) return;
  await new Promise((resolve) => {
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang === "uz" ? "uz-UZ" : lang === "en" ? "en-US" : "zh-CN";
    const timer = setTimeout(resolve, Math.min(60000, 1200 + text.length * 180));
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    utter.onend = done;
    utter.onerror = done;
    signal?.addEventListener("abort", () => {
      window.speechSynthesis.cancel();
      done();
    }, { once: true });
    window.speechSynthesis.speak(utter);
  });
}

export async function playSpeech(api, text, lang) {
  const chunks = splitSpeech(text);
  if (!chunks.length) return;
  stopSpeech();
  const token = speechToken;
  const controller = new AbortController();
  currentAbort = controller;
  const { signal } = controller;
  try {
    for (const chunk of chunks) {
      if (stopped(token, signal)) return;
      let played = false;
      try {
        const response = await api("/api/menu/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: chunk, lang }),
          signal,
        });
        if (stopped(token, signal)) return;
        if (response.ok) played = await playBlob(await response.blob(), token, signal);
      } catch (error) {
        if (stopped(token, signal) || error?.name === "AbortError") return;
        played = false;
      }
      if (stopped(token, signal)) return;
      if (!played) await speakBrowser(chunk, lang, token, signal);
    }
  } finally {
    if (currentAbort === controller) currentAbort = null;
  }
}
