"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { playSpeech, stopSpeech } from "../lib/speech.mjs";
import { VISION_MODELS, modelLabel } from "../lib/models.mjs";

export default function TourApp({ inviteCode }) {
  const [file, setFile] = useState(null);
  const [note, setNote] = useState(() => (typeof window === "undefined" ? "" : sessionStorage.getItem("tour_note") || ""));
  const [story, setStory] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState("");
  const [visionModel, setVisionModel] = useState("flash");
  const [followModel, setFollowModel] = useState("flash");
  const [speaking, setSpeaking] = useState("");
  const [records, setRecords] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyImage, setHistoryImage] = useState("");
  const [locating, setLocating] = useState(false);
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : ""), [file]);
  const fileInput = useRef(null);
  const shown = historyImage || preview;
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

  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);
  useEffect(() => { refreshHistory(); }, [inviteCode]);
  useEffect(() => () => stopSpeech(), []);
  useEffect(() => {
    sessionStorage.setItem("tour_note", note);
  }, [note]);

  async function refreshHistory(nextPage = 1) {
    setHistoryLoading(true);
    try {
      const response = await api("/api/menu/tour/history?page=" + nextPage);
      const data = await response.json().catch(() => ({}));
      setRecords(data.records || []);
      setPage(data.page || nextPage);
      setTotal(data.total || 0);
    } finally {
      setHistoryLoading(false);
    }
  }

  async function tell(event) {
    event.preventDefault();
    if (!file) return;
    setBusy(true);
    setError("");
    setStory(null);
    setHistoryImage("");
    const body = new FormData();
    body.append("image", file);
    body.append("note", note);
    body.append("model", visionModel);
    try {
      const response = await api("/api/menu/tour", { method: "POST", body });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data.error === "FEATURE_DISABLED" ? "这个功能暂时关闭了" : "讲解失败，请再试一次");
        return;
      }
      setStory(data);
      await refreshHistory();
    } catch {
      setError("讲解失败，请再试一次");
    } finally {
      setBusy(false);
    }
  }

  async function ask(event) {
    event.preventDefault();
    if (!story?.id || !question.trim()) return;
    setAsking(true);
    setError("");
    try {
      const response = await api("/api/menu/tour/history/" + story.id + "/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: question.trim(), model: followModel }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError("追问失败，请再试一次");
        return;
      }
      setStory(data);
      setQuestion("");
    } catch {
      setError("追问失败，请再试一次");
    } finally {
      setAsking(false);
    }
  }

  async function openRecord(id) {
    const response = await api("/api/menu/tour/history/" + id);
    if (!response.ok) return;
    const data = await response.json();
    setStory(data);
    setHistoryImage(media("/api/menu/tour/history/" + id + "/image"));
    setFile(null);
    setQuestion("");
  }

  async function removeRecord(id) {
    await api("/api/menu/tour/history/" + id, { method: "DELETE" });
    if (story?.id === id) {
      setStory(null);
      setHistoryImage("");
    }
    await refreshHistory(page);
  }

  function stopSpeak() {
    stopSpeech();
    setSpeaking("");
  }

  async function fillLocation() {
    setLocating(true);
    setError("");
    try {
      if (!navigator.geolocation) throw new Error("NO_GEO");
      const position = await new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 12000,
          maximumAge: 30000,
        });
      });
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      const response = await api("/api/menu/tour/place?lat=" + encodeURIComponent(lat) + "&lng=" + encodeURIComponent(lng));
      const data = await response.json().catch(() => ({}));
      const place = response.ok && data.place ? data.place : lat.toFixed(5) + ", " + lng.toFixed(5);
      const line = "我现在的位置：" + place;
      setNote((current) => {
        const text = current.trim();
        if (!text) return line;
        if (text.includes(line) || text.includes(place)) return current;
        return text + "\n" + line;
      });
    } catch {
      setError("没有拿到位置，请允许浏览器使用定位");
    } finally {
      setLocating(false);
    }
  }

  async function speak(text, key) {
    if (!text) return;
    if (speaking === key) {
      stopSpeak();
      return;
    }
    setSpeaking(key);
    try {
      await playSpeech(api, text, "zh");
    } finally {
      setSpeaking((current) => (current === key ? "" : current));
    }
  }

  const pages = Math.max(1, Math.ceil(total / 10));
  const followups = story?.followups || [];

  return (
    <main>
      <section className="panel history">
        <div className="panel-head">
          <h2>讲解记录</h2>
          <span>{total} 条</span>
        </div>
        {historyLoading ? <p className="muted">正在读取记录…</p> : null}
        {!historyLoading && !records.length ? <p className="muted">还没有讲解。</p> : null}
        {records.map((record) => (
          <div className="history-row" key={record.id}>
            <button type="button" onClick={() => openRecord(record.id)}>
              <img src={media("/api/menu/tour/history/" + record.id + "/thumb")} alt="" />
              <span>
                <strong>{record.title || "景点讲解"}</strong>
                <small>{modelLabel(record.vision_model)} · {new Date(record.created_at).toLocaleString("zh-CN", { hour12: false })}</small>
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

      <form className="panel" onSubmit={tell}>
        <label className="model">
          识别模型
          <select value={visionModel} onChange={(event) => setVisionModel(event.target.value)}>
            {VISION_MODELS.map((item) => (
              <option key={item.id} value={item.id}>{item.label} · {item.name}</option>
            ))}
          </select>
        </label>
        <label className="picker">
          <input ref={fileInput} type="file" accept="image/*" onChange={(event) => {
            const next = event.target.files?.[0] || null;
            setFile(next);
            setHistoryImage("");
            setStory(null);
          }} />
          <strong>拍照或从相册选择</strong>
          <span>建筑、英文或乌兹别克文说明、文物都可以</span>
        </label>
        {shown ? <img className="photo-preview" src={shown} alt="景点照片" /> : null}
        <button type="button" className="ghost locate" onClick={fillLocation} disabled={locating || busy}>
          {locating ? "正在获取位置…" : "获取当前位置"}
        </button>
        <label>
          想补充的话（可不填）
          <textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3} placeholder="例如：这是撒马尔罕的哪一座建筑？" />
        </label>
        <button type="submit" disabled={!file || busy}>{busy ? "正在讲解…" : "开始讲解"}</button>
        {error ? <p className="status bad">{error}</p> : null}
      </form>

      {story ? (
        <section className="panel story">
          <div className="panel-head">
            <h2>{story.title}</h2>
            <button type="button" onClick={() => speak(story.story, "story")} disabled={Boolean(speaking) && speaking !== "story"}>
              {speaking === "story" ? "停止讲解" : "朗读讲解"}
            </button>
          </div>
          <p className="muted">识别模型 {modelLabel(story.vision_model)}</p>
          <p className="story-text">{story.story}</p>
          {followups.map((item, index) => (
            <article className="followup" key={index}>
              <p className="original">问：{item.question}</p>
              <p className="story-text">{item.answer}</p>
              <div className="panel-head">
                <small>追问模型 {modelLabel(item.model)}</small>
                <button type="button" className="ghost" disabled={Boolean(speaking) && speaking !== "follow-" + index} onClick={() => speak(item.answer, "follow-" + index)}>
                  {speaking === "follow-" + index ? "停止讲解" : "朗读回答"}
                </button>
              </div>
            </article>
          ))}
          <form onSubmit={ask}>
            <label className="model">
              追问模型
              <select value={followModel} onChange={(event) => setFollowModel(event.target.value)}>
                {VISION_MODELS.map((item) => (
                  <option key={item.id} value={item.id}>{item.label} · {item.name}</option>
                ))}
              </select>
            </label>
            <label>
              继续追问
              <textarea value={question} onChange={(event) => setQuestion(event.target.value)} rows={3} placeholder="例如：同一年中国是哪个朝代？" />
            </label>
            <button type="submit" disabled={!question.trim() || asking}>{asking ? "正在回答…" : "发送追问"}</button>
          </form>
        </section>
      ) : null}
    </main>
  );
}
