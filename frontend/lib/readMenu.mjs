import { createParser } from "eventsource-parser";

const keys = { groups: "group_id", items: "dish_id", evidence: "evidence_id", issues: "issue_id" };

export async function readMenu({ image, mode, model, signal, onUpdate, url = "/api/menu/recognize", accessToken, inviteCode }) {
  const endpoint = new URL(url, globalThis.location.href);
  endpoint.searchParams.set("mode", mode);
  if (model) endpoint.searchParams.set("model", model);
  const body = new FormData();
  body.append("image", image);
  const headers = accessToken ? { Authorization: "Bearer " + accessToken } : {};
  if (inviteCode) headers["X-Invite-Code"] = inviteCode;
  const response = await fetch(endpoint, { method: "POST", headers, body, signal });
  if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error ?? "HTTP_" + response.status);
  }

  let state = { status: "waiting", revision: -1, groups: [], items: [], issues: [], evidence: [],
    menu_title: null, currency_evidence: [] };
  let sequence = 0, ended = false;
  const publish = next => { state = next; onUpdate?.(state); };
  const parser = createParser({ onEvent(event) {
    const id = Number(event.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error("INVALID_SEQUENCE");
    if (id <= sequence) return;
    if (id !== sequence + 1 || ended) throw new Error("INVALID_SEQUENCE");
    sequence = id;
    const payload = JSON.parse(event.data);
    if (event.event === "call.started" && id === 1) {
      publish({ ...state, status: "reading", call_id: payload.call_id, preset: payload.preset, fx: payload.fx ?? null });
    } else if (event.event === "menu.patch" && state.status === "reading") {
      if (payload.revision !== state.revision + 1) throw new Error("INVALID_REVISION");
      const next = { ...state, ...payload.changes, revision: payload.revision };
      for (const [collection, key] of Object.entries(keys)) {
        const merged = new Map(state[collection].map(item => [item[key], item]));
        for (const item of payload.changes[collection]) merged.set(item[key], item);
        next[collection] = [...merged.values()].sort((a, b) =>
          (a.order_key ?? 0) - (b.order_key ?? 0) || a[key].localeCompare(b[key])
        );
      }
      publish(next);
    } else if (event.event === "call.ended" && state.status === "reading") {
      if (!["complete", "empty", "partial", "failed"].includes(payload.status) ||
          payload.count !== state.items.length || payload.revision !== (state.revision < 0 ? null : state.revision)) {
        throw new Error("INVALID_TERMINAL");
      }
      ended = true;
      publish({ ...state, status: payload.status });
    } else {
      throw new Error("INVALID_EVENT");
    }
  } });
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      parser.feed(decoder.decode(chunk.value, { stream: true }));
    }
    parser.feed(decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (signal?.aborted) throw error;
    publish({ ...state, status: state.items.length ? "partial" : "failed" });
    return state;
  } finally {
    reader.releaseLock();
  }
  if (!ended) publish({ ...state, status: state.items.length ? "partial" : "failed" });
  return state;
}
