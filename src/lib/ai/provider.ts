import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { getSetting } from "../db";
import { apiKey, isDesktop } from "../runtime";
import { compatAgent, compatJson, compatKey, compatText } from "./compat";
import { COMPAT_PRESETS, isLocalUrl } from "./presets";

/**
 * One small interface over two providers, chosen in Settings:
 *  - text():  free-form writing
 *  - json():  structured answers checked against a JSON schema
 *  - agent(): a tool-calling loop for the agents
 * Claude runs through the Anthropic SDK, OpenAI through the OpenAI SDK (Responses API).
 */

export type Provider = "claude" | "openai" | "compat";
export type Effort = "low" | "medium" | "high";

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
export const DEFAULT_OPENAI_MODEL = "gpt-5.1";

export class AiNotConfigured extends Error {}

export function aiConfig() {
  const provider = (getSetting("ai_provider", "claude") as Provider) || "claude";
  return {
    provider,
    claudeModel: getSetting("ai_claude_model") || DEFAULT_CLAUDE_MODEL,
    openaiModel: getSetting("ai_openai_model") || DEFAULT_OPENAI_MODEL,
    enabled: getSetting("ai_enabled", "1") === "1",
    compatPreset: getSetting("ai_compat_preset", "ollama"),
    compatBaseUrl: getSetting("ai_compat_base_url"),
    compatModel: getSetting("ai_compat_model"),
  };
}

/** True when the chosen provider has a key (Claude may also use an `ant auth login` profile). */
export function aiReady(): { ok: boolean; reason?: string } {
  const c = aiConfig();
  if (!c.enabled) return { ok: false, reason: "AI is switched off in Settings." };
  if (c.provider === "compat") {
    if (!c.compatBaseUrl) return { ok: false, reason: "Choose a free / open-source service in Settings → AI." };
    if (!c.compatModel) return { ok: false, reason: "Choose a model for the free / open-source service in Settings → AI." };
    const preset = COMPAT_PRESETS.find((p) => p.id === c.compatPreset);
    if (preset?.needsKey && !isLocalUrl(c.compatBaseUrl) && !compatKey())
      return { ok: false, reason: `Paste your ${preset.label.split(":")[0]} key in Settings → AI.` };
    return { ok: true };
  }
  if (c.provider === "openai" && !apiKey("OPENAI_API_KEY"))
    return { ok: false, reason: "Paste your OpenAI key in Settings → AI." };
  if (c.provider === "claude" && !apiKey("ANTHROPIC_API_KEY") && !process.env.ANTHROPIC_AUTH_TOKEN && !process.env.ANTHROPIC_PROFILE && (isDesktop() || getSetting("ai_claude_profile") !== "1"))
    return { ok: false, reason: "Paste your Claude (Anthropic) key in Settings → AI." };
  return { ok: true };
}

function compatCfg(c: ReturnType<typeof aiConfig>) {
  return { baseUrl: c.compatBaseUrl, model: c.compatModel };
}

/**
 * Backup AI: a second free / open-source service (e.g. Groq when Gemini's free quota is used up). Mailroom switches
 * to it by itself when the main AI says its limit is reached, and goes back to the main one later.
 */
export function backupConfig(): { baseUrl: string; model: string; key: string; preset: string } | null {
  if (getSetting("ai_backup_enabled", "1") !== "1") return null;
  const baseUrl = getSetting("ai_backup_base_url");
  const model = getSetting("ai_backup_model");
  if (!baseUrl || !model) return null;
  const preset = getSetting("ai_backup_preset", "custom");
  const key = apiKey("BACKUP_API_KEY");
  const p = COMPAT_PRESETS.find((x) => x.id === preset);
  if (p?.needsKey && !isLocalUrl(baseUrl) && !key) return null;
  return { baseUrl, model, key, preset };
}

export function backupName(): string {
  const b = backupConfig();
  const p = b && COMPAT_PRESETS.find((x) => x.id === b.preset);
  return p && p.id !== "custom" ? p.label.split(":")[0] : "the backup AI";
}

/** After the main AI reports a limit, Mailroom goes straight to the backup for this long. */
const MAIN_REST_MS = 30 * 60_000;
const rest = globalThis as unknown as { __mrMainLimitedAt?: number };
export function backupInUse(): boolean {
  return !!backupConfig() && Date.now() - (rest.__mrMainLimitedAt ?? 0) < MAIN_REST_MS;
}

/** Runs a request on the main AI, and on the backup when the main one is over its limit. */
async function withBackup<T>(main: () => Promise<T>, backup: (b: NonNullable<ReturnType<typeof backupConfig>>) => Promise<T>): Promise<T> {
  const b = backupConfig();
  if (b && backupInUse()) return backup(b);
  try {
    return await main();
  } catch (e) {
    if (!b || !isAiLimit(e)) throw e;
    rest.__mrMainLimitedAt = Date.now();
    console.warn(`[mailroom] main AI over its limit, using the backup AI (${b.model}) for the next 30 minutes`);
    return backup(b);
  }
}

/** Display name of the chosen provider, for messages. */
export function providerName(): string {
  const c = aiConfig();
  if (c.provider === "claude") return "Claude";
  if (c.provider === "openai") return "OpenAI";
  const p = COMPAT_PRESETS.find((x) => x.id === c.compatPreset);
  return p && p.id !== "custom" ? p.label.split(":")[0] : "The AI service";
}

function ensureReady() {
  const r = aiReady();
  if (!r.ok) throw new AiNotConfigured(r.reason);
}

const g = globalThis as unknown as { __mrAnthropic?: { k: string; c: Anthropic }; __mrOpenAI?: { k: string; c: OpenAI } };
/** Clients are rebuilt when the key changes in Settings, so no restart is needed. */
const anthropic = () => {
  const k = apiKey("ANTHROPIC_API_KEY");
  if (!g.__mrAnthropic || g.__mrAnthropic.k !== k) g.__mrAnthropic = { k, c: new Anthropic(k ? { apiKey: k } : undefined) };
  return g.__mrAnthropic.c;
};
const openai = () => {
  const k = apiKey("OPENAI_API_KEY");
  if (!g.__mrOpenAI || g.__mrOpenAI.k !== k) g.__mrOpenAI = { k, c: new OpenAI({ apiKey: k }) };
  return g.__mrOpenAI.c;
};

function claudeText(content: Anthropic.Beta.BetaContentBlock[]): string {
  return content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
}

function refusalMessage(r: Anthropic.Beta.BetaMessage): string {
  return `The AI declined this request${r.stop_details?.explanation ? `: ${r.stop_details.explanation}` : "."}`;
}

/** Claude request with server-side refusal fallback turned on. */
async function claudeCreate(params: Omit<Anthropic.Beta.MessageCreateParamsNonStreaming, "model">) {
  const { claudeModel } = aiConfig();
  return anthropic().beta.messages.create({
    model: claudeModel,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    ...params,
  });
}

export async function text(opts: { system: string; prompt: string; maxTokens?: number; effort?: Effort }): Promise<string> {
  ensureReady();
  return withBackup(() => mainText(opts), (b) => compatText(b, opts));
}

async function mainText(opts: { system: string; prompt: string; maxTokens?: number; effort?: Effort }): Promise<string> {
  const c = aiConfig();
  if (c.provider === "compat") return compatText(compatCfg(c), opts);
  if (c.provider === "openai") {
    const r = await openai().responses.create({
      model: c.openaiModel,
      instructions: opts.system,
      input: opts.prompt,
      max_output_tokens: opts.maxTokens ?? 8000,
    });
    return r.output_text.trim();
  }
  const r = await claudeCreate({
    max_tokens: opts.maxTokens ?? 8000,
    output_config: { effort: opts.effort ?? "medium" },
    system: opts.system,
    messages: [{ role: "user", content: opts.prompt }],
  });
  if (r.stop_reason === "refusal") throw new Error(refusalMessage(r));
  return claudeText(r.content);
}

export type JsonSchema = Record<string, unknown>;

/** Structured output. Schemas must list every property in `required` and set additionalProperties: false. */
export async function json<T>(opts: { system: string; prompt: string; name: string; schema: JsonSchema; maxTokens?: number; effort?: Effort }): Promise<T> {
  ensureReady();
  return withBackup(() => mainJson<T>(opts), (b) => compatJson<T>(b, opts));
}

async function mainJson<T>(opts: { system: string; prompt: string; name: string; schema: JsonSchema; maxTokens?: number; effort?: Effort }): Promise<T> {
  const c = aiConfig();
  if (c.provider === "compat") return compatJson<T>(compatCfg(c), opts);
  let raw: string;
  if (c.provider === "openai") {
    const r = await openai().responses.create({
      model: c.openaiModel,
      instructions: opts.system,
      input: opts.prompt,
      max_output_tokens: opts.maxTokens ?? 8000,
      text: { format: { type: "json_schema", name: opts.name, schema: opts.schema, strict: true } },
    });
    raw = r.output_text;
  } else {
    const r = await claudeCreate({
      max_tokens: opts.maxTokens ?? 8000,
      output_config: { effort: opts.effort ?? "medium", format: { type: "json_schema", schema: opts.schema } },
      system: opts.system,
      messages: [{ role: "user", content: opts.prompt }],
    });
    if (r.stop_reason === "refusal") throw new Error(refusalMessage(r));
    if (r.stop_reason === "max_tokens") throw new Error("The AI answer was cut off. Try a shorter request.");
    raw = claudeText(r.content);
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error("The AI returned an answer Mailroom couldn't read. Try again.");
  }
}

export type AgentTool = {
  name: string;
  description: string;
  parameters: JsonSchema;
  run: (input: Record<string, unknown>) => Promise<unknown> | unknown;
};

export type AgentStep = { type: "thought" | "tool" | "result" | "final" | "error"; text: string };

/**
 * Tool-calling loop. Runs until the model stops calling tools, a tool asks to stop, or maxSteps is reached.
 * Every step is reported through onStep so the run can be logged for the user.
 */
export async function agent(opts: {
  system: string;
  prompt: string;
  tools: AgentTool[];
  maxSteps?: number;
  onStep: (s: AgentStep) => void;
  shouldStop?: () => boolean;
}): Promise<string> {
  ensureReady();
  const c = aiConfig();
  const maxSteps = opts.maxSteps ?? 20;
  const byName = new Map(opts.tools.map((t) => [t.name, t]));

  async function exec(name: string, input: Record<string, unknown>): Promise<{ content: string; isError: boolean }> {
    const tool = byName.get(name);
    if (!tool) return { content: `Unknown tool ${name}`, isError: true };
    try {
      const out = await tool.run(input ?? {});
      const s = typeof out === "string" ? out : JSON.stringify(out);
      opts.onStep({ type: "result", text: `${name} → ${s.slice(0, 600)}` });
      return { content: s.slice(0, 20000), isError: false };
    } catch (e) {
      const msg = (e as Error).message;
      opts.onStep({ type: "error", text: `${name} failed: ${msg}` });
      return { content: `Error: ${msg}`, isError: true };
    }
  }

  if (c.provider === "compat") return compatAgent(compatCfg(c), { ...opts, maxSteps }, exec);

  if (c.provider === "openai") {
    const client = openai();
    const input: OpenAI.Responses.ResponseInput = [{ role: "user", content: opts.prompt }];
    const tools: OpenAI.Responses.Tool[] = opts.tools.map((t) => ({
      type: "function",
      name: t.name,
      description: t.description,
      parameters: t.parameters,
      strict: false,
    }));
    for (let step = 0; step < maxSteps; step++) {
      const r = await client.responses.create({ model: c.openaiModel, instructions: opts.system, input, tools });
      input.push(...(r.output as OpenAI.Responses.ResponseInputItem[]));
      const calls = r.output.filter((o): o is OpenAI.Responses.ResponseFunctionToolCall => o.type === "function_call");
      if (r.output_text?.trim()) opts.onStep({ type: calls.length ? "thought" : "final", text: r.output_text.trim() });
      if (!calls.length) return r.output_text.trim();
      for (const call of calls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.arguments || "{}");
        } catch {
          input.push({ type: "function_call_output", call_id: call.call_id, output: "Error: arguments were not valid JSON" });
          continue;
        }
        opts.onStep({ type: "tool", text: `${call.name}(${JSON.stringify(args).slice(0, 400)})` });
        const res = await exec(call.name, args);
        input.push({ type: "function_call_output", call_id: call.call_id, output: res.content });
      }
      if (opts.shouldStop?.()) return "Stopped.";
    }
    return "Reached the step limit for this run.";
  }

  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: opts.prompt }];
  const tools: Anthropic.Beta.BetaTool[] = opts.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters as Anthropic.Beta.BetaTool.InputSchema,
  }));
  for (let step = 0; step < maxSteps; step++) {
    const r = await claudeCreate({
      max_tokens: 16000,
      output_config: { effort: "high" },
      system: opts.system,
      tools,
      messages,
    });
    if (r.stop_reason === "refusal") {
      opts.onStep({ type: "error", text: refusalMessage(r) });
      return refusalMessage(r);
    }
    // Pass the whole content back unchanged (thinking blocks included).
    messages.push({ role: "assistant", content: r.content });
    const said = claudeText(r.content);
    const calls = r.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (said) opts.onStep({ type: calls.length ? "thought" : "final", text: said });
    if (r.stop_reason === "pause_turn") continue;
    if (!calls.length) return said;
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const call of calls) {
      const input = (call.input ?? {}) as Record<string, unknown>;
      opts.onStep({ type: "tool", text: `${call.name}(${JSON.stringify(input).slice(0, 400)})` });
      const res = await exec(call.name, input);
      results.push({ type: "tool_result", tool_use_id: call.id, content: res.content, is_error: res.isError });
    }
    messages.push({ role: "user", content: results });
    if (opts.shouldStop?.()) return "Stopped.";
  }
  return "Reached the step limit for this run.";
}

/**
 * The AI service refused because of a rate limit or a used-up (free-tier) quota. Waiting fixes this, unlike a wrong
 * key or model, so work that hits it is kept and tried again later instead of given up.
 */
export function isAiLimit(e: unknown): boolean {
  if (e instanceof Anthropic.RateLimitError || e instanceof OpenAI.RateLimitError) return true;
  const x = e as { status?: number; message?: string } | null;
  return x?.status === 429 || /\b429\b|rate.?limit|quota|RESOURCE_EXHAUSTED|too many requests/i.test(x?.message ?? "");
}

/** Short, human error text for the UI. */
export function aiErrorText(e: unknown): string {
  if (e instanceof AiNotConfigured) return e.message;
  if (e instanceof Anthropic.AuthenticationError) return "Claude rejected the API key. Check the key in Settings → AI.";
  if (e instanceof Anthropic.RateLimitError) return "Claude rate limit reached. Try again in a minute.";
  if (e instanceof Anthropic.APIError) return `Claude error ${e.status ?? ""}: ${e.message}`;
  if (aiConfig().provider === "compat") {
    const name = providerName();
    const url = aiConfig().compatBaseUrl;
    if (e instanceof OpenAI.APIConnectionTimeoutError) return `${name} took too long to answer. Local models can be slow: try a smaller model, or close other programs.`;
    if (e instanceof OpenAI.APIConnectionError)
      return isLocalUrl(url) ? `Can't reach ${name} at ${url}. Is it running? (Ollama: start the Ollama app. LM Studio: start its local server.)` : `Can't reach ${url}. Check the address and your internet.`;
    if (e instanceof OpenAI.AuthenticationError) return `${name} rejected the key. Check the key in Settings → AI.`;
    if (e instanceof OpenAI.RateLimitError) return `${name} free-tier limit reached. Wait a while or use a different model.`;
    if (e instanceof OpenAI.NotFoundError)
      return `${name} can't use the model “${aiConfig().compatModel}”. Pick another from the list in Settings → AI${isLocalUrl(url) ? " (for Ollama, download it first: ollama pull <model>)" : ""}. ${name} said: ${e.message.slice(0, 250)}`;
    if (e instanceof OpenAI.APIError) return `${name} error ${e.status ?? ""}: ${e.message}`;
    return (e as Error)?.message ?? String(e);
  }
  if (e instanceof OpenAI.AuthenticationError) return "OpenAI rejected the API key. Check the key in Settings → AI.";
  if (e instanceof OpenAI.RateLimitError) return "OpenAI rate limit or quota reached.";
  if (e instanceof OpenAI.APIError) return `OpenAI error ${e.status ?? ""}: ${e.message}`;
  return (e as Error)?.message ?? String(e);
}
