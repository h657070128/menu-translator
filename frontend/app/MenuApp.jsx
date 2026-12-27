"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { readMenu } from "../lib/readMenu.mjs";
import { changeQty, cnySubtotal, describeLines, findCombination, subtotals, uzbekSummary } from "../lib/basket.mjs";

const MODES = [
  { id: "fast", label: "快速" },
  { id: "detailed", label: "精细" },
];
const MODELS = {
  fast: [
    { id: "flash", label: "Qwen Flash" },
    { id: "sol", label: "GPT-6.2 Sol" },
    { id: "luna", label: "GPT-6 Luna" },
    { id: "qwen_max", label: "Qwen Max" },
  ],
  detailed: [
    { id: "flash", label: "Qwen Flash" },
    { id: "sol", label: "GPT-6.2 Sol" },
    { id: "luna", label: "GPT-6 Luna" },
    { id: "qwen_max", label: "Qwen Max" },
  ],
};
const MODEL_LABELS = Object.fromEntries(MODELS.fast.map((m) => [m.id, m.label]));
const STATUS = {
  waiting: "正在上传",
  reading: "正在识别",
  complete: "识别完成",
  empty: "没有读出菜品",
  partial: "只收到部分结果",
  failed: "识别失败",
};

function thousands(text) {
  const match = String(text || "").match(/(\d{1,3}(?:\.\d{3})+|\d{1,3}(?:[ \u00a0]\d{3})+|\d{4,})/);
  if (!match) return null;
  return match[1].replace(/[.\s\u00a0]/g, "");
}

function cnyOf(amount, fx) {
  const per = Number(fx?.perCny?.UZS);
  if (!amount || !per) return null;
  return (Math.round((Number(amount) / per) * 100) / 100).toFixed(2);
}

function foreignCurrencies(menu) {
  const codes = (menu?.currency_evidence || []).map((entry) => entry.code).filter(Boolean);
  return codes.length && !codes.includes("UZS") ? codes : [];
}

function pricedText(amount, fx) {
  const cny = cnyOf(amount, fx);
  const original = `${amount} ${fx?.foreign || "UZS"}`;
  return cny ? `${original} · 约 ${cny} 元` : original;
}

function priceMatch(text) {
  const matches = [...String(text || "").matchAll(/(\d{1,3}(?:\.\d{3})+|\d{1,3}(?:[ \u00a0]\d{3})+|\d{4,})/g)];
  return matches.length ? matches[matches.length - 1] : null;
}

function priceParts(text) {
  return String(text || "").split(/\s*[·/]\s*/).flatMap((segment) => {
    const clean = segment.replace(/（约\s*[\d.]+\s*元）/g, "").trim();
    const match = priceMatch(clean);
    if (!match) return [];
    const amount = match[1].replace(/[.\s\u00a0]/g, "");
    if (!amount || Number(amount) < 1000) return [];
    const label = clean.slice(0, match.index).replace(/so['’ʻʼ`]?m|сўм|сум|\buzs\b|\bsom\b/gi, "").trim();
    return [{ label: label || "价格", amount }];
  });
}

function notePrices(dish, fx) {
  for (const note of [dish.display_note?.chinese, dish.display_note?.original]) {
    const rows = priceParts(note);
    if (rows.length) return rows.map((row) => ({ label: row.label, text: pricedText(row.amount, fx) }));
  }
  return [];
}

function dishNotes(dish) {
  const original = visibleNote(dish.display_note?.original);
  const chinese = visibleNote(dish.display_note?.chinese);
  if (original && chinese && original === chinese) return [chinese];
  return [original, chinese].filter(Boolean);
}

function priceLabel(combo, fx) {
  const price = combo?.original_price;
  if (!price) return "金额待确认";
  if (combo.price_status === "confirmed" && price.kind === "fixed" && price.amount) {
    const original = [price.amount, price.printed_currency].filter(Boolean).join(" ");
    return price.cny_amount ? `${original} · 约 ${price.cny_amount} 元` : original;
  }
  const raw = price.raw_text || "";
  const parts = priceParts(raw);
  if (parts.length > 1) return parts.map((part) => pricedText(part.amount, fx)).join(" / ");
  if (parts.length === 1) return pricedText(parts[0].amount, fx);
  return raw || "金额待确认";
}

function visibleNote(text) {
  if (!text) return "";
  return String(text).split(" · ").filter((segment) => {
    const clean = segment.replace(/（约\s*[\d.]+\s*元）/g, "").trim();
    const amount = thousands(clean);
    return !(amount && Number(amount) >= 1000);
  }).join(" · ").trim();
}

function amountFromText(text) {
  const match = priceMatch(text);
  if (!match) return null;
  const amount = match[1].replace(/[.\s\u00a0]/g, "");
  return amount && Number(amount) >= 1000 ? amount : null;
}

function pricedChoices(dish, fx) {
  if ((dish.ordering?.option_groups || []).length) return [];
  const rows = dishPrices(dish, fx).filter((row) => amountFromText(row.text) || /\d/.test(row.text));
  if (rows.length < 2) return [];
  const original = priceParts(dish.display_note?.original);
  return rows.map((row, index) => {
    const amount = amountFromText(row.text);
    return {
      id: String(index),
      label: row.label,
      originalLabel: original[index]?.label || row.label,
      amount,
      cny: amount ? cnyOf(amount, fx) : null,
      text: row.text,
    };
  });
}

function dishPrices(dish, fx) {
  const rows = dish.ordering.presentation.price_rows.length
    ? dish.ordering.presentation.price_rows
    : [{ combination_ids: [dish.ordering.presentation.default_combination_id], original_label: null }];
  const rendered = rows.map((row) => {
    const combo = dish.ordering.combinations.find((item) => row.combination_ids.includes(item.combination_id));
    return { key: row.combination_ids.join("-"), label: row.chinese_label || row.original_label || "价格", text: priceLabel(combo, fx) };
  });
  const extra = notePrices(dish, fx);
  if (extra.length > 1 || rendered.every((row) => row.text === "金额待确认" || !/\d/.test(row.text))) {
    if (extra.length) return extra.map((row, index) => ({ key: "note-" + index, ...row }));
  }
  const combo = dish.ordering.combinations.find((item) => item.combination_id === dish.ordering.presentation.default_combination_id);
  const multi = priceParts(combo?.original_price?.raw_text);
  if (multi.length > 1 && rendered.length === 1) {
    return multi.map((row, index) => ({ key: "multi-" + index, label: row.label, text: pricedText(row.amount, fx) }));
  }
  return rendered;
}

export default function App({ givenInvite = "", embedded = false }) {
  const [ready, setReady] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [invite, setInvite] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [opening, setOpening] = useState(false);
  const [openingId, setOpeningId] = useState(null);
  const [mode, setMode] = useState("fast");
  const [model, setModel] = useState("flash");
  const [file, setFile] = useState(null);
  const [menu, setMenu] = useState(null);
  const [error, setError] = useState("");
  const [lines, setLines] = useState([]);
  const [picking, setPicking] = useState(null);
  const [busy, setBusy] = useState(false);
  const [records, setRecords] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [openId, setOpenId] = useState(null);
  const [cropId, setCropId] = useState(null);
  const [showCrops, setShowCrops] = useState(false);
  const [historyImage, setHistoryImage] = useState("");
  const [zoom, setZoom] = useState(null);
  const [toast, setToast] = useState("");
  const [basketOpen, setBasketOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : ""), [file]);
  const abortRef = useRef(null);
  const basketCall = useRef(null);
  const basketReady = useRef(false);
  const fileInput = useRef(null);
  const shownImage = historyImage || preview;
  const inviteQuery = inviteCode ? "invite=" + encodeURIComponent(inviteCode) : "";
  const cartCount = lines.reduce((sum, line) => sum + line.qty, 0);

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
  useEffect(() => {
    if (givenInvite) {
      setInviteCode(givenInvite);
      setUnlocked(true);
      setReady(true);
      return;
    }
    const saved = sessionStorage.getItem("menu_invite") || "";
    fetch("/api/menu/session", { headers: saved ? { "X-Invite-Code": saved } : {} }).then((response) => response.json()).then((data) => {
      if (data.ok && data.code) {
        sessionStorage.setItem("menu_invite", data.code);
        setInviteCode(data.code);
        setUnlocked(true);
      }
      setReady(true);
    }).catch(() => setReady(true));
  }, [givenInvite]);
  useEffect(() => { if (unlocked && inviteCode) refreshHistory(); }, [unlocked, inviteCode]);
  useEffect(() => {
    if (!zoom && !basketOpen) return undefined;
    const close = (event) => {
      if (event.key !== "Escape") return;
      setZoom(null);
      setBasketOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [zoom, basketOpen]);
  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(""), 1800);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => { if (!cartCount) setBasketOpen(false); }, [cartCount]);
  useEffect(() => {
    if (!openId || !basketReady.current) return undefined;
    const timer = setTimeout(() => {
      api("/api/menu/history/" + openId + "/basket", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lines }),
      }).catch(() => {});
    }, 200);
    return () => clearTimeout(timer);
  }, [lines, openId, inviteCode]);

  async function refreshHistory(nextPage = 1) {
    setHistoryLoading(true);
    try {
      const response = await api("/api/menu/history?page=" + nextPage);
      if (response.status === 401) {
        setUnlocked(false);
        return null;
      }
      const data = await response.json().catch(() => ({}));
      setRecords(data.records || []);
      setPage(data.page || nextPage);
      setTotal(data.total || 0);
      return data;
    } finally {
      setHistoryLoading(false);
    }
  }

  async function unlock(event) {
    event.preventDefault();
    setInviteError("");
    const response = await fetch("/api/menu/invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: invite.trim() }),
    });
    if (!response.ok) {
      setInviteError("邀请码不正确");
      return;
    }
    const code = invite.trim();
    sessionStorage.setItem("menu_invite", code);
    setInviteCode(code);
    setUnlocked(true);
  }

  async function openRecord(id) {
    setOpening(true);
    setOpeningId(id);
    setError("");
    try {
      const response = await api("/api/menu/history/" + id);
      if (response.status === 401) {
        setUnlocked(false);
        return;
      }
      if (!response.ok) return;
      const record = await response.json();
      basketReady.current = false;
      setOpenId(id);
      setCropId(record.mode === "detailed" ? id : null);
      setShowCrops(record.mode === "detailed");
      setMenu({ ...record.result, status: record.status, fx: record.fx, call_id: record.call_id, mode: record.mode });
      setHistoryImage("/api/menu/history/" + id + "/image");
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setLines(Array.isArray(record.basket) ? record.basket : []);
      setPicking(null);
      setBasketOpen(false);
      basketReady.current = true;
    } finally {
      setOpening(false);
      setOpeningId(null);
    }
  }

  function chooseFile(event) {
    const next = event.target.files?.[0] || null;
    setFile(next);
    if (!next) return;
    abortRef.current?.abort();
    basketReady.current = false;
    setOpenId(null);
    setCropId(null);
    setShowCrops(false);
    setHistoryImage("");
    setMenu(null);
    setLines([]);
    setError("");
    setPicking(null);
    basketCall.current = null;
  }

  function chooseMode(next) {
    setMode(next);
    setModel(MODELS[next][0].id);
  }

  async function recognize(event) {
    event.preventDefault();
    if (!file) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError("");
    setMenu(null);
    setLines([]);
    setPicking(null);
    basketCall.current = null;
    basketReady.current = false;
    setOpenId(null);
    setCropId(null);
    setShowCrops(false);
    setHistoryImage("");
    setBusy(true);
    try {
      const state = await readMenu({
        image: file,
        mode,
        model,
        inviteCode,
        signal: controller.signal,
        onUpdate(next) {
          if (next.call_id && basketCall.current !== next.call_id) {
            basketCall.current = next.call_id;
            setLines([]);
          }
          setMenu(next);
        },
      });
      const data = await refreshHistory(1);
      const saved = (data?.records || []).find((record) => record.call_id && record.call_id === state?.call_id);
      if (saved) {
        setCropId(saved.mode === "detailed" ? saved.id : null);
        setShowCrops(saved.mode === "detailed");
        setOpenId(saved.id);
        basketReady.current = true;
      }
    } catch (err) {
      if (err.name === "AbortError") return;
      setError(err.message === "INVITE_REQUIRED" ? "需要邀请码" : (err.message || "识别失败"));
      setMenu((current) => current || { status: "failed", items: [] });
    } finally {
      setBusy(false);
    }
  }

  async function deleteRecord(id) {
    if (!window.confirm("删除这条识别记录？")) return;
    const response = await api("/api/menu/history/" + id, { method: "DELETE" });
    if (!response.ok) return;
    if (openId === id) {
      basketReady.current = false;
      setOpenId(null);
      setCropId(null);
      setShowCrops(false);
      setMenu(null);
      setHistoryImage("");
      setLines([]);
      setPicking(null);
    }
    const pages = Math.max(1, Math.ceil((total - 1) / 10));
    refreshHistory(Math.min(page, pages));
  }

  function addDish(dish) {
    const groups = dish.ordering.option_groups;
    if (groups.length > 0) {
      setPicking({
        dish,
        selected: Object.fromEntries(groups.map((group) => [group.option_group_id, group.options[0]?.option_id])),
      });
      return;
    }
    const choices = pricedChoices(dish, menu?.fx);
    if (choices.length > 1) {
      setPicking({ dish, choices, selectedChoice: choices[0].id });
      return;
    }
    const combo = dish.ordering.combinations.find((item) => item.combination_id === dish.ordering.presentation.default_combination_id);
    setLines((current) => changeQty(current, dish, combo, 1));
    setToast("添加成功");
  }

  const described = describeLines(lines, menu?.items || []);
  const dishQty = (dishId) => lines.filter((line) => line.dishId === dishId).reduce((sum, line) => sum + line.qty, 0);
  const totals = subtotals(described);
  const yuan = cnySubtotal(described);
  const pending = described.filter((line) => !line.payable);
  const foreign = foreignCurrencies(menu);
  const priceFx = foreign.length ? { foreign: foreign[0] } : menu?.fx;
  const failed = Boolean(error) || menu?.status === "failed";
  const reading = busy || menu?.status === "reading" || menu?.status === "waiting";

  if (!ready) return <main className="gate"><p>正在打开…</p></main>;
  if (!unlocked && !embedded) {
    return (
      <main className="gate">
        <form className="invite" onSubmit={unlock}>
          <p className="eyebrow">乌兹别克斯坦旅行</p>
          <h1>菜单翻译</h1>
          <p>输入邀请码后才能识别菜单。</p>
          <input value={invite} onChange={(event) => setInvite(event.target.value)} placeholder="邀请码" autoComplete="off" />
          <button type="submit">进入</button>
          {inviteError ? <p className="status bad">{inviteError}</p> : null}
        </form>
      </main>
    );
  }

  return (
    <main>
      {embedded ? null : (
        <header>
          <p className="eyebrow">乌兹别克斯坦旅行</p>
          <h1>菜单翻译</h1>
          <p>拍下菜单，逐道看成中文。价格会按当天汇率换成人民币。</p>
        </header>
      )}

      <section className="panel history">
        <div className="panel-head">
          <h2>识别记录</h2>
          <span>{historyLoading ? "" : total + " 条"}</span>
        </div>
        {historyLoading ? (
          <p className="status busy" role="status">
            <span className="spinner" aria-hidden="true" />
            正在加载识别记录
          </p>
        ) : null}
        {!historyLoading && records.length === 0 ? <p className="muted">还没有保存过菜单。</p> : null}
        {records.map((record) => (
          <div className="history-row" key={record.id}>
            <button type="button" onClick={() => openRecord(record.id)} aria-busy={openingId === record.id}>
              <img src={media("/api/menu/history/" + record.id + "/thumb")} alt="" />
              <span>
                <strong>
                  {record.title}
                  <em className={"mode-tag " + (record.mode === "detailed" ? "detailed" : "fast")}>
                    {record.mode === "detailed" ? "精细" : "快速"}
                  </em>
                  <em className="mode-tag model">{MODEL_LABELS[record.model_name] || record.model_name}</em>
                </strong>
                <small>{new Date(record.created_at).toLocaleString("zh-CN", { hour12: false })} · {record.item_count} 道</small>
              </span>
              {openingId === record.id ? <span className="spinner" aria-hidden="true" /> : null}
            </button>
            <button type="button" className="ghost danger delete" onClick={() => deleteRecord(record.id)}>删除</button>
          </div>
        ))}
        {total > 0 ? (
          <div className="history-pages">
            <button type="button" className="ghost" disabled={page <= 1} onClick={() => refreshHistory(page - 1)}>上一页</button>
            <span>第 {page} / {Math.max(1, Math.ceil(total / 10))} 页</span>
            <button type="button" className="ghost" disabled={page >= Math.ceil(total / 10)} onClick={() => refreshHistory(page + 1)}>下一页</button>
          </div>
        ) : null}
      </section>

      <form className="panel" onSubmit={recognize}>
        <div className="modes" role="group" aria-label="识别档位">
          {MODES.map((item) => (
            <button key={item.id} type="button" aria-pressed={mode === item.id} onClick={() => chooseMode(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <label className="model">
          模型
          <select value={model} onChange={(event) => setModel(event.target.value)}>
            {MODELS[mode].map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </select>
        </label>
        <label className="picker">
          <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" onChange={chooseFile} />
          <strong>{file ? file.name : "选择菜单照片"}</strong>
          <span>支持 JPEG、PNG、WebP</span>
        </label>
        {shownImage ? (
          <button type="button" className="photo" onClick={() => setZoom({ src: historyImage ? media(historyImage) : shownImage, alt: "菜单原图" })}>
            <img src={historyImage ? media(historyImage) : shownImage} alt="菜单原图，点击放大" />
          </button>
        ) : null}
        <div className="actions">
          <button type="submit" disabled={!file || busy}>开始识别</button>
          {busy ? <button type="button" className="ghost" onClick={() => abortRef.current?.abort()}>取消</button> : null}
        </div>
      </form>

      {opening ? (
        <p className="status busy" role="status">
          <span className="spinner" aria-hidden="true" />
          正在打开这条记录，第一次可能需要一会儿
        </p>
      ) : null}
      {reading ? (
        <p className="status busy" role="status">
          <span className="spinner" aria-hidden="true" />
          正在识别，菜品会一道一道出现
        </p>
      ) : null}
      {error ? <p className="status bad">{error === "识别失败" ? error : "识别失败 · " + error}</p> : null}
      {menu && !reading ? <p className={failed ? "status bad" : "status"}>{STATUS[menu.status] || menu.status}</p> : null}
      {menu && !reading && foreign.length ? (
        <p className="status warn">这看起来不是乌兹别克斯坦的菜单（币种：{foreign.join("、")}），仍会翻译，但不换算成人民币。</p>
      ) : null}
      {!foreign.length && menu?.fx?.perCny?.UZS ? <p className="fx">汇率：1 元 ≈ {Number(menu.fx.perCny.UZS).toLocaleString("zh-CN")} 苏姆，更新于 {menu.fx.asOf}</p> : null}

      <section className="dishes">
        {(menu?.items || []).map((dish) => (
          <article key={dish.dish_id} className={showCrops && cropId ? "" : "no-crop"}>
            {showCrops && cropId ? (
              <button
                type="button"
                className="crop"
                onClick={() => setZoom({ src: media("/api/menu/history/" + cropId + "/crop/" + dish.dish_id + "?full=1"), alt: dish.chinese_name || dish.original_name })}
              >
                <img src={media("/api/menu/history/" + cropId + "/crop/" + dish.dish_id)} alt={(dish.chinese_name || dish.original_name) + " 在原图中的样子"} />
              </button>
            ) : showCrops ? <div className="crop placeholder" aria-hidden="true" /> : null}
            <div className="dish-body">
              <h2>{dish.chinese_name || dish.original_name}</h2>
              {dish.chinese_name ? <p className="original">{dish.original_name}</p> : null}
              {dish.explanation ? <p>{dish.explanation}</p> : null}
              {dishNotes(dish).map((note) => <p className="note" key={note}>{note}</p>)}
              <ul>
                {dishPrices(dish, priceFx).map((row) => (
                  <li key={row.key}>{row.label} · {row.text}</li>
                ))}
              </ul>
            </div>
            <button type="button" className="add" onClick={() => addDish(dish)}>
              加一份
              {dishQty(dish.dish_id) ? <b>{dishQty(dish.dish_id)}</b> : null}
            </button>
          </article>
        ))}
      </section>

      {picking ? (
        <form className="picker-sheet panel" onSubmit={(event) => {
          event.preventDefault();
          if (picking.choices) {
            const choice = picking.choices.find((item) => item.id === picking.selectedChoice);
            if (choice) {
              setLines((current) => changeQty(current, picking.dish, null, 1, choice));
              setToast("添加成功");
            }
          } else {
            const ids = Object.values(picking.selected);
            const combo = findCombination(picking.dish, ids);
            if (combo) {
              setLines((current) => changeQty(current, picking.dish, combo, 1));
              setToast("添加成功");
            }
          }
          setPicking(null);
        }}>
          <h2>{picking.dish.chinese_name || picking.dish.original_name}</h2>
          <p>请选择要加的那一种</p>
          {picking.choices ? (
            <fieldset>
              <legend>选项</legend>
              {picking.choices.map((choice) => (
                <label key={choice.id}>
                  <input
                    type="radio"
                    name="choice"
                    checked={picking.selectedChoice === choice.id}
                    onChange={() => setPicking({ ...picking, selectedChoice: choice.id })}
                  />
                  {choice.label} · {choice.text}
                </label>
              ))}
            </fieldset>
          ) : picking.dish.ordering.option_groups.map((group) => (
            <fieldset key={group.option_group_id}>
              <legend>{group.chinese_label || group.original_label || "选项"}</legend>
              {group.options.map((option) => (
                <label key={option.option_id}>
                  <input
                    type="radio"
                    name={group.option_group_id}
                    checked={picking.selected[group.option_group_id] === option.option_id}
                    onChange={() => setPicking({ ...picking, selected: { ...picking.selected, [group.option_group_id]: option.option_id } })}
                  />
                  {option.chinese_label || option.original_label}
                </label>
              ))}
            </fieldset>
          ))}
          <button type="submit">按这个选择加一份</button>
          <button type="button" className="ghost" onClick={() => setPicking(null)}>关闭</button>
        </form>
      ) : null}

      {described.length ? (
        <button type="button" className="cart-fab" onClick={() => setBasketOpen(true)} aria-label="打开购物篮">
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
            <path fill="#ffffff" d="M7 18c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm10 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zM7.2 14.6l.1-.2.9-1.6h7.5c.75 0 1.4-.41 1.74-1.03L21 5H6.21L5.27 3H2v2h2l3.6 7.59L6.25 14c-.16.28-.25.61-.25.96C6 16.1 6.9 17 8 17h12v-2H8.42c-.14 0-.25-.11-.25-.25z" />
          </svg>
          <b>{cartCount}</b>
        </button>
      ) : null}

      {basketOpen ? (
        <div className="drawer-mask" onClick={() => setBasketOpen(false)}>
          <aside className="drawer basket" onClick={(event) => event.stopPropagation()}>
            <div className="panel-head">
              <h2>购物篮</h2>
              <button type="button" className="ghost" onClick={() => setBasketOpen(false)}>关闭</button>
            </div>
            {described.map((line) => {
              const dish = menu?.items.find((item) => item.dish_id === line.dishId);
              const combo = dish?.ordering.combinations.find((item) => item.combination_id === line.combinationId);
              return (
                <p key={line.key}>
                  {line.name} {line.label} × {line.qty} · {line.payable ? `${line.amount} ${line.currency}${line.cny ? ` · 约 ${line.cny} 元` : ""}` : line.raw || "金额待确认"}
                  {line.available ? "" : " · 这个组合已失效"}
                  <button type="button" className="qty minus" aria-label="减" onClick={() => dish && setLines((current) => changeQty(current, dish, combo, -1, line.variant))}>−</button>
                  <button type="button" className="qty plus" aria-label="加" disabled={!line.available} onClick={() => dish && setLines((current) => changeQty(current, dish, combo, 1, line.variant))}>+</button>
                </p>
              );
            })}
            {totals.map(([currency, amount]) => <p key={currency}>小计 {amount} {currency}</p>)}
            {yuan ? <p>人民币小计约 {yuan} 元</p> : null}
            {pending.length ? <p>另有 {pending.length} 项金额待确认，没有计入小计。</p> : null}
            <h3>给店员看</h3>
            <pre className="uzbek-summary">{uzbekSummary(described)}</pre>
          </aside>
        </div>
      ) : null}

      {toast ? <p className="toast" role="status">{toast}</p> : null}

      {zoom ? (
        <div className="lightbox" role="dialog" aria-modal="true" onClick={() => setZoom(null)}>
          <img src={zoom.src} alt={zoom.alt} />
        </div>
      ) : null}
    </main>
  );
}
