import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export type Paciente = {
  id: string;
  tipo: "adulta" | "crianca";
  nome: string;
  idade: number | null;
  whatsapp: string | null;
  email: string | null;
  cidade: string | null;
  escola: string | null;
  cpf_cripto: string | null;
  cpf_final: string | null;
  nascimento_cripto: string | null;
  emergencia_cripto: string | null;
  valor_centavos: number | null;
  tipo_valor: "normal" | "social";
  fixo_dia?: number | null; // obsoleto (027): horários em horarios_fixos
  fixo_hora?: string | null; // obsoleto (027)
  meet_link: string | null;
  google_evento_id?: string | null; // obsoleto (027): séries em horarios_fixos
  series_antigas?: string[] | null; // séries semanais anteriores no Google
  status: "ativo" | "encerrado";
  desde: string;
  fim: string | null;
  lembretes_email?: boolean; // recebe lembretes automáticos por e-mail
  retomado_em: string | null;
  pedido_id: string | null;
  ficha_em: string | null;
  criado_em: string;
  origem?: "particular" | "clinica"; // clínica parceira: a clínica cuida de cadastro, agenda e pagamento
  clinica?: string | null;
  observacao?: string | null;
};

export const ehClinica = (p: { origem?: string | null } | null | undefined) => p?.origem === "clinica";

export type Responsavel = {
  id: string;
  nome: string;
  whatsapp: string | null;
  email: string | null;
  cpf_cripto: string | null;
  cpf_final: string | null;
  nascimento_cripto: string | null;
  parentesco: string | null;
  financeiro: boolean;
  legal: boolean;
  ordem: number;
};

export type Termo = {
  id: string;
  paciente_id: string;
  resumo: string;
  status: "enviado" | "aceito" | "cancelado";
  enviado_em: string;
  aceito_em: string | null;
  aceite_nome: string | null;
};

export async function responsaveisDe(sb: SupabaseClient, pacienteId: string): Promise<Responsavel[]> {
  const { data } = await sb
    .from("paciente_responsaveis")
    .select("parentesco, financeiro, legal, ordem, responsaveis(id, nome, whatsapp, email, cpf_cripto, cpf_final, nascimento_cripto)")
    .eq("paciente_id", pacienteId)
    .order("ordem");
  return (data ?? []).map((l) => {
    const r = l.responsaveis as unknown as Omit<Responsavel, "parentesco" | "financeiro" | "legal" | "ordem">;
    return { ...r, parentesco: l.parentesco, financeiro: l.financeiro, legal: l.legal, ordem: l.ordem };
  });
}

// Para quem mandar mensagens: a própria paciente ou o primeiro responsável.
export function contatoPrincipal(p: Paciente, resps: Responsavel[]) {
  if (p.tipo === "crianca" && resps[0]) return { nome: resps[0].nome, whatsapp: resps[0].whatsapp, email: resps[0].email };
  return { nome: p.nome, whatsapp: p.whatsapp, email: p.email };
}

// Guarda do prontuário: mínimo de 5 anos depois do encerramento (Resolução CFP 001/2009).
export type GuardaProntuario = { motivo: "encerrar" | "prazo"; ate: string | null };

export function guardaProntuario(p: { status: string; fim: string | null }, temProntuario: boolean): GuardaProntuario | null {
  if (!temProntuario) return null;
  if (p.status !== "encerrado" || !p.fim) return { motivo: "encerrar", ate: null };
  const d = new Date(p.fim + "T12:00:00Z");
  d.setUTCFullYear(d.getUTCFullYear() + 5);
  const ate = d.toISOString().slice(0, 10);
  const hoje = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
  return hoje < ate ? { motivo: "prazo", ate } : null;
}
