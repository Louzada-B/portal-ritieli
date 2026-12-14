"use server";

import { revalidatePath } from "next/cache";
import { supabaseServidor } from "../../../lib/supabase/servidor";
import { cifrar, decifrarOuVazio, novoToken } from "../../../lib/cripto";
import { cpfValido, cpfFormatado, soDigitos, normalizarFone, fone, centavosDe, primeiroNome, fixoTexto } from "../../../lib/formato";
import { responsaveisDe, contatoPrincipal, guardaProntuario, type Paciente } from "../../../lib/pacientes";
import { criarEventoSemanal, apagarEvento, obterEvento, mudarFimSerie, acertarOcorrencia, renomearEvento, moverEvento } from "../../../lib/google";
import { local, deLocal } from "../../../lib/agenda";
import { siteUrl } from "../../../site";
import { conflitoFixo } from "../../../lib/conflitos";
import { valorNasFuturas } from "../../../lib/sessoes";
import { horariosDe, atuais, MAX_HORARIOS, type Horario } from "../../../lib/horarios";
import { serieDaSessao, guardarSerieAntiga } from "../../../lib/serie";

export type Resultado = { erro?: string; ok?: string; id?: string; link?: string; para?: string; texto?: string; valor?: string; ref?: string };

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export type DadosNovo = {
  tipo: "adulta" | "crianca";
  nome: string;
  idade: string;
  whatsapp: string;
  email: string;
  cpf: string;
  rNome: string;
  rParentesco: string;
  rWhatsapp: string;
  rEmail: string;
  rCpf: string;
  valor: string;
  tipoValor: "normal" | "social";
  fixoDia: string;
  fixoHora: string;
  desde: string;
  fim: string;
  pedidoId?: string;
};

const DATA = /^\d{4}-\d{2}-\d{2}$/;
function validarPeriodo(d: { desde: string; fim: string }) {
  if (!DATA.test(d.desde)) return { erro: "Escolha a data de início." };
  if (d.fim && !DATA.test(d.fim)) return { erro: "Confira a data de fim." };
  if (d.fim && d.fim < d.desde) return { erro: "O fim precisa ser depois do início." };
  return { desde: d.desde, fim: d.fim || null };
}

function validarComum(d: { valor: string; fixoDia: string; fixoHora: string }) {
  const valor = d.valor.trim() ? centavosDe(d.valor) : null;
  if (d.valor.trim() && valor == null) return { erro: "Confira o valor da sessão." };
  const temFixo = d.fixoDia !== "" && d.fixoHora !== "";
  if ((d.fixoDia !== "") !== (d.fixoHora !== "")) return { erro: "Escolha o dia e o horário fixos, ou deixe os dois em branco." };
  if (temFixo && !HORA.test(d.fixoHora)) return { erro: "Horário fixo inválido." };
  return { valor, fixoDia: temFixo ? Number(d.fixoDia) : null, fixoHora: temFixo ? d.fixoHora : null };
}

export async function criarPaciente(d: DadosNovo): Promise<Resultado> {
  if (d.nome.trim().length < 2) return { erro: "Escreva o nome do paciente." };
  const comum = validarComum(d);
  if ("erro" in comum) return { erro: comum.erro };
  const per = validarPeriodo(d);
  if ("erro" in per) return { erro: per.erro };
  const sb = await supabaseServidor();
  if (comum.fixoDia != null && comum.fixoHora) {
    const c = await conflitoFixo(sb, { dia: comum.fixoDia, hora: comum.fixoHora, desde: per.desde, ate: null, fimPaciente: per.fim });
    if (c) return { erro: c };
  }
  // O primeiro horário fixo (outros entram depois, na ficha, em Horários).
  const primeiroHorario = async (pacienteId: string) => {
    if (comum.fixoDia == null || !comum.fixoHora) return;
    await sb.from("horarios_fixos").insert({ paciente_id: pacienteId, dia: comum.fixoDia, hora: comum.fixoHora, desde: per.desde });
  };

  const base = {
    desde: per.desde,
    fim: per.fim,
    tipo: d.tipo,
    nome: d.nome.trim(),
    valor_centavos: comum.valor,
    tipo_valor: d.tipoValor,
    pedido_id: d.pedidoId || null,
  };

  if (d.tipo === "adulta") {
    const wa = d.whatsapp.trim() ? normalizarFone(d.whatsapp) : null;
    if (d.whatsapp.trim() && !wa) return { erro: "Confira o WhatsApp, com DDD." };
    if (d.email.trim() && !EMAIL.test(d.email.trim())) return { erro: "Confira o e-mail." };
    if (d.cpf.trim() && !cpfValido(d.cpf)) return { erro: "CPF inválido." };
    const cpf = soDigitos(d.cpf);
    const { data, error } = await sb
      .from("pacientes")
      .insert({ ...base, whatsapp: wa, email: d.email.trim().toLowerCase() || null, cpf_cripto: cpf ? cifrar(cpf) : null, cpf_final: cpf ? cpf.slice(-2) : null })
      .select("id")
      .single();
    if (error) return { erro: "Não deu para salvar. Tente de novo." };
    await primeiroHorario(data.id);
    revalidatePath("/painel/pacientes");
    return { ok: `Paciente salvo.${await salaInicial(sb, data.id)}`, id: data.id };
  }

  const idade = parseInt(soDigitos(d.idade), 10);
  if (!idade || idade < 1 || idade > 17) return { erro: "Confira a idade da criança ou do adolescente." };
  if (d.rNome.trim().length < 2) return { erro: "Escreva o nome do responsável." };
  const rWa = d.rWhatsapp.trim() ? normalizarFone(d.rWhatsapp) : null;
  if (d.rWhatsapp.trim() && !rWa) return { erro: "Confira o WhatsApp do responsável, com DDD." };
  if (d.rEmail.trim() && !EMAIL.test(d.rEmail.trim())) return { erro: "Confira o e-mail do responsável." };
  if (d.rCpf.trim() && !cpfValido(d.rCpf)) return { erro: "CPF do responsável inválido." };
  const rCpf = soDigitos(d.rCpf);

  const { data: pac, error } = await sb.from("pacientes").insert({ ...base, idade }).select("id").single();
  if (error) return { erro: "Não deu para salvar. Tente de novo." };
  await primeiroHorario(pac.id);
  const resp = await acharOuCriarResponsavel(sb, { nome: d.rNome, whatsapp: rWa, email: d.rEmail, cpf: rCpf });
  if (!resp) return { erro: "O paciente foi salvo, mas o responsável não. Adicione na ficha." , id: pac.id };
  await sb.from("paciente_responsaveis").insert({ paciente_id: pac.id, responsavel_id: resp.id, parentesco: d.rParentesco.trim() || null, financeiro: true, legal: true, ordem: 1 });
  revalidatePath("/painel/pacientes");
  return { ok: `Paciente salvo.${await salaInicial(sb, pac.id)}`, id: pac.id };
}

// Reaproveita o responsável que já existe (mesmo nome e e-mail), para um pai com vários filhos ter um só cadastro e um só login.
async function acharOuCriarResponsavel(sb: Awaited<ReturnType<typeof supabaseServidor>>, d: { nome: string; whatsapp: string | null; email: string; cpf: string }): Promise<{ id: string; existente: boolean } | null> {
  const email = d.email.trim().toLowerCase();
  const nome = d.nome.trim();
  if (email) {
    const { data: ach } = await sb.from("responsaveis").select("id, nome, whatsapp, cpf_cripto").eq("email", email);
    const igual = (ach ?? []).find((x) => String(x.nome).trim().toLowerCase() === nome.toLowerCase());
    if (igual) {
      const complemento: Record<string, string | null> = {};
      if (!igual.whatsapp && d.whatsapp) complemento.whatsapp = d.whatsapp;
      if (!igual.cpf_cripto && d.cpf) { complemento.cpf_cripto = cifrar(d.cpf); complemento.cpf_final = d.cpf.slice(-2); }
      if (Object.keys(complemento).length) await sb.from("responsaveis").update(complemento).eq("id", igual.id);
      return { id: igual.id as string, existente: true };
    }
  }
  const { data: novo, error } = await sb
    .from("responsaveis")
    .insert({ nome, whatsapp: d.whatsapp, email: email || null, cpf_cripto: d.cpf ? cifrar(d.cpf) : null, cpf_final: d.cpf ? d.cpf.slice(-2) : null })
    .select("id")
    .single();
  if (error || !novo) return null;
  return { id: novo.id as string, existente: false };
}

// Dados do cadastro e período do acompanhamento. Os horários fixos mudam em Horários (adicionarHorario e afins).
export async function atualizarPaciente(id: string, d: { nome: string; idade: string; whatsapp: string; email: string; valor: string; tipoValor: "normal" | "social"; desde: string; fim: string; lembretes: boolean }): Promise<Resultado> {
  if (d.nome.trim().length < 2) return { erro: "Escreva o nome." };
  const comum = validarComum({ valor: d.valor, fixoDia: "", fixoHora: "" });
  if ("erro" in comum) return { erro: comum.erro };
  const per = validarPeriodo(d);
  if ("erro" in per) return { erro: per.erro };
  const wa = d.whatsapp.trim() ? normalizarFone(d.whatsapp) : null;
  if (d.whatsapp.trim() && !wa) return { erro: "Confira o WhatsApp, com DDD." };
  if (d.email.trim() && !EMAIL.test(d.email.trim())) return { erro: "Confira o e-mail." };
  const idade = d.idade.trim() ? parseInt(soDigitos(d.idade), 10) : null;
  const sb = await supabaseServidor();
  const { data: atual } = await sb.from("pacientes").select("*").eq("id", id).single<Paciente>();
  if (!atual) return { erro: "Paciente não encontrado." };
  if (atual.origem === "clinica") return { erro: "Use Editar dados da ficha da clínica." };
  const hs = atuais(await horariosDe(sb, id), hojeISO());
  const mudouPeriodo = atual.desde !== per.desde || (atual.fim || null) !== per.fim;
  if (atual.status === "ativo" && mudouPeriodo) {
    // Cada horário fixo precisa continuar livre no período novo.
    for (const h of hs) {
      const desdeH = h.desde === atual.desde ? per.desde : [h.desde, per.desde].sort().pop()!;
      const c = await conflitoFixo(sb, { pacienteId: id, dia: h.dia, hora: h.hora, desde: desdeH, ate: h.ate, fimPaciente: per.fim, ignorar: { id: h.id, dia: h.dia, hora: h.hora } });
      if (c) return { erro: c };
    }
  }
  const { data: novo, error } = await sb
    .from("pacientes")
    .update({
      nome: d.nome.trim(),
      idade,
      whatsapp: wa,
      email: d.email.trim().toLowerCase() || null,
      valor_centavos: comum.valor,
      tipo_valor: d.tipoValor,
      desde: per.desde,
      fim: per.fim,
      lembretes_email: d.lembretes,
      atualizado_em: new Date().toISOString(),
    })
    .eq("id", id)
    .select("*")
    .single<Paciente>();
  if (error || !novo) return { erro: "Não deu para salvar. Tente de novo." };
  // Valor novo: as sessões futuras ainda não pagas acompanham.
  await valorNasFuturas(sb, id, atual.valor_centavos, novo.valor_centavos);
  // Horários que começaram junto com o acompanhamento acompanham a nova data de início.
  if (atual.desde !== novo.desde) {
    for (const h of hs) {
      if (h.desde !== atual.desde || (h.ate && h.ate < novo.desde)) continue;
      await sb.from("horarios_fixos").update({ desde: novo.desde }).eq("id", h.id);
      h.desde = novo.desde;
    }
  }
  revalidatePath("/painel/pacientes");
  revalidatePath("/painel/sessoes");

  // Nome novo: os eventos da agenda (séries e avulsas que ainda vão acontecer) acompanham.
  if (atual.nome !== novo.nome) await renomearNaAgenda(sb, novo).catch(() => {});

  // As sessões semanais na agenda acompanham o período (e nascem, se ainda não existiam).
  if (!hs.some((h) => h.google_evento_id)) return { ok: `Salvo.${novo.status === "ativo" ? await salaInicial(sb, id) : ""}` };
  try {
    if (atual.desde !== novo.desde) {
      const sala = await salaDoPaciente(hs);
      for (const h of hs) if (h.google_evento_id) await fecharSerie(sb, novo, h, somaDias(primeiroDia(novo, h), -1), true);
      await garantirSeries(sb, novo, hs, sala);
      return { ok: "Salvo. As sessões semanais da agenda mudaram junto, com a mesma sala." };
    }
    if ((atual.fim || null) !== (novo.fim || null)) {
      for (const h of hs) if (h.google_evento_id) await mudarFimSerie(h.google_evento_id, fimDoHorario(novo, h));
      return { ok: novo.fim ? "Salvo. As sessões semanais da agenda agora terminam no fim previsto." : "Salvo. As sessões semanais da agenda seguem sem data de fim." };
    }
  } catch {
    return { ok: "Salvo, mas a agenda do Google não respondeu. Use Conferir agenda do Google na ficha." };
  }
  return { ok: "Salvo." };
}

// Link pessoal da ficha de cadastro (vale 7 dias) e a mensagem pronta para o WhatsApp.
export async function linkFicha(id: string): Promise<Resultado> {
  const sb = await supabaseServidor();
  const { data: p } = await sb.from("pacientes").select("*").eq("id", id).single<Paciente>();
  if (!p) return { erro: "Paciente não encontrado." };
  if (p.origem === "clinica") return { erro: "Paciente de clínica parceira: a clínica cuida disso. Para usar aqui, passe para particular na ficha." };
  const resps = await responsaveisDe(sb, id);
  const c = contatoPrincipal(p, resps);
  const { token, hash } = novoToken();
  const { data: nova, error } = await sb.from("fichas").insert({ paciente_id: id, token_hash: hash, expira_em: new Date(Date.now() + 7 * 86400000).toISOString() }).select("id").single();
  if (error || !nova) return { erro: "Não deu para gerar o link. Tente de novo." };
  revalidatePath("/painel/pacientes");
  revalidatePath("/painel");
  const link = `${siteUrl}/cadastro/${token}`;
  const texto = `Olá, ${primeiroNome(c.nome)}! Aqui é a Ritieli. Para organizarmos o início do acompanhamento, preencha a ficha de cadastro neste link pessoal (leva uns 3 minutos e vale por 7 dias): ${link}`;
  return { ok: "Link gerado.", link, para: c.whatsapp || "", texto, ref: nova.id };
}

export async function verCpf(id: string, quem: "paciente" | "responsavel"): Promise<Resultado> {
  const sb = await supabaseServidor();
  const tabela = quem === "paciente" ? "pacientes" : "responsaveis";
  const { data } = await sb.from(tabela).select("cpf_cripto").eq("id", id).single();
  if (!data?.cpf_cripto) return { erro: "CPF não informado." };
  return { valor: cpfFormatado(decifrarOuVazio(data.cpf_cripto)) };
}

export async function verPessoais(id: string): Promise<{ nascimento: string; emergencia: string }> {
  const sb = await supabaseServidor();
  const { data } = await sb.from("pacientes").select("nascimento_cripto, emergencia_cripto").eq("id", id).single();
  return { nascimento: decifrarOuVazio(data?.nascimento_cripto), emergencia: decifrarOuVazio(data?.emergencia_cripto) };
}

export async function salvarCpf(id: string, quem: "paciente" | "responsavel", cpf: string): Promise<Resultado> {
  if (!cpfValido(cpf)) return { erro: "CPF inválido." };
  const c = soDigitos(cpf);
  const sb = await supabaseServidor();
  const { error } = await sb.from(quem === "paciente" ? "pacientes" : "responsaveis").update({ cpf_cripto: cifrar(c), cpf_final: c.slice(-2) }).eq("id", id);
  if (error) return { erro: "Não deu para salvar. Tente de novo." };
  revalidatePath("/painel/pacientes");
  return { ok: "CPF salvo." };
}

export async function adicionarResponsavel(pacienteId: string, d: { nome: string; parentesco: string; whatsapp: string; email: string; cpf: string; financeiro: boolean }): Promise<Resultado> {
  if (d.nome.trim().length < 2) return { erro: "Escreva o nome do responsável." };
  const wa = d.whatsapp.trim() ? normalizarFone(d.whatsapp) : null;
  if (d.whatsapp.trim() && !wa) return { erro: "Confira o WhatsApp, com DDD." };
  if (d.email.trim() && !EMAIL.test(d.email.trim())) return { erro: "Confira o e-mail." };
  if (d.cpf.trim() && !cpfValido(d.cpf)) return { erro: "CPF inválido." };
  const c = soDigitos(d.cpf);
  const sb = await supabaseServidor();
  const r = await acharOuCriarResponsavel(sb, { nome: d.nome, whatsapp: wa, email: d.email, cpf: c });
  if (!r) return { erro: "Não deu para salvar. Tente de novo." };
  const { data: jaLigado } = await sb.from("paciente_responsaveis").select("responsavel_id").eq("paciente_id", pacienteId).eq("responsavel_id", r.id).maybeSingle();
  if (jaLigado) return { erro: "Esse responsável já está ligado a este paciente." };
  const { count } = await sb.from("paciente_responsaveis").select("responsavel_id", { count: "exact", head: true }).eq("paciente_id", pacienteId);
  // Só um responsável financeiro por paciente: se este for o financeiro, o anterior deixa de ser.
  if (d.financeiro) await sb.from("paciente_responsaveis").update({ financeiro: false }).eq("paciente_id", pacienteId);
  const { error: eLig } = await sb.from("paciente_responsaveis").insert({ paciente_id: pacienteId, responsavel_id: r.id, parentesco: d.parentesco.trim() || null, financeiro: d.financeiro, legal: true, ordem: (count ?? 0) + 1 });
  if (eLig) return { erro: "Não deu para ligar o responsável. Tente de novo." };
  revalidatePath("/painel/pacientes");
  return { ok: r.existente ? "Responsável já cadastrado: ligado também a este paciente (o mesmo login serve para os dois)." : "Responsável adicionado." };
}

const DURACAO = 50;
const isoLocal = (d: Date) => { const l = local(d); return `${l.ano}-${String(l.mes + 1).padStart(2, "0")}-${String(l.dia).padStart(2, "0")}`; };
const hojeISO = () => isoLocal(new Date());
const somaDias = (iso: string, n: number) => { const [a, m, d] = iso.split("-").map(Number); return isoLocal(deLocal(a, m - 1, d + n, 12)); };

// Primeira ocorrência do horário fixo a partir de um dia (aaaa-mm-dd), sem voltar ao passado.
function primeiraOcorrencia(dia: number, hora: string, aPartir: string) {
  const agora = Date.now();
  const [h, m] = hora.split(":").map(Number);
  const [a, mm, dd] = aPartir.split("-").map(Number);
  for (let i = 0; i < 400; i++) {
    const d = deLocal(a, mm - 1, dd + i, h, m);
    if (local(d).semana === dia && d.getTime() > agora) return d;
  }
  return null;
}

type SB = Awaited<ReturnType<typeof supabaseServidor>>;
const comecoDe = (p: Paciente) => [p.desde, p.retomado_em || ""].sort().pop()!;
// Último dia de um horário: o fim dele ou o fim do acompanhamento, o que vier antes.
const fimDoHorario = (p: Paciente, h: Pick<Horario, "ate">) => [h.ate, p.fim].filter((x): x is string => !!x).sort()[0] ?? null;
// Primeiro dia em que a série de um horário precisa existir (sem voltar ao passado).
const primeiroDia = (p: Paciente, h: Pick<Horario, "desde">) => [comecoDe(p), h.desde, hojeISO()].sort().pop()!;
const semGoogle = (e: unknown) => e instanceof Error && e.message === "sem_google";

// Sala do Meet que o paciente já usa (vem de qualquer série dele), para as séries novas usarem o mesmo link.
async function salaDoPaciente(hs: Horario[]): Promise<unknown> {
  for (const h of hs) {
    if (!h.google_evento_id) continue;
    let ev: { conferenceData?: { conferenceId?: string; createRequest?: unknown } } | null = null;
    try { ev = await obterEvento(h.google_evento_id); } catch (e) { if (semGoogle(e)) throw e; }
    if (ev?.conferenceData?.conferenceId) {
      const { createRequest: _c, ...resto } = ev.conferenceData;
      return resto;
    }
  }
  return undefined;
}

// Fecha a série de um horário no dia `ultimo` (o passado fica na agenda; se ela nem começou, sai).
// soltar=true: o horário vai ganhar uma série nova (a antiga fica guardada só para as sessões passadas).
async function fecharSerie(sb: SB, p: Paciente, h: Horario, ultimo: string, soltar = false) {
  if (!h.google_evento_id) return;
  let ev: { start?: { dateTime?: string } } | null = null;
  try { ev = await obterEvento(h.google_evento_id); } catch (e) { if (semGoogle(e)) throw e; }
  const inicio = ev?.start?.dateTime ? isoLocal(new Date(ev.start.dateTime)) : null;
  if (!inicio || inicio > ultimo) {
    await apagarEvento(h.google_evento_id).catch(() => {});
    await sb.from("horarios_fixos").update({ google_evento_id: null }).eq("id", h.id);
    h.google_evento_id = null;
    return;
  }
  await mudarFimSerie(h.google_evento_id, ultimo);
  // A série antiga ainda tem as sessões do período anterior: guarda para poder cancelar ou mover.
  await guardarSerieAntiga(sb, p, h.google_evento_id);
  if (soltar) {
    await sb.from("horarios_fixos").update({ google_evento_id: null }).eq("id", h.id);
    h.google_evento_id = null;
  }
}

// Cria a série semanal de um horário a partir da próxima sessão dele.
async function criarSerie(sb: SB, p: Paciente, h: Horario, conferencia: unknown): Promise<"ok" | "sem_serie"> {
  const inicio = primeiraOcorrencia(h.dia, h.hora, primeiroDia(p, h));
  const fim = fimDoHorario(p, h);
  if (!inicio || (fim && isoLocal(inicio) > fim)) return "sem_serie";
  const ev = await criarEventoSemanal({
    chave: `${h.id.replace(/-/g, "")}${Date.now()}`,
    titulo: `Sessão · ${p.nome}`,
    inicio,
    duracaoMin: DURACAO,
    descricao: `Sessão semanal (${fixoTexto(h.dia, h.hora)}). Criada pelo painel.`,
    ate: fim,
    conferencia,
  });
  await sb.from("horarios_fixos").update({ google_evento_id: ev.id }).eq("id", h.id);
  h.google_evento_id = ev.id;
  if (ev.meet && ev.meet !== p.meet_link) {
    await sb.from("pacientes").update({ meet_link: ev.meet, atualizado_em: new Date().toISOString() }).eq("id", p.id);
    p.meet_link = ev.meet;
  }
  return "ok";
}

// Cada horário que ainda vale ganha a série dele no Google, todas com a mesma sala do Meet
// (a que o paciente já tem; sem nenhuma, a primeira série cria a sala e as outras usam a mesma).
async function garantirSeries(sb: SB, p: Paciente, hs: Horario[], sala?: unknown): Promise<number> {
  let conferencia = sala;
  let criadas = 0;
  for (const h of atuais(hs, hojeISO())) {
    if (h.google_evento_id) continue;
    if ((await criarSerie(sb, p, h, conferencia)) === "ok") {
      criadas++;
      if (!conferencia) conferencia = await salaDoPaciente([h]);
    }
  }
  return criadas;
}

// Com horário fixo definido, a sessão semanal e a sala do Meet já nascem junto com o cadastro:
// o horário fica reservado no site e o link já existe para o termo e as mensagens.
async function salaInicial(sb: SB, id: string): Promise<string> {
  const { data: p } = await sb.from("pacientes").select("*").eq("id", id).single<Paciente>();
  if (!p) return "";
  const hs = atuais(await horariosDe(sb, id), hojeISO());
  if (!hs.length || hs.some((h) => h.google_evento_id)) return "";
  try {
    return (await garantirSeries(sb, p, hs)) ? " A sessão semanal e a sala do Meet já estão na sua agenda." : "";
  } catch (e) {
    if (semGoogle(e)) return " Conecte o Google Agenda em Disponibilidade para criar a sala do Meet.";
    return " A agenda do Google não respondeu: use Gerar link do Google Meet na ficha.";
  }
}

// Recria as sessões semanais na agenda com uma sala nova do Meet (todas as séries usam a nova).
export async function gerarSala(id: string): Promise<Resultado> {
  const sb = await supabaseServidor();
  const { data: p } = await sb.from("pacientes").select("*").eq("id", id).single<Paciente>();
  if (!p) return { erro: "Paciente não encontrado." };
  if (p.origem === "clinica") return { erro: "Paciente de clínica parceira: a clínica cuida disso. Para usar aqui, passe para particular na ficha." };
  const hs = atuais(await horariosDe(sb, id), hojeISO());
  if (!hs.length) return { erro: "Defina um horário fixo (em Horários) antes de gerar a sala." };
  try {
    for (const h of hs) if (h.google_evento_id) await fecharSerie(sb, p, h, somaDias(primeiroDia(p, h), -1), true);
    const n = await garantirSeries(sb, p, hs);
    revalidatePath("/painel/pacientes");
    if (!n) return { erro: "Não há sessões entre o início e o fim do acompanhamento. Confira as datas." };
    const { data: q } = await sb.from("pacientes").select("meet_link").eq("id", id).single();
    return q?.meet_link ? { ok: "Sala criada. As sessões semanais já estão na sua agenda." } : { erro: "O evento foi para a agenda, mas o Google não criou a sala do Meet." };
  } catch (e) {
    if (semGoogle(e)) return { erro: "Conecte o Google Agenda em Disponibilidade para gerar a sala." };
    return { erro: "O Google Agenda não respondeu. Tente de novo." };
  }
}

// ——— Horários fixos (até 5 por paciente, cada um com a data a partir da qual vale) ———

const DIA_OK = (d: string) => /^[0-6]$/.test(d);

async function pacienteParaHorario(sb: SB, id: string): Promise<{ p?: Paciente; erro?: string }> {
  const { data: p } = await sb.from("pacientes").select("*").eq("id", id).single<Paciente>();
  if (!p) return { erro: "Paciente não encontrado." };
  if (p.origem === "clinica") return { erro: "Paciente de clínica parceira não tem horário fixo aqui." };
  if (p.status !== "ativo") return { erro: "O acompanhamento está encerrado. Reative para mudar os horários." };
  return { p };
}

function validarNovoHorario(p: Paciente, d: { dia: string; hora: string; desde: string }) {
  if (!DIA_OK(d.dia)) return "Escolha o dia da semana.";
  if (!HORA.test(d.hora)) return "Escolha o horário.";
  if (!DATA.test(d.desde)) return "Escolha a partir de quando vale.";
  if (d.desde < hojeISO()) return "A data precisa ser hoje ou depois.";
  if (d.desde < comecoDe(p)) return "A data precisa ser depois do início do acompanhamento.";
  if (p.fim && d.desde > p.fim) return "A data passa do fim previsto do acompanhamento.";
  return null;
}

const avisoGoogle = (e: unknown) => (semGoogle(e) ? " Conecte o Google Agenda em Disponibilidade para a agenda acompanhar." : " A agenda do Google não respondeu: use Conferir agenda do Google na ficha.");
const dataBR = (iso: string) => iso.split("-").reverse().join("/");

export async function adicionarHorario(pacienteId: string, d: { dia: string; hora: string; desde: string }): Promise<Resultado> {
  const sb = await supabaseServidor();
  const { p, erro } = await pacienteParaHorario(sb, pacienteId);
  if (!p) return { erro };
  const inv = validarNovoHorario(p, d);
  if (inv) return { erro: inv };
  const hs = await horariosDe(sb, pacienteId);
  if (atuais(hs, hojeISO()).length >= MAX_HORARIOS) return { erro: `Já são ${MAX_HORARIOS} horários fixos, o máximo. Remova um antes.` };
  const dia = Number(d.dia);
  const c = await conflitoFixo(sb, { pacienteId, dia, hora: d.hora, desde: d.desde, ate: null, fimPaciente: p.fim });
  if (c) return { erro: c };
  const { data: novo, error } = await sb.from("horarios_fixos").insert({ paciente_id: pacienteId, dia, hora: d.hora, desde: d.desde }).select("id").single();
  if (error || !novo) return { erro: "Não deu para salvar. Tente de novo." };
  revalidatePath("/painel/pacientes");
  revalidatePath("/painel/sessoes");
  const ok = `Horário adicionado: ${fixoTexto(dia, d.hora)}, a partir de ${dataBR(d.desde)}.`;
  try {
    const todos = await horariosDe(sb, pacienteId);
    await garantirSeries(sb, p, todos, await salaDoPaciente(todos));
    return { ok };
  } catch (e) {
    return { ok: ok + avisoGoogle(e) };
  }
}

// Troca um horário a partir de uma data: o antigo vale até a véspera e o novo começa nela.
// Se o antigo ainda nem começou, ele só muda de dia e hora.
export async function mudarHorario(horarioId: string, d: { dia: string; hora: string; desde: string }): Promise<Resultado> {
  const sb = await supabaseServidor();
  const { data: linha } = await sb.from("horarios_fixos").select("paciente_id").eq("id", horarioId).maybeSingle();
  if (!linha) return { erro: "Horário não encontrado." };
  const pacienteId = linha.paciente_id as string;
  const { p, erro } = await pacienteParaHorario(sb, pacienteId);
  if (!p) return { erro };
  const inv = validarNovoHorario(p, d);
  if (inv) return { erro: inv };
  const hs = await horariosDe(sb, pacienteId);
  const h = hs.find((x) => x.id === horarioId)!;
  const dia = Number(d.dia);
  if (h.dia === dia && h.hora === d.hora) return { erro: "É o mesmo dia e horário de agora." };
  if (h.ate && d.desde > h.ate) return { erro: `Este horário termina em ${dataBR(h.ate)}, antes dessa data.` };
  const c = await conflitoFixo(sb, { pacienteId, dia, hora: d.hora, desde: d.desde, ate: h.ate, fimPaciente: p.fim, ignorar: { id: h.id, dia: h.dia, hora: h.hora } });
  if (c) return { erro: c };
  let sala: unknown;
  let falhaGoogle: unknown = null;
  try { sala = await salaDoPaciente(hs); } catch (e) { falhaGoogle = e; }
  if (h.desde >= d.desde) {
    const { error } = await sb.from("horarios_fixos").update({ dia, hora: d.hora, desde: d.desde }).eq("id", h.id);
    if (error) return { erro: "Não deu para salvar. Tente de novo." };
    if (!falhaGoogle && h.google_evento_id) { await apagarEvento(h.google_evento_id).catch(() => {}); await sb.from("horarios_fixos").update({ google_evento_id: null }).eq("id", h.id); }
  } else {
    const vespera = somaDias(d.desde, -1);
    const { error } = await sb.from("horarios_fixos").update({ ate: vespera }).eq("id", h.id);
    if (error) return { erro: "Não deu para salvar. Tente de novo." };
    const { error: e2 } = await sb.from("horarios_fixos").insert({ paciente_id: pacienteId, dia, hora: d.hora, desde: d.desde, ate: h.ate });
    if (e2) {
      await sb.from("horarios_fixos").update({ ate: h.ate }).eq("id", h.id);
      return { erro: "Não deu para salvar. Tente de novo." };
    }
    if (!falhaGoogle) { try { await fecharSerie(sb, p, { ...h, ate: vespera }, vespera); } catch (e) { falhaGoogle = e; } }
  }
  revalidatePath("/painel/pacientes");
  revalidatePath("/painel/sessoes");
  const ok = `Horário mudado para ${fixoTexto(dia, d.hora)} a partir de ${dataBR(d.desde)}. As sessões futuras do horário antigo saíram (as já pagas viram crédito).`;
  if (falhaGoogle) return { ok: ok + avisoGoogle(falhaGoogle) };
  try {
    await garantirSeries(sb, p, await horariosDe(sb, pacienteId), sala);
    return { ok };
  } catch (e) {
    return { ok: ok + avisoGoogle(e) };
  }
}

// Tira um horário a partir de uma data (vale até a véspera). Se ainda nem começou, sai de vez.
export async function removerHorario(horarioId: string, aPartir: string): Promise<Resultado> {
  const sb = await supabaseServidor();
  const { data: linha } = await sb.from("horarios_fixos").select("paciente_id").eq("id", horarioId).maybeSingle();
  if (!linha) return { erro: "Horário não encontrado." };
  const pacienteId = linha.paciente_id as string;
  const { p, erro } = await pacienteParaHorario(sb, pacienteId);
  if (!p) return { erro };
  if (!DATA.test(aPartir)) return { erro: "Escolha a partir de quando o horário sai." };
  if (aPartir < hojeISO()) return { erro: "A data precisa ser hoje ou depois." };
  const h = (await horariosDe(sb, pacienteId)).find((x) => x.id === horarioId)!;
  if (h.ate && h.ate < aPartir) return { erro: `Este horário já termina em ${dataBR(h.ate)}.` };
  let falha: unknown = null;
  if (h.desde >= aPartir) {
    if (h.google_evento_id) await apagarEvento(h.google_evento_id).catch((e) => { falha = e; });
    const { error } = await sb.from("horarios_fixos").delete().eq("id", h.id);
    if (error) return { erro: "Não deu para salvar. Tente de novo." };
  } else {
    const vespera = somaDias(aPartir, -1);
    const { error } = await sb.from("horarios_fixos").update({ ate: vespera }).eq("id", h.id);
    if (error) return { erro: "Não deu para salvar. Tente de novo." };
    try { await fecharSerie(sb, p, { ...h, ate: vespera }, vespera); } catch (e) { falha = e; }
  }
  revalidatePath("/painel/pacientes");
  revalidatePath("/painel/sessoes");
  const ok = `Horário de ${fixoTexto(h.dia, h.hora).toLowerCase()} removido a partir de ${dataBR(aPartir)}. As sessões futuras dele saíram (as já pagas viram crédito).`;
  return { ok: falha ? ok + avisoGoogle(falha) : ok };
}

// Encerra na data da última sessão: a série da agenda para ali (o passado fica)
// e as sessões agendadas depois dela saem.
export async function encerrarPaciente(id: string, ultima: string): Promise<Resultado> {
  if (!DATA.test(ultima)) return { erro: "Escolha a data da última sessão." };
  const sb = await supabaseServidor();
  const { data: p } = await sb.from("pacientes").select("*").eq("id", id).single<Paciente>();
  if (!p) return { erro: "Paciente não encontrado." };
  if (ultima < p.desde) return { erro: "A última sessão precisa ser depois do início do acompanhamento." };
  const { error } = await sb.from("pacientes").update({ status: "encerrado", fim: ultima, atualizado_em: new Date().toISOString() }).eq("id", id);
  if (error) return { erro: "Não deu para salvar. Tente de novo." };
  const [a, m, d] = ultima.split("-").map(Number);
  const depois = deLocal(a, m - 1, d + 1).toISOString();
  const { data: saem } = await sb.from("sessoes").select("id, google_evento_id, pago_em").eq("paciente_id", id).eq("status", "agendada").gte("inicio", depois);
  // Sessões já pagas depois do fim não somem: viram crédito (o dinheiro já entrou).
  const pagas = (saem ?? []).filter((x) => x.pago_em).map((x) => x.id as string);
  const livres = (saem ?? []).filter((x) => !x.pago_em).map((x) => x.id as string);
  if (pagas.length) await sb.from("sessoes").update({ status: "cancelada", atualizado_em: new Date().toISOString() }).in("id", pagas);
  if (livres.length) await sb.from("sessoes").delete().in("id", livres);
  for (const x of saem ?? []) if (x.google_evento_id) await apagarEvento(x.google_evento_id as string).catch(() => {});
  let aviso = pagas.length ? ` ${pagas.length === 1 ? "Uma sessão já paga" : `${pagas.length} sessões já pagas`} depois do fim ${pagas.length === 1 ? "virou crédito" : "viraram crédito"}: aparece na ficha, para combinar a devolução (ou usar, se ela voltar).` : "";
  // As séries dos horários param na última sessão (as que nem começaram saem).
  let falhou = false;
  for (const h of await horariosDe(sb, id)) {
    if (!h.google_evento_id || (h.ate && h.ate <= ultima)) continue;
    await fecharSerie(sb, p, h, ultima).catch(() => { falhou = true; });
  }
  if (falhou) aviso += " A agenda do Google não respondeu: confira as sessões semanais por lá.";
  revalidatePath("/painel/pacientes");
  revalidatePath("/painel/sessoes");
  if (p.origem === "clinica") return { ok: "Acompanhamento encerrado. O prontuário fica guardado por 5 anos." };
  return { ok: `Acompanhamento encerrado. A sessão semanal sai da agenda depois da última sessão.${aviso}` };
}

// Reativa a partir de uma data de retomada (hoje ou depois), com o horário fixo escolhido.
// As sessões de antes do encerramento ficam como estão; as novas começam na retomada.
export async function reativarPaciente(id: string, r: { retomada: string; fixoDia: string; fixoHora: string }): Promise<Resultado> {
  if (!DATA.test(r.retomada)) return { erro: "Escolha a data da retomada." };
  if (r.retomada < hojeISO()) return { erro: "A retomada precisa ser hoje ou depois." };
  const comum = validarComum({ valor: "", fixoDia: r.fixoDia, fixoHora: r.fixoHora });
  if ("erro" in comum) return { erro: comum.erro };
  const sb = await supabaseServidor();
  const { data: antes } = await sb.from("pacientes").select("*").eq("id", id).single<Paciente>();
  if (!antes) return { erro: "Paciente não encontrado." };
  if (antes.status === "ativo") return { erro: "O acompanhamento já está ativo." };
  if (antes.origem === "clinica") {
    // Clínica parceira: sem horário fixo nem agenda, só volta a ficar em acompanhamento.
    const { error } = await sb.from("pacientes").update({ status: "ativo", fim: null, retomado_em: r.retomada, atualizado_em: new Date().toISOString() }).eq("id", id);
    if (error) return { erro: "Não deu para salvar. Tente de novo." };
    revalidatePath("/painel/pacientes");
    return { ok: "Acompanhamento reativado." };
  }
  // Os horários de antes terminam no encerramento (os que nem tinham começado saem);
  // o horário escolhido agora começa na retomada.
  const antigos = await horariosDe(sb, id);
  let sala: unknown;
  try { sala = await salaDoPaciente(antigos); } catch { sala = undefined; }
  for (const h of antigos) {
    if (antes.fim && h.desde > antes.fim) {
      if (h.google_evento_id) await apagarEvento(h.google_evento_id).catch(() => {});
      await sb.from("horarios_fixos").delete().eq("id", h.id);
    } else if (antes.fim && (!h.ate || h.ate > antes.fim)) {
      await sb.from("horarios_fixos").update({ ate: antes.fim }).eq("id", h.id);
    }
  }
  if (comum.fixoDia != null && comum.fixoHora) {
    const c = await conflitoFixo(sb, { pacienteId: id, dia: comum.fixoDia, hora: comum.fixoHora, desde: r.retomada, ate: null, fimPaciente: null });
    if (c) return { erro: c };
  }
  const { data: p } = await sb
    .from("pacientes")
    .update({ status: "ativo", fim: null, retomado_em: r.retomada, atualizado_em: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .single<Paciente>();
  if (!p) return { erro: "Não deu para salvar. Tente de novo." };
  revalidatePath("/painel/pacientes");
  revalidatePath("/painel/sessoes");
  const quando = `a partir de ${r.retomada.split("-").reverse().join("/")}`;
  if (comum.fixoDia == null || !comum.fixoHora) return { ok: `Acompanhamento reativado ${quando}, ainda sem horário fixo. Adicione em Horários quando combinar.` };
  await sb.from("horarios_fixos").insert({ paciente_id: id, dia: comum.fixoDia, hora: comum.fixoHora, desde: r.retomada });
  try {
    const n = await garantirSeries(sb, p, await horariosDe(sb, id), sala);
    return { ok: n ? `Acompanhamento reativado ${quando}. A sessão semanal voltou para a agenda, com a mesma sala.` : `Acompanhamento reativado ${quando}.` };
  } catch (e) {
    if (semGoogle(e)) return { ok: `Acompanhamento reativado ${quando}. Conecte o Google Agenda em Disponibilidade para a sessão semanal entrar na agenda.` };
    return { ok: `Acompanhamento reativado ${quando}, mas a agenda do Google não respondeu. Use Conferir agenda do Google na ficha.` };
  }
}

// Exclusão definitiva (pedido da própria pessoa ou cadastro de teste): tira a sessão
// semanal da agenda e apaga ficha, termos, responsáveis só deste paciente e o cadastro.
export async function excluirPaciente(id: string, confirmacao: string, prontuarioGuardado = false): Promise<Resultado> {
  const sb = await supabaseServidor();
  const { data: p } = await sb.from("pacientes").select("id, nome, status, fim, series_antigas").eq("id", id).single();
  if (!p) return { erro: "Paciente não encontrado." };
  if (confirmacao.trim().toLowerCase() !== p.nome.trim().toLowerCase()) return { erro: "Escreva o nome completo, igual ao cadastro, para confirmar." };
  const [{ count: nEvo }, { count: nSec }, { data: anexos }] = await Promise.all([
    sb.from("prontuario_evolucoes").select("id", { count: "exact", head: true }).eq("paciente_id", id),
    sb.from("prontuario_secoes").select("id", { count: "exact", head: true }).eq("paciente_id", id),
    sb.from("prontuario_anexos").select("caminho").eq("paciente_id", id),
  ]);
  const temProntuario = (nEvo ?? 0) + (nSec ?? 0) + (anexos?.length ?? 0) > 0;
  const guarda = guardaProntuario({ status: p.status as string, fim: (p.fim as string | null) ?? null }, temProntuario);
  if (guarda?.motivo === "encerrar") return { erro: "Este paciente tem prontuário, que precisa ser guardado por 5 anos depois do encerramento. Encerre o acompanhamento primeiro." };
  if (guarda?.motivo === "prazo") return { erro: `O prontuário deve ser guardado até ${guarda.ate!.split("-").reverse().join("/")} (5 anos depois do encerramento). A exclusão fica liberada depois dessa data.` };
  if (temProntuario && !prontuarioGuardado) return { erro: "Exporte e guarde o prontuário antes de excluir." };
  if (anexos?.length) await sb.storage.from("prontuario").remove(anexos.map((a) => a.caminho as string));
  const { data: exs } = await sb.from("exercicios").select("id").eq("paciente_id", id);
  if (exs?.length) {
    const { data: anx } = await sb.from("exercicio_anexos").select("caminho").in("exercicio_id", exs.map((e) => e.id as string));
    if (anx?.length) await sb.storage.from("exercicios").remove(anx.map((a) => a.caminho as string));
  }
  for (const h of await horariosDe(sb, id)) if (h.google_evento_id) await apagarEvento(h.google_evento_id).catch(() => {});
  for (const sid of (p.series_antigas as string[] | null) ?? []) await apagarEvento(sid).catch(() => {});
  const { data: avulsas } = await sb.from("sessoes").select("google_evento_id").eq("paciente_id", id).not("google_evento_id", "is", null);
  for (const x of avulsas ?? []) await apagarEvento(x.google_evento_id as string).catch(() => {});

  const { data: links } = await sb.from("paciente_responsaveis").select("responsavel_id").eq("paciente_id", id);
  const ids = (links ?? []).map((l) => l.responsavel_id as string);
  const { error } = await sb.from("pacientes").delete().eq("id", id);
  if (error) return { erro: "Não deu para excluir. Tente de novo." };
  if (ids.length) {
    // Responsáveis que não cuidam de outro paciente saem junto.
    const { data: outros } = await sb.from("paciente_responsaveis").select("responsavel_id").in("responsavel_id", ids);
    const ficam = new Set((outros ?? []).map((o) => o.responsavel_id as string));
    const sair = ids.filter((r) => !ficam.has(r));
    if (sair.length) await sb.from("responsaveis").delete().in("id", sair);
  }
  revalidatePath("/painel/pacientes");
  revalidatePath("/painel/termos");
  return { ok: "Paciente e dados excluídos." };
}

async function renomearNaAgenda(sb: Awaited<ReturnType<typeof supabaseServidor>>, p: Paciente) {
  const titulo = `Sessão · ${p.nome}`;
  for (const h of atuais(await horariosDe(sb, p.id), hojeISO())) if (h.google_evento_id) await renomearEvento(h.google_evento_id, titulo).catch(() => {});
  const { data: avulsas } = await sb.from("sessoes").select("google_evento_id").eq("paciente_id", p.id).eq("origem", "manual").gte("inicio", new Date().toISOString()).not("google_evento_id", "is", null);
  for (const x of avulsas ?? []) await renomearEvento(x.google_evento_id as string, titulo).catch(() => {});
}

// Confere a agenda do Google contra as sessões do painel e acerta o que estiver diferente:
// cada sessão do horário fixo no dia e hora certos, canceladas fora da agenda, e o nome em dia.
export async function acertarAgenda(id: string): Promise<{ ok?: string; erro?: string }> {
  const sb = await supabaseServidor();
  const { data: p } = await sb.from("pacientes").select("*").eq("id", id).single<Paciente>();
  if (!p) return { erro: "Paciente não encontrado." };
  if (p.origem === "clinica") return { erro: "Paciente de clínica parceira: a clínica cuida disso. Para usar aqui, passe para particular na ficha." };
  const { data: sess } = await sb.from("sessoes").select("id, inicio, status, origem, remarcada_de, google_evento_id").eq("paciente_id", id).order("inicio");
  let mudou = 0;
  let falhou = 0;
  try {
    await renomearNaAgenda(sb, p);
    for (const s of sess ?? []) {
      const inicio = new Date(s.inicio);
      const cancelada = s.status === "cancelada";
      if (s.origem === "fixo") {
        const original = new Date(s.remarcada_de || s.inicio);
        try {
          if (await acertarOcorrencia(await serieDaSessao(sb, p, original), original, inicio, cancelada, DURACAO)) mudou++;
        } catch (e) {
          if (e instanceof Error && e.message === "sem_google") throw e;
          falhou++;
        }
      } else if (s.origem === "manual" && s.google_evento_id && !cancelada && inicio.getTime() > Date.now()) {
        await moverEvento(s.google_evento_id, inicio, DURACAO).catch(() => { falhou++; });
      }
    }
  } catch (e) {
    if (e instanceof Error && e.message === "sem_google") return { erro: "O Google Agenda não está conectado. Conecte em Disponibilidade." };
    return { erro: "A agenda do Google não respondeu. Tente de novo em instantes." };
  }
  const extra = falhou ? ` ${falhou === 1 ? "Uma sessão não foi encontrada" : `${falhou} sessões não foram encontradas`} na série do Google (podem ser de fora do período dela).` : "";
  if (!mudou) return { ok: `A agenda do Google já estava igual ao painel.${extra}` };
  return { ok: `Agenda acertada: ${mudou === 1 ? "1 sessão corrigida" : `${mudou} sessões corrigidas`} no Google.${extra}` };
}

// Marca que o link da ficha ou do termo foi aberto no WhatsApp (o envio em si é manual).
export async function marcarEnviado(tipo: "ficha" | "termo", ref: string): Promise<Resultado> {
  const sb = await supabaseServidor();
  const agora = new Date().toISOString();
  const { error } = tipo === "ficha"
    ? await sb.from("fichas").update({ enviada_em: agora }).eq("id", ref)
    : await sb.from("termos").update({ link_enviado_em: agora }).eq("id", ref);
  if (error) return { erro: "Não deu para marcar como enviado." };
  revalidatePath("/painel/pacientes");
  revalidatePath("/painel/termos");
  revalidatePath("/painel");
  return { ok: "Marcado como enviado." };
}

// Corrige nascimento e contato de emergência (ficam criptografados; em branco apaga).
export async function salvarPessoais(id: string, d: { nascimento: string; eNome: string; eTelefone: string }): Promise<Resultado> {
  const nasc = d.nascimento.trim();
  if (nasc) {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(nasc);
    const [dd, mm, aa] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
    const dt = new Date(Date.UTC(aa, mm - 1, dd));
    if (!m || dt.getUTCDate() !== dd || dt.getUTCMonth() !== mm - 1 || aa < 1900 || dt.getTime() > Date.now()) return { erro: "Confira a data de nascimento (dd/mm/aaaa)." };
  }
  const nome = d.eNome.trim();
  const tel = d.eTelefone.trim();
  let emergencia: string | null = null;
  if (nome || tel) {
    if (nome.length < 2) return { erro: "Escreva o nome do contato de emergência." };
    const n = normalizarFone(tel);
    if (!n) return { erro: "Confira o telefone do contato de emergência, com DDD." };
    emergencia = `${nome} · ${fone(n)}`;
  }
  const sb = await supabaseServidor();
  const { error } = await sb.from("pacientes").update({ nascimento_cripto: nasc ? cifrar(nasc) : null, emergencia_cripto: emergencia ? cifrar(emergencia) : null }).eq("id", id);
  if (error) return { erro: "Não deu para salvar. Tente de novo." };
  revalidatePath("/painel/pacientes");
  return { ok: "Dados da ficha salvos." };
}

// Troca quem é o responsável financeiro do paciente (só um por vez).
export async function definirFinanceiro(pacienteId: string, responsavelId: string): Promise<Resultado> {
  const sb = await supabaseServidor();
  const { data: lig } = await sb.from("paciente_responsaveis").select("responsavel_id").eq("paciente_id", pacienteId).eq("responsavel_id", responsavelId).maybeSingle();
  if (!lig) return { erro: "Esse responsável não está ligado a este paciente." };
  const { error: e1 } = await sb.from("paciente_responsaveis").update({ financeiro: false }).eq("paciente_id", pacienteId);
  if (e1) return { erro: "Não deu para salvar. Tente de novo." };
  const { error: e2 } = await sb.from("paciente_responsaveis").update({ financeiro: true }).eq("paciente_id", pacienteId).eq("responsavel_id", responsavelId);
  if (e2) return { erro: "Não deu para salvar. Tente de novo." };
  revalidatePath("/painel/pacientes");
  return { ok: "Responsável financeiro atualizado." };
}

// Libera (ou tira a liberação de) uma sessão em aberto para a paciente pagar separado, na área dela.
export async function liberarPagamento(sessaoId: string, liberar: boolean): Promise<Resultado> {
  const sb = await supabaseServidor();
  const { data: s } = await sb.from("sessoes").select("id, status, pago_em").eq("id", sessaoId).maybeSingle();
  if (!s) return { erro: "Sessão não encontrada." };
  if (s.pago_em) return { erro: "Essa sessão já está paga." };
  if (s.status !== "realizada" && s.status !== "falta") return { erro: "Só sessões realizadas ou com falta entram no pagamento." };
  const { error } = await sb.from("sessoes").update({ pagamento_avulso: liberar }).eq("id", sessaoId);
  if (error) return { erro: "Não deu para salvar. Tente de novo." };
  revalidatePath("/painel/pacientes");
  return { ok: liberar ? "Sessão liberada: a paciente pode pagá-la separado." : "Liberação retirada: volta a entrar só no total." };
}
