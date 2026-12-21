"use strict";
const { MENU_CONTRACT, initialFactBundle, resolveBundle, isBundleID } = require("./menu-rules");
const SYSTEM_PROMPT_VERSION = "menu-system-v2";
// Quality evidence remains distinct from the explicit V1.7 production acceptance decision.
const RELEASE_AUTHORIZATION = "travels-v17-production-except-share-20261113";
const configurations = [
  ["qwen_max_low", "Qwen 3.8 Max Low", "qwen3.8-max", "dashscope", { reasoning_effort: "low", response_format: { type: "json_object" }, stream: true, stream_options: { include_usage: true } }, false],
  ["sol_high", "GPT-6.2 Sol Low", "gpt-6.2-sol", "openai", { reasoning: { effort: "low" }, text: { format: { type: "json_object" } }, stream: true, image_detail: "original" }, false],
  ["luna_low", "GPT-6 Luna Medium", "gpt-6-luna", "openai", { reasoning: { effort: "medium" }, text: { format: { type: "json_object" } }, stream: true, image_detail: "original" }, false],
  ["terra_off", "GPT-6.1 Terra Off", "gpt-6.1-terra", "openai", { reasoning: { effort: "none" }, text: { format: { type: "json_object" } }, stream: true, image_detail: "original" }, false],
  ["qwen_flash_off", "Qwen 3.8 Flash Off", "qwen3.8-flash", "dashscope", { reasoning_effort: "none", response_format: { type: "json_object" }, stream: true, stream_options: { include_usage: true } }, true],
  ["deepseek_flash_off", "DeepSeek Flash Off", "deepseek-flash", "deepseek", { thinking: { type: "disabled" }, response_format: { type: "json_object" }, stream: true, stream_options: { include_usage: true } }, true],
];
function presets(env = process.env, version) {
  let gates = {};
  try { gates = JSON.parse(env.MENU_PRESET_CAPABILITIES || "{}"); } catch (_) { /* Fail closed. */ }
  const entries = configurations.map(([preset_id, name, model, provider, parameters, experimental]) => {
    const gate = gates?.[preset_id];
    const productionAcceptance = env.APP_ENV === "prod" && gate?.environment === "prod" &&
      gate.release_authorization_id === RELEASE_AUTHORIZATION && gate.quality_acceptance === "pending_user_production";
    const qualityReady = typeof gate?.quality_evidence_version === "string" && !!gate.quality_evidence_version &&
      (preset_id !== "qwen_max_low" || gate.hard_menu_gate_pass === true);
    const available = ["test", "prod"].includes(env.APP_ENV) && env.MENU_AI_ENABLED === "true" && gate?.enabled === true && gate.environment === env.APP_ENV &&
      gate.config_revision === "menu-preset-v1" && gate.menu_contract === MENU_CONTRACT &&
      typeof gate.runtime_path_evidence_version === "string" && !!gate.runtime_path_evidence_version &&
      (env.APP_ENV === "prod" ? productionAcceptance : qualityReady);
    const rules = version === undefined ? initialFactBundle(preset_id) : isBundleID(version) ? resolveBundle(version) : null;
    const request = rules?.manifest.request;
    const profile = request?.preset === preset_id ? request : null;
    const activeModel = profile?.model ?? model;
    const displayName = activeModel === "qwen4-max" ? "Qwen 4 Max Low" : name;
    const settings = structuredClone(parameters);
    if (profile?.image_detail) settings.image_detail = profile.image_detail;
    return { preset_id, name: displayName, model: activeModel, provider, parameters: settings, config_revision: "menu-preset-v1", available, experimental,
      unavailable_reason: available ? null : env.APP_ENV === "prod" ?
        (typeof gate?.unavailable_reason === "string" && gate.unavailable_reason.trim().length > 0 && gate.unavailable_reason.length <= 160 ? gate.unavailable_reason : "当前模型服务尚未配置或不可用") :
        preset_id === "qwen_max_low" ? "高难流式待验" : "当前环境尚未通过实际调用验证" };
  });
  const selected = env.APP_ENV === "prod" ? entries.find(p => p.preset_id === env.MENU_DEFAULT_PRESET && p.available) : null;
  const defaultPreset = env.APP_ENV === "prod" ? selected?.preset_id ?? null : entries.find(p => p.preset_id === "qwen_max_low" && p.available)?.preset_id ?? null;
  return { status: "ok", default_preset_id: defaultPreset, presets: entries };
}

module.exports = { presets, SYSTEM_PROMPT_VERSION, RELEASE_AUTHORIZATION };
