-- A COTA DE SMS do GuardiõesSOS (19/12/2026, P1 da OS 268). NÃO APLICADA: pede a palavra do Rodrigo.
--
-- Por quê: a chave do app (x-smsos-app) viaja dentro do aplicativo, então é pública. Com ela, qualquer
-- um pedia códigos (guardioes-otp) e alertas (smsos-alerta, até 15 SMS por chamada) sem fim, para
-- qualquer número. O único freio era o teto geral do projeto "smsos" em sms.limites.
--
-- O que entra: uma conta por chave, numa janela de tempo. As funções mandam as regras prontas
-- (cota.ts de cada uma: o resumo sha256 do número ou da origem, a janela em segundos e o máximo):
--   guardioes-otp:  por número 1/min, 3/hora, 6/dia; por origem 10/hora, 30/dia  (falha FECHADA)
--   smsos-alerta:   por número 30/hora, 60/dia; por origem 120/10 min, 400/dia   (falha ABERTA: o SOS
--                   sai mesmo se esta conta não responder)
--
-- Onde mora: ao lado das outras do GuardiõesSOS (supabase/sql/ do drrodrigo/smsos, ramo
-- feat/captura-sos). As primeiras (guardioes_otp, guardioes_backup, 04/11) foram aplicadas direto no
-- banco e não têm arquivo em repositório nenhum; esta não depende delas.
--
-- Cuidados do banco (CLAUDE.md do Soluções): a conta nunca segura conexão (lock_timeout 2 s,
-- statement_timeout 5 s); a faxina é da própria função, só das chaves da chamada (sem relógio novo
-- no pg_cron). Telefone e endereço NÃO são guardados: só o resumo.
--
-- Para desfazer: drop function public.guardioes_sms_cota(jsonb, integer); drop table guardioes.sms_cota;
-- (as funções antigas não usam nada daqui; as novas: o alerta segue sem cota, o código para).

create table if not exists guardioes.sms_cota (
  id bigint generated always as identity primary key,
  chave text not null check (chave ~ '^[0-9a-f]{64}$'),
  quantidade integer not null default 1 check (quantidade between 1 and 100),
  criado_em timestamptz not null default now()
);

create index if not exists sms_cota_chave_criado_em on guardioes.sms_cota (chave, criado_em);

alter table guardioes.sms_cota enable row level security;
revoke all on table guardioes.sms_cota from public, anon, authenticated;

create or replace function public.guardioes_sms_cota(p_regras jsonb, p_quantidade integer default 1)
returns jsonb
language plpgsql
security definer
set search_path to 'guardioes', 'pg_temp'
set lock_timeout to '2s'
set statement_timeout to '5s'
as $$
declare
  r jsonb;
  v_chave text;
  v_usado bigint;
begin
  if p_regras is null or jsonb_typeof(p_regras) <> 'array'
     or jsonb_array_length(p_regras) not between 1 and 10
     or p_quantidade is null or p_quantidade not between 1 and 100 then
    return jsonb_build_object('ok', false, 'erro', 'regras_invalidas');
  end if;

  for r in select value from jsonb_array_elements(p_regras) loop
    if jsonb_typeof(r) <> 'object'
       or coalesce(r->>'chave', '') !~ '^[0-9a-f]{64}$'
       or coalesce(r->>'janela', '') !~ '^[0-9]{1,5}$'
       or coalesce(r->>'maximo', '') !~ '^[0-9]{1,6}$' then
      return jsonb_build_object('ok', false, 'erro', 'regras_invalidas');
    end if;
    if (r->>'janela')::integer not between 1 and 86400 or (r->>'maximo')::integer < 1 then
      return jsonb_build_object('ok', false, 'erro', 'regras_invalidas');
    end if;
  end loop;

  -- Uma fila por chave: duas chamadas ao mesmo tempo não passam juntas do teto. Ordem fixa: sem impasse.
  for v_chave in select distinct value->>'chave' from jsonb_array_elements(p_regras) order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('guardioes_sms_cota:' || v_chave, 0));
  end loop;

  for r in select value from jsonb_array_elements(p_regras) loop
    select coalesce(sum(c.quantidade), 0) into v_usado
      from guardioes.sms_cota c
     where c.chave = r->>'chave'
       and c.criado_em > now() - make_interval(secs => (r->>'janela')::integer);
    if v_usado + p_quantidade > (r->>'maximo')::integer then
      -- Recusado não conta: quem passou do limite não empurra a própria janela para frente.
      return jsonb_build_object('ok', false, 'erro', 'limite',
        'regra', left(coalesce(r->>'nome', ''), 40), 'janela', (r->>'janela')::integer);
    end if;
  end loop;

  insert into guardioes.sms_cota (chave, quantidade)
  select distinct value->>'chave', p_quantidade from jsonb_array_elements(p_regras);

  -- Faxina: a maior janela é 1 dia; o que passou disso não conta mais para nada.
  delete from guardioes.sms_cota c
   where c.chave in (select distinct value->>'chave' from jsonb_array_elements(p_regras))
     and c.criado_em < now() - interval '25 hours';

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.guardioes_sms_cota(jsonb, integer) from public, anon, authenticated;
grant execute on function public.guardioes_sms_cota(jsonb, integer) to service_role;
