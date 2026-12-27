"use client";

import { useEffect, useRef, useState } from "react";
import { encodeWav, playSpeech, rms, stopSpeech } from "../lib/speech.mjs";
import { AUDIO_MODELS, TTS_MODEL, VISION_MODELS, modelLabel } from "../lib/models.mjs";

const LANGS = [
  { id: "uz", label: "聆听乌兹别克语" },
  { id: "en", label: "聆听英语" },
  { id: "zh", label: "聆听中文" },
];
const NAMES = { uz: "乌兹别克语", en: "英语", zh: "中文" };

export default function TranslateApp({ inviteCode }) {
  const [listening, setListening] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [live, setLive] = useState([]);
  const [records, setRecords] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [open, setOpen] = useState(null);
  const [speaking, setSpeaking] = useState("");
  const [audioModel, setAudioModel] = useState("omni");
  const [imageModel, setImageModel] = useState("flash");
  const stopRef = useRef(false);
  const streamRef = useRef(null);
  const fileInput = useRef(null);
  const inviteQuery = inviteCode ? "invite=" + encodeURIComponent(inviteCode) : "";

  function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (inviteCode) headers["X-Invite-Code"] = inviteCode;
    return fetch(path, { ...options, headers });
  }

  function media(path) {
    if (!inviteQuery) return path;
    return path + (path.includes("?") ? "&" : "?") + inviteQuery;
  }

  useEffect(() => { refreshHistory(); }, [inviteCode]);
  useEffect(() => () => {
    stopListen();
    stopSpeech();
  }, []);

  async function refreshHistory(nextPage = 1) {
    setHistoryLoading(true);
    try {
      const response = await api("/api/menu/translate/history?page=" + nextPage);
      const data = await response.json().catch(() => ({}));
      setRecords(data.records || []);
      setPage(data.page || nextPage);
      setTotal(data.total || 0);
    } finally {
      setHistoryLoading(false);
    }
  }

  function stopListen() {
    stopRef.current = true;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setListening("");
    setStatus("");
  }

  async function startListen(lang) {
    if (listening) {
      stopListen();
      return;
    }
    setError("");
    setLive([]);
    stopRef.current = false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      setListening(lang);
      setStatus("正在听" + NAMES[lang] + "，说完一句会翻译并读出来");
      listenLoop(stream, lang);
    } catch {
      setError("需要允许使用麦克风");
    }
  }

  async function listenLoop(stream, lang) {
    const context = new AudioContext({ sampleRate: 16000 });
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    let chunks = [];
    processor.onaudioprocess = (event) => {
      chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    };
    const mute = context.createGain();
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);
    try {
      while (!stopRef.current) {
        await new Promise((resolve) => setTimeout(resolve, 3200));
        const piece = chunks;
        chunks = [];
        if (stopRef.current || rms(piece) < 0.012) continue;
        const wav = encodeWav(piece, context.sampleRate);
        await sendAudio(wav, lang);
      }
    } finally {
      processor.disconnect();
      source.disconnect();
      await context.close();
    }
  }

  async function sendAudio(blob, lang) {
    setBusy(true);
    setStatus("正在翻译…");
    const body = new FormData();
    body.append("audio", blob, "speech.wav");
    body.append("source_lang", lang);
    body.append("model", audioModel);
    try {
      const response = await api("/api/menu/translate/audio", { method: "POST", body });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError("这一句没有翻译成功");
        return;
      }
      setLive((rows) => [...rows, data]);
      setOpen(data);
      await refreshHistory();
      await speakTurn(data, "translation");
    } catch {
      setError("这一句没有翻译成功");
    } finally {
      setBusy(false);
      if (!stopRef.current) setStatus("正在听" + NAMES[lang] + "，说完一句会翻译并读出来");
    }
  }

  async function translatePhoto(file) {
    if (!file) return;
    setBusy(true);
    setError("");
    const body = new FormData();
    body.append("image", file);
    body.append("model", imageModel);
    try {
      const response = await api("/api/menu/translate/image", { method: "POST", body });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError("图片翻译失败");
        return;
      }
      setOpen(data);
      setLive((rows) => [...rows, data]);
      await refreshHistory();
      await speakTurn(data, "translation");
    } catch {
      setError("图片翻译失败");
    } finally {
      setBusy(false);
    }
  }

  function stopSpeak() {
    stopSpeech();
    setSpeaking("");
  }

  async function speakTurn(record, field) {
    const text = record?.[field];
    if (!text) return;
    if (speaking === field) {
      stopSpeak();
      return;
    }
    const lang = field === "original" ? record.source_lang : record.target_lang;
    setSpeaking(field);
    try {
      await playSpeech(api, text, lang);
    } finally {
      setSpeaking((current) => (current === field ? "" : current));
    }
  }

  async function openRecord(id) {
    const response = await api("/api/menu/translate/history/" + id);
    if (!response.ok) return;
    setOpen(await response.json());
  }

  async function removeRecord(id) {
    await api("/api/menu/translate/history/" + id, { method: "DELETE" });
    if (open?.id === id) setOpen(null);
    await refreshHistory(page);
  }

  const pages = Math.max(1, Math.ceil(total / 10));

  return (
    <main>
      <section className="panel">
        <label className="model">
          听写翻译模型
          <select value={audioModel} onChange={(event) => setAudioModel(event.target.value)} disabled={Boolean(listening)}>
            {AUDIO_MODELS.map((item) => (
              <option key={item.id} value={item.id}>{item.label} · {item.name}</option>
            ))}
          </select>
        </label>
        <label className="model">
          图片翻译模型
          <select value={imageModel} onChange={(event) => setImageModel(event.target.value)}>
            {VISION_MODELS.map((item) => (
              <option key={item.id} value={item.id}>{item.label} · {item.name}</option>
            ))}
          </select>
        </label>
        <p className="muted">朗读模型 {TTS_MODEL}</p>
        <div className="listen-row">
          {LANGS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={listening === item.id ? "listen on" : "listen"}
              onClick={() => startListen(item.id)}
              disabled={Boolean(listening) && listening !== item.id}
            >
              {listening === item.id ? "停止聆听" : item.label}
            </button>
          ))}
        </div>
        {status ? <p className="muted">{status}{busy ? "…" : ""}</p> : null}
        {error ? <p className="status bad">{error}</p> : null}
        <label className="picker">
          <input ref={fileInput} type="file" accept="image/*" capture="environment" onChange={(event) => translatePhoto(event.target.files?.[0])} />
          <strong>拍照翻译图片里的文字</strong>
          <span>招牌、说明牌、包装都可以</span>
        </label>
      </section>

      {live.length ? (
        <section className="panel">
          <div className="panel-head"><h2>刚才听到的</h2></div>
          {live.map((row, index) => (
            <article className="turn" key={row.id || index}>
              <p className="original">{row.original}</p>
              <p>{row.translation}</p>
              <small>{modelLabel(row.model_name)}</small>
            </article>
          ))}
        </section>
      ) : null}

      {open ? (
        <section className="panel story">
          <div className="panel-head">
            <h2>当前译文</h2>
            <span>{NAMES[open.source_lang]} → {NAMES[open.target_lang]}</span>
          </div>
          <p className="muted">翻译模型 {modelLabel(open.model_name)} · 朗读模型 {open.tts_model || TTS_MODEL}</p>
          {open.has_image ? <img className="photo-preview" src={media("/api/menu/translate/history/" + open.id + "/image")} alt="翻译图片" /> : null}
          <p className="original">{open.original}</p>
          <p className="story-text">{open.translation}</p>
          <div className="listen-row">
            <button type="button" className="ghost" disabled={Boolean(speaking) && speaking !== "original"} onClick={() => speakTurn(open, "original")}>
              {speaking === "original" ? "停止朗读" : "朗读原文"}
            </button>
            <button type="button" disabled={Boolean(speaking) && speaking !== "translation"} onClick={() => speakTurn(open, "translation")}>
              {speaking === "translation" ? "停止朗读" : "朗读译文"}
            </button>
          </div>
        </section>
      ) : null}

      <section className="panel history">
        <div className="panel-head">
          <h2>翻译记录</h2>
          <span>{total} 条</span>
        </div>
        {historyLoading ? <p className="muted">正在读取记录…</p> : null}
        {!historyLoading && !records.length ? <p className="muted">还没有翻译。</p> : null}
        {records.map((record) => (
          <div className="history-row" key={record.id}>
            <button type="button" onClick={() => openRecord(record.id)}>
              {record.has_image ? <img src={media("/api/menu/translate/history/" + record.id + "/thumb")} alt="" /> : null}
              <span>
                <strong>{record.translation || record.original}</strong>
                <small>{NAMES[record.source_lang]} · {modelLabel(record.model_name)} · {new Date(record.created_at).toLocaleString("zh-CN", { hour12: false })}</small>
              </span>
            </button>
            <button type="button" className="ghost danger delete" onClick={() => removeRecord(record.id)}>删除</button>
          </div>
        ))}
        {pages > 1 ? (
          <div className="history-pages">
            <button type="button" className="ghost" disabled={page <= 1} onClick={() => refreshHistory(page - 1)}>上一页</button>
            <span>{page} / {pages}</span>
            <button type="button" className="ghost" disabled={page >= pages} onClick={() => refreshHistory(page + 1)}>下一页</button>
          </div>
        ) : null}
      </section>
    </main>
  );
}
