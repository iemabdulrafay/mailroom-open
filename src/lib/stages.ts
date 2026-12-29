/** Deal stages for the Deals board. Shared by server code and pages (no database access here). */
export const STAGES = [
  { id: "contacted", label: "Contacted", hint: "We emailed them" },
  { id: "replied", label: "Replied", hint: "They wrote back" },
  { id: "call", label: "Call booked", hint: "A call or meeting is set" },
  { id: "proposal", label: "Proposal sent", hint: "Waiting on their yes" },
  { id: "won", label: "Won", hint: "Became a client" },
  { id: "lost", label: "Lost", hint: "Not now or not a fit" },
] as const;

export type StageId = (typeof STAGES)[number]["id"];

export const STAGE_IDS = STAGES.map((s) => s.id) as readonly StageId[];

export function stageLabel(id: string): string {
  return STAGES.find((s) => s.id === id)?.label ?? "Not contacted";
}

/** Automatic moves only go forward through these two; anything later is set by hand and never overwritten. */
export const AUTO_ORDER: Record<string, number> = { "": 0, contacted: 1, replied: 2 };
