import { supabaseServidor } from "../../../lib/supabase/servidor";
import { horariosDeVarios, atuais } from "../../../lib/horarios";
import { responsaveisDe, guardaProntuario, type Paciente, type Termo } from "../../../lib/pacientes";
import { type Pedido } from "../../../lib/dados";
import { TopoCelular } from "../../componentes/Navegacao";
import Pacientes from "./Pacientes";
import { gerarSessoesDoMes, resumir, type Sessao } from "../../../lib/sessoes";
import { local, fmtDiaCurto, fmtHora } from "../../../lib/agenda";
import { reais } from "../../../lib/formato";
import { cadastrosDe } from "../../../lib/cadastro";
import { acessosDoPaciente } from "../../../lib/pacienteAcesso";

export const dynamic = "force-dynamic";

export default async function PaginaPacientes({ searchParams }: { searchParams: Promise<{ id?: string; novo?: string; pedido?: string; f?: string }> }) {
  const q = await searchParams;
  const sb = await supabaseServidor();
  const { data } = await sb
    .from("pacientes")
    .select("id, tipo, nome, idade, whatsapp, email, cpf_final, valor_centavos, tipo_valor, meet_link, status, desde, fim, ficha_em, criado_em, pedido_id, cidade, escola, cpf_cripto, nascimento_cripto, emergencia_cripto, lembretes_email, origem, clinica, observacao")
    .order("nome");
  const todos = (data ?? []) as Paciente[];
  const [cads, porHorarios] = await Promise.all([cadastrosDe(sb, todos), horariosDeVarios(sb)]);
  const hojeIso = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
  const sel = q.id ? todos.find((p) => p.id === q.id) : undefined;

  // Com a ficha aberta, garante as sessões do horário fixo dos próximos meses (para contar as próximas).
  if (sel && sel.origem !== "clinica") {
    const l = local(new Date());
    for (let i = 0; i < 3; i++) await gerarSessoesDoMes(sb, l.ano + Math.floor((l.mes + i) / 12), (l.mes + i) % 12);
  }
  const { data: sess } = await sb.from("sessoes").select("id, paciente_id, inicio, status, valor_centavos, pago_em, recibo_em, remarcada_de, pagamento_avulso").order("inicio");
  const porPac = new Map<string, Sessao[]>();
  for (const x of (sess ?? []) as Sessao[]) porPac.set(x.paciente_id, [...(porPac.get(x.paciente_id) || []), x]);
  const selo = (id: string) => {
    const r = resumir(porPac.get(id) || []);
    if (r.devendo) return { t: `Deve ${reais(r.devendoValor) || `${r.devendo} sess.`}`, cls: "pill p-ur" };
    if (r.pagasFrente) return { t: `${r.pagasFrente} paga${r.pagasFrente > 1 ? "s" : ""} à frente`, cls: "pill p-ok" };
    if (r.credito) return { t: "Crédito", cls: "pill p-av" };
    return null;
  };

  let detalhe = null;
  if (sel) {
    const [resps, { data: fichas }, { data: termos }, { count: nEvo }, { count: nSec }, { count: nAnx }] = await Promise.all([
      responsaveisDe(sb, sel.id),
      sb.from("fichas").select("criado_em, expira_em, preenchida_em").eq("paciente_id", sel.id).order("criado_em", { ascending: false }).limit(1),
      sb.from("termos").select("id, paciente_id, resumo, status, enviado_em, aceito_em, aceite_nome").eq("paciente_id", sel.id).order("enviado_em", { ascending: false }).limit(1),
      sb.from("prontuario_evolucoes").select("id", { count: "exact", head: true }).eq("paciente_id", sel.id),
      sb.from("prontuario_secoes").select("id", { count: "exact", head: true }).eq("paciente_id", sel.id),
      sb.from("prontuario_anexos").select("id", { count: "exact", head: true }).eq("paciente_id", sel.id),
    ]);
    const clinica = sel.origem === "clinica";
    const [acessos, atend] = await Promise.all([
      clinica ? Promise.resolve([]) : acessosDoPaciente(sel.id, resps.map((r) => r.id)),
      sb.from("atendimentos_clinica").select("id, data, hora, prontuario_evolucoes(id)").eq("paciente_id", sel.id).order("data", { ascending: false }).order("hora", { ascending: false, nullsFirst: false }),
    ]);
    detalhe = {
      atendimentos: (atend.data ?? []).map((a) => ({
        id: a.id as string,
        data: a.data as string,
        hora: a.hora ? String(a.hora).slice(0, 5) : null,
        temEvolucao: ((a.prontuario_evolucoes as unknown as { id: string }[] | null) ?? []).length > 0,
      })),
      acessos,
      responsaveis: resps.map((r) => ({ id: r.id, nome: r.nome, whatsapp: r.whatsapp, email: r.email, cpfFinal: r.cpf_final, parentesco: r.parentesco, financeiro: r.financeiro })),
      ficha: fichas?.[0] ?? null,
      termo: (termos?.[0] as Termo | undefined) ?? null,
      sessoes: (() => {
        const rows = porPac.get(sel.id) || [];
        const agora = Date.now();
        const lin = (x: Sessao) => ({ id: x.id, quando: `${fmtDiaCurto(new Date(x.inicio))} · ${fmtHora(new Date(x.inicio))}`, status: x.status, pago: !!x.pago_em, recibo: !!x.recibo_em });
        const abertas = rows
          .filter((x) => (x.status === "realizada" || x.status === "falta") && !x.pago_em)
          .map((x) => ({ id: x.id, quando: `${fmtDiaCurto(new Date(x.inicio))} · ${fmtHora(new Date(x.inicio))}`, valor: x.valor_centavos ?? sel.valor_centavos ?? null, liberada: !!x.pagamento_avulso }));
        return {
          abertas,
          resumo: resumir(rows, agora),
          ultimas: rows.filter((x) => new Date(x.inicio).getTime() < agora - 3600000).slice(-5).reverse().map(lin),
          proximas: rows.filter((x) => new Date(x.inicio).getTime() >= agora - 3600000 && x.status !== "cancelada").slice(0, 5).map(lin),
        };
      })(),
      temProntuario: (nEvo ?? 0) + (nSec ?? 0) + (nAnx ?? 0) > 0,
      guarda: guardaProntuario(sel, (nEvo ?? 0) + (nSec ?? 0) + (nAnx ?? 0) > 0),
    };
  }

  // Novo paciente a partir de um pedido confirmado.
  let pedido: Pick<Pedido, "id" | "nome" | "whatsapp" | "email" | "para_quem" | "idade_crianca"> | null = null;
  if (q.novo && q.pedido) {
    const { data: pd } = await sb.from("pedidos").select("id, nome, whatsapp, email, para_quem, idade_crianca").eq("id", q.pedido).maybeSingle();
    pedido = pd;
  }

  const ativos = todos.filter((p) => p.status === "ativo").length;
  const lista = todos.map((p) => ({
    id: p.id,
    tipo: p.tipo,
    nome: p.nome,
    idade: p.idade,
    whatsapp: p.whatsapp,
    email: p.email,
    cpfFinal: p.cpf_final,
    temNascimento: !!p.nascimento_cripto,
    temEmergencia: !!p.emergencia_cripto,
    valor: p.valor_centavos,
    tipoValor: p.tipo_valor,
    // Horários que valem hoje ou vão valer (os que já terminaram ficam fora).
    horarios: atuais(porHorarios.get(p.id) ?? [], hojeIso).map((h) => ({ id: h.id, dia: h.dia, hora: h.hora, desde: h.desde, ate: h.ate })),
    meet: p.meet_link,
    status: p.status,
    desde: p.desde,
    fim: p.fim,
    selo: selo(p.id),
    fichaEm: p.ficha_em,
    lembretes: p.lembretes_email !== false,
    cad: cads.get(p.id)!,
    escola: p.escola,
    cidade: p.cidade,
    origem: p.origem === "clinica" ? ("clinica" as const) : ("particular" as const),
    clinica: p.clinica ?? null,
    observacao: p.observacao ?? null,
  }));
  // Clínicas já usadas, para sugerir o mesmo nome (e o filtro agrupar certo).
  const clinicas = [...new Set(todos.map((p) => p.clinica).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b, "pt-BR"));

  return (
    <>
      <header className="topo"><div><h1>Seus <em>pacientes.</em></h1><div className="data">Contatos, responsáveis, sala de atendimento e histórico</div></div></header>
      <TopoCelular titulo="Pacientes" sub={`${ativos} em acompanhamento`} pedidos={0} />
      <main className="conteudo">
        <Pacientes key={`${q.id || ""}-${q.novo || ""}`} lista={lista} clinicas={clinicas} selId={sel?.id || null} detalhe={detalhe} novo={!!q.novo} pedido={pedido} filtroInicial={q.f || "ativo"} />
      </main>
    </>
  );
}
