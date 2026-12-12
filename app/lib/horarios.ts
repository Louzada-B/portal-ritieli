import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// Horários fixos semanais de um paciente (até 5), cada um com vigência própria:
// vale de `desde` até `ate` (inclusive; vazio = sem fim), sempre dentro do período do acompanhamento.
export type Horario = { id: string; paciente_id: string; dia: number; hora: string; desde: string; ate: string | null; google_evento_id: string | null };

export const MAX_HORARIOS = 5;
const COLS = "id, paciente_id, dia, hora, desde, ate, google_evento_id";

const normal = (h: Record<string, unknown>): Horario => ({
  id: h.id as string,
  paciente_id: h.paciente_id as string,
  dia: Number(h.dia),
  hora: String(h.hora).slice(0, 5),
  desde: h.desde as string,
  ate: (h.ate as string | null) ?? null,
  google_evento_id: (h.google_evento_id as string | null) ?? null,
});

export async function horariosDe(sb: SupabaseClient, pacienteId: string): Promise<Horario[]> {
  const { data } = await sb.from("horarios_fixos").select(COLS).eq("paciente_id", pacienteId).order("desde").order("dia").order("hora");
  return (data ?? []).map(normal);
}

// Com `estrito`, um erro do banco interrompe (quem apaga sessões a partir disso não pode confundir erro com "sem horários").
export async function horariosDeVarios(sb: SupabaseClient, ids?: string[], estrito = false): Promise<Map<string, Horario[]>> {
  let q = sb.from("horarios_fixos").select(COLS).order("desde").order("dia").order("hora");
  if (ids) q = q.in("paciente_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
  const { data, error } = await q;
  if (error && estrito) throw new Error("horarios_indisponiveis");
  const m = new Map<string, Horario[]>();
  for (const h of (data ?? []).map(normal)) m.set(h.paciente_id, [...(m.get(h.paciente_id) ?? []), h]);
  return m;
}

// Vale no dia (aaaa-mm-dd)?
export const valeEm = (h: Pick<Horario, "desde" | "ate">, dia: string) => h.desde <= dia && (!h.ate || dia <= h.ate);
// Ainda vale hoje ou vai valer (os que já terminaram ficam só como histórico).
export const atuais = <T extends Pick<Horario, "ate">>(hs: T[], hoje: string) => hs.filter((h) => !h.ate || h.ate >= hoje);

// Todas as séries do Google do paciente (horários atuais e antigos), para reconhecer os eventos dele.
export async function seriesDoPaciente(sb: SupabaseClient, pacienteId: string): Promise<string[]> {
  const { data } = await sb.from("horarios_fixos").select("google_evento_id").eq("paciente_id", pacienteId).not("google_evento_id", "is", null);
  return (data ?? []).map((x) => x.google_evento_id as string);
}
