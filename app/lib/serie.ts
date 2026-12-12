import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Paciente } from "./pacientes";
import { instanciaDaSerie, procurarSerie } from "./google";
import { seriesDoPaciente } from "./horarios";

// Em qual série semanal do Google está a sessão do horário fixo que começava em "original".
// Confere as séries dos horários do paciente, depois as antigas (de antes de mudar o horário ou de
// retomar o acompanhamento) e, por fim, procura na agenda pelo título. Sem achar, dá erro.
export async function serieDaSessao(sb: SupabaseClient, p: Paciente, original: Date): Promise<string> {
  const candidatas = [...new Set([...(await seriesDoPaciente(sb, p.id)), ...(p.series_antigas ?? [])])];
  for (const id of candidatas) {
    try {
      await instanciaDaSerie(id, original);
      return id;
    } catch (e) {
      if (e instanceof Error && e.message === "sem_google") throw e;
    }
  }
  const achada = await procurarSerie(`Sessão · ${p.nome}`, original);
  if (!achada) throw new Error("sem_ocorrencia");
  if (!candidatas.includes(achada)) {
    const lista = [...(p.series_antigas ?? []), achada];
    await sb.from("pacientes").update({ series_antigas: lista }).eq("id", p.id);
    p.series_antigas = lista;
  }
  return achada;
}

// Guarda a série que deixou de ser a atual (ela ainda tem sessões do período antigo).
export async function guardarSerieAntiga(sb: SupabaseClient, p: Paciente, id: string) {
  const lista = [...new Set([...(p.series_antigas ?? []), id])];
  await sb.from("pacientes").update({ series_antigas: lista }).eq("id", p.id);
  p.series_antigas = lista;
}

// O paciente tem alguma série semanal no Google (atual ou antiga)?
export async function temSerie(sb: SupabaseClient, p: Paciente): Promise<boolean> {
  return !!(p.series_antigas?.length || (await seriesDoPaciente(sb, p.id)).length);
}
