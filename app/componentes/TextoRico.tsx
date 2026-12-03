// Texto formatado (evoluções do prontuário e instruções dos exercícios): guardado como JSON do editor (dentro do conteúdo cifrado)
// e desenhado aqui elemento por elemento, sem HTML vindo do registro. Só passa o que está na lista:
// parágrafo, título, listas, quebra de linha, negrito, itálico, sublinhado, realce e as cores da paleta.

export const CORES_EVOLUCAO: { nome: string; cor: string }[] = [
  { nome: "Preto", cor: "#1F1A1C" },
  { nome: "Azul", cor: "#1F4E8C" },
  { nome: "Vermelho", cor: "#A32323" },
  { nome: "Verde", cor: "#2E6B3A" },
  { nome: "Roxo", cor: "#5B3A8C" },
];
const PALETA = new Set(CORES_EVOLUCAO.map((c) => c.cor.toLowerCase()));
export const COR_REALCE = "#FCEB9C";

// O navegador às vezes devolve a cor como "rgb(31, 78, 140)" em vez de "#1F4E8C": normaliza para hex.
export function normalizarCor(v: unknown): string {
  if (typeof v !== "string") return "";
  const s = v.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return "#" + s.slice(1).split("").map((c) => c + c).join("");
  const m = s.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/);
  if (m) return "#" + m.slice(1, 4).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("");
  return "";
}

export type NoRico = { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: NoRico[] };

function marcar(texto: string, marks: NoRico["marks"], k: string): React.ReactNode {
  let el: React.ReactNode = texto;
  for (const m of marks ?? []) {
    if (m.type === "bold") el = <strong key={k}>{el}</strong>;
    else if (m.type === "italic") el = <em key={k}>{el}</em>;
    else if (m.type === "underline") el = <u key={k}>{el}</u>;
    else if (m.type === "highlight") el = <mark key={k} style={{ background: COR_REALCE, color: "inherit", padding: "0 2px", borderRadius: 3 }}>{el}</mark>;
    else if (m.type === "textStyle") {
      const cor = normalizarCor(m.attrs?.color);
      if (PALETA.has(cor)) el = <span key={k} style={{ color: cor }}>{el}</span>;
    }
  }
  return el;
}

function desenhar(nos: NoRico[] | undefined, pre: string): React.ReactNode[] {
  return (nos ?? []).map((n, i) => {
    const k = `${pre}${i}`;
    switch (n.type) {
      case "text": return <span key={k}>{marcar(n.text ?? "", n.marks, k + "m")}</span>;
      case "hardBreak": return <br key={k} />;
      case "paragraph": return <p key={k} style={{ margin: "0 0 8px", minHeight: "1em" }}>{desenhar(n.content, k + "-")}</p>;
      case "heading": return <h4 key={k} style={{ margin: "10px 0 6px", fontSize: 16, fontWeight: 700 }}>{desenhar(n.content, k + "-")}</h4>;
      case "bulletList": return <ul key={k} style={{ margin: "0 0 8px", paddingLeft: 22 }}>{desenhar(n.content, k + "-")}</ul>;
      case "orderedList": return <ol key={k} style={{ margin: "0 0 8px", paddingLeft: 22 }}>{desenhar(n.content, k + "-")}</ol>;
      case "listItem": return <li key={k}>{desenhar(n.content, k + "-")}</li>;
      default: return <span key={k}>{desenhar(n.content, k + "-")}</span>;
    }
  });
}

// Texto que vai guardado como uma string só (ex.: instruções do exercício, cifradas no servidor):
// formatado vira um pacote JSON; texto antigo continua texto puro.
const MARCA = '{"rico":1,';
export function empacotarRico(texto: string, doc: NoRico | null): string {
  return doc ? JSON.stringify({ rico: 1, texto, doc }) : texto;
}
export function lerRico(s: string): { texto: string; doc: NoRico | null } {
  if (s.startsWith(MARCA)) {
    try {
      const v = JSON.parse(s) as { texto?: unknown; doc?: NoRico };
      if (typeof v.texto === "string" && v.doc?.type === "doc") return { texto: v.texto, doc: v.doc };
    } catch { /* cai no texto puro */ }
  }
  return { texto: s, doc: null };
}

// Texto antigo (puro) ou novo (com doc formatado).
export default function TextoRico({ texto, doc, style }: { texto: string; doc?: NoRico | null; style?: React.CSSProperties }) {
  if (!doc || doc.type !== "doc") return <p style={{ whiteSpace: "pre-wrap", ...style }}>{texto}</p>;
  return <div className="texto-rico" style={style}>{desenhar(doc.content, "n")}</div>;
}
