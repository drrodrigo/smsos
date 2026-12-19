// smsos-alerta — a porta do app SMSOS para o disparo de SMS.
//
// O celular NUNCA fala direto com a bipe-sms nem segura a credencial do SMS Market.
// Esta função (no BipeChat) recebe o alerta do app, confere a chave do app (por HASH),
// e manda cada SMS pela bipe-sms usando a service role, como projeto "smsos".
// Os limites do projeto "smsos" (sms.limites) protegem o pacote mesmo se a chave vazar.
//
// 19/12/2026 (P1 da OS 268): a chave do app é pública (viaja no aplicativo). Antes de CADA SMS passa
// agora pela cota (cota.ts): por número que recebe e por origem. Passou do limite: aquele número volta
// com erro 'limite' e os outros seguem. Se a cota não responder, o SMS sai (o SOS nunca para por ela).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { avisoDeCotaIndisponivel, origemDoPedido, podeMandarAlerta, regrasDoAlerta } from './cota.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const BIPE_SMS_URL = `${SUPABASE_URL}/functions/v1/bipe-sms`

// Só o HASH (sha256) da chave mora aqui. A chave em si vive dentro do app.
// Chaves aceitas: Android (br.com.guardioessos) e iPhone (br.com.guardioessos).
const APP_KEY_HASHES = [
  '2307d2a6e56b1f1003660cfe233737bf01d1027a8130481c19b2417e7ebb7ec1', // Android
  'e3004feb3be97c3f3e92cdc0b93096198efb9fb92156696a64b76173925e5b32', // iPhone
]
const MAX_POR_CHAMADA = 15

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-smsos-app',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

async function sha256hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// O banco espera o número com DDI 55 (55 + DDD + numero). O app manda no formato
// nacional (11 dígitos, DDD + 9 + numero); aqui a gente acrescenta o 55 quando falta.
function normalizarTelefone(raw: string): string {
  const d = String(raw ?? '').replace(/\D/g, '')
  if (d.length === 10 || d.length === 11) return '55' + d // nacional -> com DDI
  return d // 12/13 já vem com 55; outros deixam o banco validar
}

async function mandarUm(telefone: string, texto: string) {
  const numero = normalizarTelefone(telefone)
  try {
    const r = await fetch(BIPE_SMS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SERVICE_ROLE}` },
      body: JSON.stringify({ projeto: 'smsos', finalidade: 'alerta', telefone: numero, texto }),
    })
    const corpo = await r.json().catch(() => ({}))
    return { telefone, ok: r.ok && corpo?.ok === true, status: r.status, resposta: corpo }
  } catch (err) {
    return { telefone, ok: false, erro: String(err) }
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ erro: 'metodo_nao_permitido' }, 405)

  const chave = req.headers.get('x-smsos-app') ?? ''
  if (!chave || !APP_KEY_HASHES.includes(await sha256hex(chave))) return json({ erro: 'nao_autorizado' }, 401)

  const corpo = await req.json().catch(() => ({}))
  const lista = Array.isArray(corpo.envios)
    ? corpo.envios
    : (corpo.telefone ? [{ telefone: corpo.telefone, texto: corpo.texto }] : [])
  if (lista.length === 0) return json({ erro: 'sem_envios' }, 400)
  if (lista.length > MAX_POR_CHAMADA) return json({ erro: 'muitos_envios', max: MAX_POR_CHAMADA }, 400)

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE)
  const origem = origemDoPedido(req.headers)
  const resultados: unknown[] = []
  const avisarCota = avisoDeCotaIndisponivel()
  for (const e of lista) {
    if (!e?.telefone || !e?.texto) {
      resultados.push({ telefone: e?.telefone ?? null, ok: false, erro: 'dados_incompletos' })
      continue
    }
    let cota: { data: unknown; error: unknown }
    try {
      cota = await supabase.rpc('guardioes_sms_cota', {
        p_regras: await regrasDoAlerta(String(e.telefone), origem), p_quantidade: 1,
      })
    } catch (err) {
      cota = { data: null, error: err }
    }
    const decisao = podeMandarAlerta(cota.data, cota.error)
    if (decisao.regra === 'cota_indisponivel') avisarCota(cota.error)
    if (!decisao.pode) {
      resultados.push({ telefone: e.telefone, ok: false, erro: 'limite', regra: decisao.regra })
      continue
    }
    resultados.push(await mandarUm(String(e.telefone), String(e.texto)))
  }
  const enviados = resultados.filter((r: any) => r.ok).length
  return json({ ok: enviados > 0, enviados, total: lista.length, resultados }, enviados > 0 ? 200 : 502)
})
