import { commandData } from "@/lib/command";
import { Flash } from "@/components/flash";
import { AutoRefresh } from "@/components/auto-refresh";
import { CommandCenter } from "./command-center";

export const metadata = { title: "Agents" };

export default async function AgentsPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const d = commandData();
  const busy = d.agents.some((a) => a.running) || d.pipeline.writing > 0;
  return (
    <>
      <AutoRefresh every={busy ? 5000 : 30000} />
      <CommandCenter d={d} flash={sp.ok || sp.err ? <Flash ok={sp.ok} err={sp.err} /> : null} />
    </>
  );
}
