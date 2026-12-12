-- 027 · Vários horários fixos por paciente (até 5), cada um com vigência própria.
-- Ex.: começa às sextas; depois de um tempo ganha também as terças, a partir de uma data.
-- Cada horário gera as próprias sessões e tem a própria série semanal no Google (mesma sala do Meet).
CREATE TABLE public.horarios_fixos (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  paciente_id      UUID        NOT NULL REFERENCES public.pacientes (id) ON DELETE CASCADE,
  dia              SMALLINT    NOT NULL CHECK (dia BETWEEN 0 AND 6),
  hora             TIME        NOT NULL,
  desde            DATE        NOT NULL,
  ate              DATE,       -- último dia em que vale (inclusive); vazio = sem fim
  google_evento_id TEXT,
  criado_em        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT horarios_fixos_periodo CHECK (ate IS NULL OR ate >= desde)
);
CREATE INDEX horarios_fixos_pac ON public.horarios_fixos (paciente_id, desde);
CREATE INDEX horarios_fixos_dia ON public.horarios_fixos (dia);
ALTER TABLE public.horarios_fixos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.horarios_fixos FROM anon;
CREATE POLICY admin_horarios_fixos ON public.horarios_fixos FOR ALL TO authenticated USING (privado.eh_admin()) WITH CHECK (privado.eh_admin());

-- O horário de hoje de cada paciente vira o primeiro da lista, com a mesma série do Google.
INSERT INTO public.horarios_fixos (paciente_id, dia, hora, desde, google_evento_id)
SELECT id, fixo_dia, fixo_hora, desde, google_evento_id
FROM public.pacientes
WHERE fixo_dia IS NOT NULL AND fixo_hora IS NOT NULL;

-- As colunas antigas (fixo_dia, fixo_hora, google_evento_id em pacientes) ficam só como histórico:
-- o painel passa a usar apenas a tabela de horários.
COMMENT ON COLUMN public.pacientes.fixo_dia IS 'Obsoleto desde a 027: use horarios_fixos.';
COMMENT ON COLUMN public.pacientes.fixo_hora IS 'Obsoleto desde a 027: use horarios_fixos.';
COMMENT ON COLUMN public.pacientes.google_evento_id IS 'Obsoleto desde a 027: a série fica em horarios_fixos.google_evento_id.';
