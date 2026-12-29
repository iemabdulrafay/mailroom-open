import "server-only";
import OpenAI from "openai";
import { apiKey } from "../runtime";
import type { AgentStep, AgentTool, JsonSchema } from "./provider";
import { isLocalUrl } from "./presets";

/**
 * "Open source / OpenAI-compatible" provider: Ollama, LM Studio, Groq, OpenRouter, Gemini and similar.
 * Uses the plain chat-completions API because every such service supports it.
 * Free and small models are less reliable, so this file adds a safety net:
 * it strips <think> blocks, digs JSON out of chatty answers, checks it against the schema,
 * asks again when it is wrong, and falls back to simpler JSON modes the service doesn't support.
 */

export type CompatConfig = { baseUrl: string; model: string; /** Key for this service; empty = the main "free AI" key. */ key?: string };

type Msg = OpenAI.Chat.Completions.ChatCompletionMessageParam;

const g = globalThis as unknown as { __mrCompat?: Map<string, OpenAI>; __mrCompatJsonMode?: Map<string, JsonMode> };
const clients = (g.__mrCompat ??= new Map());
type JsonMode = "json_schema" | "json_object" | "none";
const jsonModes = (g.__mrCompatJsonMode ??= new Map());

export function compatKey(): string {
  return apiKey("COMPAT_API_KEY");
}

function client(c: CompatConfig): OpenAI {
  const key = c.key || compatKey() || "not-needed";
  const id = `${c.baseUrl}|${key.slice(-6)}`;
  let cl = clients.get(id);
  if (!cl) {
    cl = new OpenAI({
      baseURL: c.baseUrl.replace(/\/+$/, ""),
      apiKey: key,
      // Local models can be slow on a laptop; online free tiers can be busy.
      timeout: 5 * 60_000,
      maxRetries: isLocalUrl(c.baseUrl) ? 0 : 2,
    });
    clients.set(id, cl);
  }
  return cl;
}

/** Removes reasoning blocks some open models (Qwen3, DeepSeek-R1) put in their answer. */
export function cleanText(s: string | null | undefined): string {
  return (s ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*?<\/think>/i, "").trim();
}

/** Finds the JSON object in an answer that may have code fences or extra words around it. */
export function extractJson(s: string): unknown {
  const t = cleanText(s).replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new Error("no JSON object found");
  }
}

/** Small schema check for the shapes Mailroom uses. Returns a problem description, or null when it fits. */
export function schemaProblem(value: unknown, schema: JsonSchema, path = "answer"): string | null {
  const type = schema.type as string | undefined;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return `${path} must be one of ${JSON.stringify(schema.enum)}`;
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return `${path} must be a JSON object`;
    const v = value as Record<string, unknown>;
    for (const k of (schema.required as string[]) ?? []) if (!(k in v)) return `${path} is missing "${k}"`;
    const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
    for (const [k, sub] of Object.entries(props)) if (k in v) { const p = schemaProblem(v[k], sub, `${path}.${k}`); if (p) return p; }
    return null;
  }
  if (type === "array") {
    if (!Array.isArray(value)) return `${path} must be an array`;
    const items = schema.items as JsonSchema | undefined;
    if (items) for (let i = 0; i < value.length; i++) { const p = schemaProblem(value[i], items, `${path}[${i}]`); if (p) return p; }
    return null;
  }
  if (type === "string" && typeof value !== "string") return `${path} must be a string`;
  if ((type === "integer" || type === "number") && typeof value !== "number") return `${path} must be a number`;
  if (type === "boolean" && typeof value !== "boolean") return `${path} must be true or false`;
  return null;
}

/** Fills in small, safe defaults a weak model tends to leave out (empty strings for missing optional-looking text). */
function softFix(value: unknown, schema: JsonSchema): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value) || schema.type !== "object") return value;
  const v = { ...(value as Record<string, unknown>) };
  const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
  for (const [k, sub] of Object.entries(props)) {
    if (v[k] === null && sub.type === "string") v[k] = "";
    if (typeof v[k] === "string" && Array.isArray(sub.enum)) {
      const hit = (sub.enum as string[]).find((e) => e.toLowerCase() === String(v[k]).trim().toLowerCase().replace(/[\s-]+/g, "_"));
      if (hit) v[k] = hit;
    }
  }
  return v;
}

function isUnsupported(e: unknown): boolean {
  if (!(e instanceof OpenAI.APIError)) return false;
  return (e.status === 400 || e.status === 422 || e.status === 404 || e.status === 501) && /response_format|json|schema|not supported|unsupported|invalid/i.test(e.message);
}

export async function compatText(c: CompatConfig, o: { system: string; prompt: string; maxTokens?: number }): Promise<string> {
  const r = await client(c).chat.completions.create({
    model: c.model,
    messages: [
      { role: "system", content: o.system },
      { role: "user", content: o.prompt },
    ],
    max_tokens: o.maxTokens ?? 4000,
  });
  const out = cleanText(r.choices[0]?.message?.content);
  if (!out) throw new Error("The model returned an empty answer.");
  return out;
}

export async function compatJson<T>(c: CompatConfig, o: { system: string; prompt: string; name: string; schema: JsonSchema; maxTokens?: number }): Promise<T> {
  const cl = client(c);
  const system = `${o.system}\n\nAnswer with ONE JSON object only (no explanations, no code fences) that matches this JSON schema:\n${JSON.stringify(o.schema)}`;
  const messages: Msg[] = [
    { role: "system", content: system },
    { role: "user", content: o.prompt },
  ];
  let mode: JsonMode = jsonModes.get(c.baseUrl + c.model) ?? "json_schema";
  let lastProblem = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    let content = "";
    try {
      const r = await cl.chat.completions.create({
        model: c.model,
        messages,
        max_tokens: o.maxTokens ?? 4000,
        ...(mode === "json_schema"
          ? { response_format: { type: "json_schema" as const, json_schema: { name: o.name, schema: o.schema, strict: false } } }
          : mode === "json_object"
            ? { response_format: { type: "json_object" as const } }
            : {}),
      });
      content = r.choices[0]?.message?.content ?? "";
      if (r.choices[0]?.finish_reason === "length") lastProblem = "the answer was cut off";
    } catch (e) {
      if (isUnsupported(e) && mode !== "none") {
        // This service doesn't take that JSON mode: try a simpler one and remember it.
        mode = mode === "json_schema" ? "json_object" : "none";
        jsonModes.set(c.baseUrl + c.model, mode);
        attempt--;
        continue;
      }
      throw e;
    }
    try {
      const value = softFix(extractJson(content), o.schema);
      const problem = schemaProblem(value, o.schema);
      if (!problem) return value as T;
      lastProblem = problem;
    } catch (e) {
      lastProblem = lastProblem || (e as Error).message;
    }
    messages.push({ role: "assistant", content: content.slice(0, 4000) || "(empty)" });
    messages.push({ role: "user", content: `That answer can't be used: ${lastProblem}. Reply again with only the corrected JSON object.` });
  }
  throw new Error(`The model didn't return usable output after 3 tries (${lastProblem}). A larger model usually fixes this.`);
}

/** Tool-calling loop over chat completions. */
export async function compatAgent(
  c: CompatConfig,
  opts: { system: string; prompt: string; tools: AgentTool[]; maxSteps: number; onStep: (s: AgentStep) => void; shouldStop?: () => boolean },
  exec: (name: string, input: Record<string, unknown>) => Promise<{ content: string; isError: boolean }>,
): Promise<string> {
  const cl = client(c);
  const names = new Set(opts.tools.map((t) => t.name));
  const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = opts.tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
  const messages: Msg[] = [
    { role: "system", content: opts.system },
    { role: "user", content: opts.prompt },
  ];
  let nudged = false;
  for (let step = 0; step < opts.maxSteps; step++) {
    let r: OpenAI.Chat.Completions.ChatCompletion;
    try {
      r = await cl.chat.completions.create({ model: c.model, messages, tools, max_tokens: 4000 });
    } catch (e) {
      if (e instanceof OpenAI.APIError && /tool|function/i.test(e.message) && (e.status === 400 || e.status === 422))
        throw new Error(`This model can't use tools, so it can't run agents. Pick a model with tool support (for Ollama, e.g. qwen2.5 or llama3.1). (${e.message})`);
      throw e;
    }
    const msg = r.choices[0]?.message;
    if (!msg) throw new Error("The model returned no answer.");
    const said = cleanText(msg.content);
    let calls = (msg.tool_calls ?? [])
      .filter((t): t is OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall => t.type === "function")
      .map((t) => ({ id: t.id, name: t.function.name, args: t.function.arguments }));

    // Safety net: some small models write the tool call as JSON text instead of a real call.
    if (!calls.length && said) {
      try {
        const j = extractJson(said) as { name?: string; tool?: string; arguments?: unknown; parameters?: unknown };
        const name = j.name ?? j.tool;
        if (name && names.has(name)) {
          const args = j.arguments ?? j.parameters ?? {};
          calls = [{ id: `text_${step}`, name, args: typeof args === "string" ? args : JSON.stringify(args) }];
        }
      } catch {}
    }

    if (calls.length && !msg.tool_calls?.length) {
      // Text-only tool call: keep the conversation valid for the next turn.
      messages.push({ role: "assistant", content: said });
    } else {
      messages.push({ role: "assistant", content: msg.content ?? "", ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) });
    }
    if (said && !calls.some((x) => x.id.startsWith("text_"))) opts.onStep({ type: calls.length ? "thought" : "final", text: said });

    if (!calls.length) {
      // Small models often stop after one sentence. Remind once that tools do the work and finish ends the run.
      if (!nudged && step < 2) {
        nudged = true;
        messages.push({ role: "user", content: "Use the tools to do the work (start with get_overview), and call finish when you are done." });
        continue;
      }
      return said;
    }

    for (const call of calls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.args || "{}");
      } catch {
        const bad = { content: "Error: arguments were not valid JSON", isError: true };
        if (call.id.startsWith("text_")) messages.push({ role: "user", content: `Tool ${call.name}: ${bad.content}` });
        else messages.push({ role: "tool", tool_call_id: call.id, content: bad.content });
        continue;
      }
      opts.onStep({ type: "tool", text: `${call.name}(${JSON.stringify(args).slice(0, 400)})` });
      const res = await exec(call.name, args);
      if (call.id.startsWith("text_")) messages.push({ role: "user", content: `Result of ${call.name}: ${res.content}` });
      else messages.push({ role: "tool", tool_call_id: call.id, content: res.content });
    }
    if (opts.shouldStop?.()) return "Stopped.";
  }
  return "Reached the step limit for this run.";
}

/** Model names the service offers (Ollama, LM Studio, Groq, OpenRouter, Gemini all list them). */
export async function compatModels(baseUrl: string, key = compatKey()): Promise<string[]> {
  if (!baseUrl) return [];
  try {
    const cl = new OpenAI({ baseURL: baseUrl.replace(/\/+$/, ""), apiKey: key || "not-needed", timeout: 3000, maxRetries: 0 });
    const ids: string[] = [];
    for await (const m of cl.models.list()) {
      ids.push(m.id.replace(/^models\//, ""));
      if (ids.length >= 400) break;
    }
    return ids.sort();
  } catch {
    return [];
  }
}
