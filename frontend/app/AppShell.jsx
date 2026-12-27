"use client";

import { useEffect, useState } from "react";
import MenuApp from "./MenuApp";
import TourApp from "./TourApp";
import TranslateApp from "./TranslateApp";

const TABS = [
  { id: "menu", label: "菜单翻译", lead: "拍下菜单，逐道看成中文。价格会按当天汇率换成人民币。" },
  { id: "tour", label: "带你游乌兹", feature: "tour", lead: "拍下建筑、说明牌或文物。可以补一句你想问的话，讲解会从照片出发，连到同时期的中国和周边历史。讲完后还可以继续追问。" },
  { id: "translate", label: "实时翻译", lead: "按下一种语言开始听。识别到的话会显示出来，并读出译文。也可以拍下招牌或菜单上的文字。" },
];

export default function AppShell() {
  const [ready, setReady] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [invite, setInvite] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [features, setFeatures] = useState({ tour: true });
  const [tab, setTab] = useState("menu");

  useEffect(() => {
    const saved = sessionStorage.getItem("menu_invite") || "";
    fetch("/api/menu/session", { headers: saved ? { "X-Invite-Code": saved } : {} }).then((response) => response.json()).then((data) => {
      if (data.ok && data.code) {
        sessionStorage.setItem("menu_invite", data.code);
        setInviteCode(data.code);
        setUnlocked(true);
        if (data.features) setFeatures(data.features);
      }
      setReady(true);
    }).catch(() => setReady(true));
  }, []);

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
    const data = await response.json().catch(() => ({}));
    const code = invite.trim();
    sessionStorage.setItem("menu_invite", code);
    setInviteCode(code);
    setUnlocked(true);
    if (data.features) setFeatures(data.features);
  }

  const visible = TABS.filter((item) => !item.feature || features[item.feature]);
  const current = visible.some((item) => item.id === tab) ? tab : "menu";
  const active = visible.find((item) => item.id === current) || visible[0];

  if (!ready) return <main className="gate"><p>正在打开…</p></main>;
  if (!unlocked) {
    return (
      <main className="gate">
        <form className="invite" onSubmit={unlock}>
          <p className="eyebrow">乌兹别克斯坦旅行</p>
          <h1>菜单翻译</h1>
          <p>输入邀请码后才能使用。</p>
          <input value={invite} onChange={(event) => setInvite(event.target.value)} placeholder="邀请码" autoComplete="off" />
          <button type="submit">进入</button>
          {inviteError ? <p className="status bad">{inviteError}</p> : null}
        </form>
      </main>
    );
  }

  return (
    <div className="shell">
      <header className="app-head">
        <p className="eyebrow">乌兹别克斯坦旅行</p>
        <nav className="tabs" aria-label="功能">
          {visible.map((item) => (
            <button key={item.id} type="button" className={current === item.id ? "tab on" : "tab"} onClick={() => setTab(item.id)}>
              {item.label}
            </button>
          ))}
        </nav>
        <p>{active?.lead}</p>
      </header>
      {current === "menu" ? <MenuApp givenInvite={inviteCode} embedded /> : null}
      {current === "tour" ? <TourApp inviteCode={inviteCode} /> : null}
      {current === "translate" ? <TranslateApp inviteCode={inviteCode} /> : null}
    </div>
  );
}
