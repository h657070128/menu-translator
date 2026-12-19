"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { readMenu } from "../lib/readMenu.mjs";
import { changeQty, cnySubtotal, describeLines, findCombination, subtotals } from "../lib/basket.mjs";

const MODES = [
  { id: "fast", label: "快速" },
  { id: "detailed", label: "精细" },
];
const MODELS = {
  fast: [{ id: "flash", label: "Qwen Flash" }],
  detailed: [
    { id: "astra", label: "GPT-6 Astra" },
    { id: "qwen_max", label: "Qwen Max" },
  ],
};
const STATUS = {
  waiting: "正在上传",
  reading: "正在识别",
  complete: "识别完成",
  empty: "没有读出菜品",
  partial: "只收到部分结果",
  failed: "识别失败",
};

function priceLabel(combo) {
  const price = combo?.original_price;
  if (!price) return "金额待确认";
  if (combo.price_status === "confirmed" && price.kind === "fixed" && price.amount) {
    const original = [price.amount, price.printed_currency].filter(Boolean).join(" ");
    return price.cny_amount ? `${original} · 约 ${price.cny_amount} 元` : original;
  }
  return price.raw_text || "金额待确认";
}

export default function App() {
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
  const [historyImage, setHistoryImage] = useState("");
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : ""), [file]);
  const abortRef = useRef(null);
  const basketCall = useRef(null);
  const fileInput = useRef(null);

  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);
  useEffect(() => { refreshHistory(); }, []);

  async function refreshHistory(nextPage = 1) {
    const response = await fetch("/api/menu/history?page=" + nextPage);
    const data = await response.json().catch(() => ({}));
    setRecords(data.records || []);
    setPage(data.page || nextPage);
    setTotal(data.total || 0);
  }

  async function openRecord(id) {
    const response = await fetch("/api/menu/history/" + id);
    if (!response.ok) return;
    const record = await response.json();
    setOpenId(id);
    setMenu({ ...record.result, status: record.status, fx: record.fx, call_id: record.call_id });
    setHistoryImage("/api/menu/history/" + id + "/image");
    setFile(null);
    if (fileInput.current) fileInput.current.value = "";
    setLines([]);
    setError("");
    setPicking(null);
  }

  function chooseFile(event) {
    const next = event.target.files?.[0] || null;
    setFile(next);
    if (!next) return;
    abortRef.current?.abort();
    setOpenId(null);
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
    setOpenId(null);
    setHistoryImage("");
    setBusy(true);
    try {
      await readMenu({
        image: file,
        mode,
        model,
        signal: controller.signal,
        onUpdate(state) {
          if (state.call_id && basketCall.current !== state.call_id) {
            basketCall.current = state.call_id;
            setLines([]);
          }
          setMenu(state);
        },
      });
    } catch (err) {
      if (err.name === "AbortError") return;
      setError(err.message || "识别失败");
    } finally {
      setBusy(false);
      refreshHistory(1);
    }
  }

  async function deleteRecord(id) {
    if (!window.confirm("删除这条识别记录？")) return;
    const response = await fetch("/api/menu/history/" + id, { method: "DELETE" });
    if (!response.ok) return;
    if (openId === id) {
      setOpenId(null);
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
    if (mode === "detailed" && groups.length > 0) {
      setPicking({
        dish,
        selected: Object.fromEntries(groups.map((group) => [group.option_group_id, group.options[0]?.option_id])),
      });
      return;
    }
    const combo = dish.ordering.combinations.find((item) => item.combination_id === dish.ordering.presentation.default_combination_id);
    setLines((current) => changeQty(current, dish, combo, 1));
  }

  const described = describeLines(lines, menu?.items || []);
  const totals = subtotals(described);
  const yuan = cnySubtotal(described);
  const pending = described.filter((line) => !line.payable);

  return (
    <main>
      <header>
        <p className="eyebrow">乌兹别克斯坦旅行</p>
        <h1>菜单翻译</h1>
        <p>快速档直接记菜。精细档先选规格和口味，再按选中的组合算价。标价会按当天汇率换成人民币。</p>
      </header>
      <section className="history">
        <h2>识别记录</h2>
        {records.length === 0 ? <p>还没有保存过菜单。</p> : null}
        {records.map((record) => (
          <div className="history-row" key={record.id}>
            <button type="button" onClick={() => openRecord(record.id)}>
              <img src={"/api/menu/history/" + record.id + "/thumb"} alt="" />
              <span>{new Date(record.created_at).toLocaleString("zh-CN", { hour12: false })} · {record.title} · {record.item_count} 道</span>
            </button>
            <button type="button" onClick={() => deleteRecord(record.id)}>删除</button>
          </div>
        ))}
        {total > 0 ? (
          <div className="history-pages">
            <button type="button" disabled={page <= 1} onClick={() => refreshHistory(page - 1)}>上一页</button>
            <span>第 {page} / {Math.max(1, Math.ceil(total / 10))} 页</span>
            <button type="button" disabled={page >= Math.ceil(total / 10)} onClick={() => refreshHistory(page + 1)}>下一页</button>
          </div>
        ) : null}
      </section>
      <form onSubmit={recognize}>
        <div className="modes" role="group" aria-label="识别档位">
          {MODES.map((item) => (
            <button key={item.id} type="button" aria-pressed={mode === item.id} onClick={() => chooseMode(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <label>
          模型
          <select value={model} onChange={(event) => setModel(event.target.value)}>
            {MODELS[mode].map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </select>
        </label>
        <label className="picker">
          <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" onChange={chooseFile} />
          <span>{file ? file.name : "选择菜单照片"}</span>
        </label>
        {historyImage ? <img src={historyImage} alt="这次识别的菜单" /> : preview ? <img src={preview} alt="待识别的菜单" /> : null}
        <button type="submit" disabled={!file || busy}>开始识别</button>
        {busy ? (
          <button type="button" onClick={() => abortRef.current?.abort()}>取消</button>
        ) : null}
      </form>
      {error ? <p className="error">{error}</p> : null}
      {menu ? <p>{STATUS[menu.status] || menu.status}</p> : null}
      {menu?.fx?.perCny?.UZS ? <p>汇率：1 元 ≈ {Number(menu.fx.perCny.UZS).toLocaleString("zh-CN")} 苏姆，更新于 {menu.fx.asOf}</p> : null}
      <section>
        {(menu?.items || []).map((dish) => (
          <article key={dish.dish_id}>
            <div>
              <h2>{dish.chinese_name || dish.original_name}</h2>
              {dish.chinese_name ? <p>{dish.original_name}</p> : null}
              {dish.explanation ? <p>{dish.explanation}</p> : null}
              {dish.display_note?.original ? <p className="note">{dish.display_note.original}</p> : null}
              {dish.display_note?.chinese ? <p className="note">{dish.display_note.chinese}</p> : null}
              <ul>
                {(dish.ordering.presentation.price_rows.length ? dish.ordering.presentation.price_rows : [{ combination_ids: [dish.ordering.presentation.default_combination_id], original_label: null }]).map((row) => {
                  const combo = dish.ordering.combinations.find((item) => row.combination_ids.includes(item.combination_id));
                  return <li key={row.combination_ids.join("-")}>{row.chinese_label || row.original_label || "价格"} · {priceLabel(combo)}</li>;
                })}
              </ul>
            </div>
            <button type="button" onClick={() => addDish(dish)}>
              {mode === "detailed" && dish.ordering.option_groups.length ? "选规格" : "加一份"}
            </button>
          </article>
        ))}
      </section>
      {picking ? (
        <form className="picker-sheet" onSubmit={(event) => {
          event.preventDefault();
          const ids = Object.values(picking.selected);
          const combo = findCombination(picking.dish, ids);
          if (combo) setLines((current) => changeQty(current, picking.dish, combo, 1));
          setPicking(null);
        }}>
          <h2>{picking.dish.chinese_name || picking.dish.original_name}</h2>
          {picking.dish.ordering.option_groups.map((group) => (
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
          <button type="submit">按这个组合加一份</button>
          <button type="button" onClick={() => setPicking(null)}>关闭</button>
        </form>
      ) : null}
      <aside>
        <h2>购物篮</h2>
        {described.length === 0 ? <p>还没有加菜。</p> : null}
        {described.map((line) => {
          const dish = menu?.items.find((item) => item.dish_id === line.dishId);
          const combo = dish?.ordering.combinations.find((item) => item.combination_id === line.combinationId);
          return (
            <p key={line.key}>
              {line.name} {line.label} × {line.qty} · {line.payable ? `${line.amount} ${line.currency}${line.cny ? ` · 约 ${line.cny} 元` : ""}` : line.raw || "金额待确认"}
              {line.available ? "" : " · 这个组合已失效"}
              <button type="button" onClick={() => dish && setLines((current) => changeQty(current, dish, combo, -1))}>减</button>
              <button type="button" disabled={!line.available} onClick={() => dish && setLines((current) => changeQty(current, dish, combo, 1))}>加</button>
            </p>
          );
        })}
        {totals.map(([currency, amount]) => <p key={currency}>小计 {amount} {currency}</p>)}
        {yuan ? <p>人民币小计约 {yuan} 元</p> : null}
        {pending.length ? <p>另有 {pending.length} 项金额待确认，没有计入小计。</p> : null}
      </aside>
    </main>
  );
}
