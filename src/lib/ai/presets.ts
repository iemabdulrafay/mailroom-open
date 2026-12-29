/** Free / open-source AI services that speak the OpenAI "chat completions" API. Shared by the server and the Settings page. */

export type CompatPreset = {
  id: string;
  label: string;
  baseUrl: string;
  needsKey: boolean;
  exampleModel: string;
  help: string;
};

export const COMPAT_PRESETS: CompatPreset[] = [
  {
    id: "ollama",
    label: "Ollama: free, runs on this computer",
    baseUrl: "http://localhost:11434/v1",
    needsKey: false,
    exampleModel: "qwen2.5:7b",
    help: "Install Ollama from ollama.com, then download a model in a terminal, e.g. `ollama pull qwen2.5:7b` (or qwen2.5:3b on a slower PC). Nothing leaves your computer.",
  },
  {
    id: "lmstudio",
    label: "LM Studio: free, runs on this computer",
    baseUrl: "http://localhost:1234/v1",
    needsKey: false,
    exampleModel: "",
    help: "Install LM Studio from lmstudio.ai, download a model inside the app, then start its local server (Developer tab). Nothing leaves your computer.",
  },
  {
    id: "groq",
    label: "Groq: free tier, online",
    baseUrl: "https://api.groq.com/openai/v1",
    needsKey: true,
    exampleModel: "llama-3.3-70b-versatile",
    help: "Create a free key at console.groq.com and paste it in the key box below. Free tier has per-minute and daily limits.",
  },
  {
    id: "openrouter",
    label: "OpenRouter: free models, online",
    baseUrl: "https://openrouter.ai/api/v1",
    needsKey: true,
    exampleModel: "",
    help: "Create a key at openrouter.ai and paste it in the key box below. Models whose name ends in “:free” cost nothing but have tight limits.",
  },
  {
    id: "gemini",
    label: "Google Gemini: free tier, online",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    needsKey: true,
    exampleModel: "gemini-3.5-flash",
    help: "Create a key in Google AI Studio and paste it in the key box below. Check Google's terms: free-tier data may be used to improve their products.",
  },
  {
    id: "custom",
    label: "Other OpenAI-compatible service",
    baseUrl: "",
    needsKey: false,
    exampleModel: "",
    help: "Any server with an OpenAI-style /v1/chat/completions endpoint (vLLM, LocalAI, Together, Mistral…). Paste a key below if it needs one.",
  },
];

export function isLocalUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".local") || /^(10|192\.168)\./.test(h);
  } catch {
    return false;
  }
}
