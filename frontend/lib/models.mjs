export const VISION_MODELS = [
  { id: "flash", label: "Qwen Flash", name: "qwen3.8-flash" },
  { id: "max", label: "Qwen Max", name: "qwen4-max" },
  { id: "omni", label: "Qwen Omni", name: "qwen3.8-omni-flash" },
  { id: "sol", label: "GPT-6.2 Sol", name: "gpt-6.2-sol" },
  { id: "luna", label: "GPT-6 Luna", name: "gpt-6-luna" },
];

export const AUDIO_MODELS = [
  { id: "omni", label: "Qwen Omni", name: "qwen3.8-omni-flash" },
  { id: "sol", label: "GPT-6.2 Sol", name: "gpt-6.2-sol" },
  { id: "luna", label: "GPT-6 Luna", name: "gpt-6-luna" },
];

export const TTS_MODEL = "qwen3-tts-flash";

export function modelLabel(name) {
  const found = [...VISION_MODELS, ...AUDIO_MODELS].find((item) => item.name === name || item.id === name);
  if (found) return found.label + " · " + found.name;
  return name || "qwen3.8-flash";
}
