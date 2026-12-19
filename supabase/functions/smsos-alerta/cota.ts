// A cota do alerta por SMS (19/12/2026, P1 da OS 268). Regras puras: dá para testar no Node.
//
// O problema: a chave do app viaja dentro do aplicativo (é pública). Com ela, qualquer um mandava até
// 15 SMS pagos por chamada, sem fim, para qualquer número, com qualquer texto. O único freio era o teto
// geral do projeto "smsos" no banco (sms.limites).
//
// Agora, ANTES de cada SMS, duas contas (public.guardioes_sms_cota, tabela guardioes.sms_cota):
//
//   POR NÚMERO QUE RECEBE: 30 por hora e 60 por dia.
//     O pior caso real de UM alerta para um guardião é 12 SMS em ~12 minutos (o alerta, até 10
//     atualizações de localização no intervalo mínimo de 1 minuto, e o "está tudo bem"). 30/hora cabe
//     2 alertas inteiros nesse pior caso; o normal (1 atualização) é 3 por alerta.
//   POR ORIGEM (o endereço de internet de quem chama): 120 a cada 10 minutos e 400 por dia.
//     Um alerta real vai para no máximo uns 20 contatos (10 fixos + os dos lugares). Os 120 cabem o
//     1º alerta inteiro com folga, mesmo se outras pessoas da mesma operadora (que dividem o endereço)
//     acionarem na mesma hora.
//
// REGRA DE OURO: o SOS nunca para por causa da cota. Se a conta não responder (banco fora, migração não
// aplicada), o SMS SAI assim mesmo (falha aberta) e o teto geral do sms.limites segue valendo.
// Quem passou do limite recebe `erro: 'limite'` naquele número; os outros números seguem.
//
// O telefone e o endereço NÃO são guardados: a chave da conta é um resumo (sha256) de cada um.

export type Regra = { nome: string; chave: string; janela: number; maximo: number }

export const LIMITES_DO_ALERTA = Object.freeze({
  destino: [
    { nome: 'destino_hora', janela: 3600, maximo: 30 },
    { nome: 'destino_dia', janela: 86400, maximo: 60 },
  ],
  origem: [
    { nome: 'origem_10min', janela: 600, maximo: 120 },
    { nome: 'origem_dia', janela: 86400, maximo: 400 },
  ],
})

export async function sha256hex(s: string): Promise<string> {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
}

type CabecalhosLegiveis = { get(nome: string): string | null }

/**
 * De onde veio o pedido. Primeiro o cabeçalho que a Cloudflare escreve (o aparelho não consegue
 * trocar), depois o do servidor, por último o primeiro endereço da lista. Sem nada: uma origem só.
 */
export function origemDoPedido(h: CabecalhosLegiveis): string {
  const cf = (h.get('cf-connecting-ip') ?? '').trim()
  if (cf) return cf
  const real = (h.get('x-real-ip') ?? '').trim()
  if (real) return real
  const lista = (h.get('x-forwarded-for') ?? '').split(',')[0]?.trim() ?? ''
  return lista || 'sem-origem'
}

/** O número que recebe, só dígitos e com o 55 (o mesmo que vai para a bipe-sms). */
export function destinoDoEnvio(telefone: string): string {
  const d = String(telefone ?? '').replace(/\D/g, '')
  return d.length === 10 || d.length === 11 ? '55' + d : d
}

/** As regras de UM SMS para `destino`, vindo de `origem`. */
export async function regrasDoAlerta(destino: string, origem: string): Promise<Regra[]> {
  const numero = await sha256hex('alerta|destino|' + destinoDoEnvio(destino))
  const deOnde = await sha256hex('alerta|origem|' + origem)
  return [
    ...LIMITES_DO_ALERTA.destino.map((l) => ({ ...l, chave: numero })),
    ...LIMITES_DO_ALERTA.origem.map((l) => ({ ...l, chave: deOnde })),
  ]
}

/**
 * Lê a resposta da conta. Só um "não" CLARO do banco segura o SMS. Erro, resposta vazia ou estranha
 * = pode mandar (falha aberta: o socorro não para por defeito da cota).
 */
export function podeMandarAlerta(data: unknown, error: unknown): { pode: boolean; regra?: string } {
  if (error) return { pode: true, regra: 'cota_indisponivel' }
  const r = (data ?? {}) as Record<string, unknown>
  if (r.ok === false && r.erro === 'limite') {
    return { pode: false, regra: typeof r.regra === 'string' ? r.regra : 'limite' }
  }
  return { pode: true }
}

/** Texto curto do erro da conta (sem telefone nem endereço). */
function motivoDoErro(error: unknown): string {
  const e = error as { message?: unknown; code?: unknown } | null
  const msg = typeof e?.message === 'string' ? e.message : String(error ?? 'sem detalhe')
  const cod = typeof e?.code === 'string' ? ` (${e.code})` : ''
  return (msg + cod).slice(0, 300)
}

/**
 * Aviso alto quando a conta não responde: uma linha por pedido, com marca fácil de achar nos
 * registros. O envio segue normalmente.
 */
export function avisoDeCotaIndisponivel(escrever: (linha: string) => void = console.error) {
  let avisado = false
  return (error: unknown) => {
    if (avisado) return
    avisado = true
    escrever(`[smsos-alerta] ALERTA cota indisponível: ${motivoDoErro(error)}`)
  }
}
