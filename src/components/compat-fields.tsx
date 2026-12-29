"use client";
import { useState } from "react";
import { COMPAT_PRESETS, isLocalUrl } from "@/lib/ai/presets";
import { Field, inputCls } from "./ui";

/** Settings fields for the free / open-source provider: service preset, address and model. */
export function CompatFields({
  preset: initialPreset,
  baseUrl: initialUrl,
  model: initialModel,
  models,
  modelsFrom,
  keySource,
  prefix = "ai_compat",
  keyName = "COMPAT_API_KEY",
  title = "Free / open-source AI",
  switchProvider = true,
}: {
  preset: string;
  baseUrl: string;
  model: string;
  models: string[];
  modelsFrom: string;
  keySource: "env" | "app" | "";
  /** Field names: ai_compat_* for the main AI, ai_backup_* for the backup. */
  prefix?: string;
  keyName?: string;
  title?: string;
  /** Picking a service also sets the Provider box (main AI only). */
  switchProvider?: boolean;
}) {
  const [preset, setPreset] = useState(initialPreset || "ollama");
  const p = COMPAT_PRESETS.find((x) => x.id === preset) ?? COMPAT_PRESETS[0];
  const [url, setUrl] = useState(initialUrl || p.baseUrl);
  const [model, setModel] = useState(initialModel);
  const listed = modelsFrom === url ? models : [];
  const needsKey = p.needsKey && !isLocalUrl(url);

  return (
    <div className="space-y-3 rounded-lg border border-zinc-200 p-3">
      <p className="text-sm font-medium text-zinc-700">{title}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Service">
          <select
            name={`${prefix}_preset`}
            value={preset}
            onChange={(e) => {
              const next = COMPAT_PRESETS.find((x) => x.id === e.target.value) ?? COMPAT_PRESETS[0];
              setPreset(next.id);
              if (next.baseUrl) setUrl(next.baseUrl);
              setModel(next.exampleModel);
              // Choosing a free service means using it: switch the Provider box too.
              const provider = switchProvider ? e.target.form?.elements.namedItem("ai_provider") : null;
              if (provider instanceof HTMLSelectElement) provider.value = "compat";
            }}
            className={inputCls}
          >
            {COMPAT_PRESETS.map((x) => (
              <option key={x.id} value={x.id}>{x.label}</option>
            ))}
          </select>
        </Field>
        <Field label="Address" hint="Filled in for you. Change only for “Other”.">
          <input name={`${prefix}_base_url`} value={url} onChange={(e) => setUrl(e.target.value)} className={inputCls} placeholder="https://…/v1" />
        </Field>
      </div>
      <Field
        label="Model"
        hint={
          listed.length
            ? `${listed.length} models found on this service. Start typing to pick one.`
            : "Save once with the service chosen, and Mailroom will list the models it finds there."
        }
      >
        <input name={`${prefix}_model`} value={model} onChange={(e) => setModel(e.target.value)} list={`${prefix}-models`} className={inputCls} placeholder={p.exampleModel || "model name"} />
        <datalist id={`${prefix}-models`}>
          {listed.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </Field>
      <p className="text-xs text-zinc-600">{p.help}</p>
      {(needsKey || keySource) && (
        <Field
          label="API key for this service"
          hint={
            keySource === "env"
              ? "Set in .env.local (that one is used)."
              : keySource === "app"
                ? "A key is saved (encrypted on this computer). Paste a new one to replace it."
                : "Paste your key. It is saved encrypted on this computer and never shown again."
          }
        >
          <input name={`key_${keyName}`} type="password" autoComplete="off" className={inputCls} placeholder={keySource ? "•••••••• (saved)" : "Paste key here"} />
        </Field>
      )}
      <p className="text-xs text-zinc-500">
        Tips: bigger models write better emails and run agents more reliably. Small local models are fine for reading replies and quick rewrites.
        Agents need a model that supports tools (for Ollama: qwen2.5, qwen3 or llama3.1).
      </p>
    </div>
  );
}
