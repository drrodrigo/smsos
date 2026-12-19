// Rodar: node --experimental-strip-types --test supabase/functions/smsos-alerta/cota.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  avisoDeCotaIndisponivel, destinoDoEnvio, LIMITES_DO_ALERTA, origemDoPedido, podeMandarAlerta, regrasDoAlerta, sha256hex,
} from './cota.ts'

const cab = (h: Record<string, string>) => ({ get: (n: string) => h[n] ?? null })

test('origem: Cloudflare primeiro, depois x-real-ip, depois o 1º da lista', () => {
  assert.equal(origemDoPedido(cab({ 'cf-connecting-ip': '1.1.1.1', 'x-forwarded-for': '3.3.3.3' })), '1.1.1.1')
  assert.equal(origemDoPedido(cab({ 'x-real-ip': '2.2.2.2', 'x-forwarded-for': '3.3.3.3' })), '2.2.2.2')
  assert.equal(origemDoPedido(cab({ 'x-forwarded-for': '3.3.3.3, 4.4.4.4' })), '3.3.3.3')
  assert.equal(origemDoPedido(cab({})), 'sem-origem')
})

test('destino: o mesmo número com ou sem 55 e máscara conta junto', async () => {
  assert.equal(destinoDoEnvio('(31) 99999-8888'), '5531999998888')
  assert.equal(destinoDoEnvio('5531999998888'), '5531999998888')
  const a = await regrasDoAlerta('31999998888', '1.1.1.1')
  const b = await regrasDoAlerta('+55 (31) 99999-8888', '9.9.9.9')
  assert.equal(a[0].chave, b[0].chave)
  assert.notEqual(a[2].chave, b[2].chave)
})

test('regras: 2 por número e 2 por origem, sem guardar telefone nem endereço', async () => {
  const r = await regrasDoAlerta('31999998888', '1.1.1.1')
  assert.equal(r.length, 4)
  for (const x of r) {
    assert.match(x.chave, /^[0-9a-f]{64}$/)
    assert.ok(x.janela >= 1 && x.janela <= 86400)
  }
  assert.equal(r[0].chave, await sha256hex('alerta|destino|5531999998888'))
  assert.equal(r[2].chave, await sha256hex('alerta|origem|1.1.1.1'))
})

test('limites: cabem os primeiros alertas de verdade', () => {
  const [destHora, destDia] = LIMITES_DO_ALERTA.destino
  const [orig10, origDia] = LIMITES_DO_ALERTA.origem
  // Pior caso de UM alerta para um guardião: 1 alerta + 10 atualizações + 1 "tudo bem" = 12.
  assert.ok(destHora.maximo >= 2 * 12 && destHora.janela === 3600)
  assert.ok(destDia.maximo >= 4 * 12 && destDia.janela === 86400)
  // Um alerta real vai para até ~20 contatos (10 fixos + os dos lugares): cabe com folga.
  assert.ok(orig10.maximo >= 5 * 20 && orig10.janela === 600)
  assert.ok(origDia.maximo >= orig10.maximo && origDia.janela === 86400)
})

// O DEFEITO de antes: nada, além do teto geral do banco, segurava o gasto com a chave pública.
test('cota: um "não" claro do banco segura aquele SMS — era o defeito', () => {
  assert.deepEqual(podeMandarAlerta({ ok: false, erro: 'limite', regra: 'destino_hora' }, null), { pode: false, regra: 'destino_hora' })
  assert.deepEqual(podeMandarAlerta({ ok: false, erro: 'limite' }, null), { pode: false, regra: 'limite' })
  assert.deepEqual(podeMandarAlerta({ ok: true }, null), { pode: true })
})

test('cota: sem resposta do banco, o SOS SAI (falha aberta)', () => {
  assert.deepEqual(podeMandarAlerta(null, { message: 'function does not exist' }), { pode: true, regra: 'cota_indisponivel' })
  assert.deepEqual(podeMandarAlerta(null, null), { pode: true })
  assert.deepEqual(podeMandarAlerta({ ok: false, erro: 'regras_invalidas' }, null), { pode: true })
})

test('cota: sem resposta, uma linha de ALERTA por pedido (com marca), e o envio segue', () => {
  const linhas: string[] = []
  const avisar = avisoDeCotaIndisponivel((l) => linhas.push(l))
  const erro = { message: 'function public.guardioes_sms_cota(jsonb, integer) does not exist', code: '42883' }
  for (let i = 0; i < 3; i++) {
    const d = podeMandarAlerta(null, erro)
    assert.equal(d.pode, true)
    if (d.regra === 'cota_indisponivel') avisar(erro)
  }
  assert.equal(linhas.length, 1)
  assert.match(linhas[0], /^\[smsos-alerta\] ALERTA cota indisponível: /)
  assert.match(linhas[0], /does not exist \(42883\)$/)
  // outro pedido, outro aviso
  const linhas2: string[] = []
  const avisar2 = avisoDeCotaIndisponivel((l) => linhas2.push(l))
  avisar2(new Error('fora do ar'))
  assert.deepEqual(linhas2, ['[smsos-alerta] ALERTA cota indisponível: fora do ar'])
})

test('cota: o aviso vai para o console.error (não para o warn)', () => {
  const original = console.error
  const vistas: unknown[] = []
  console.error = (...a: unknown[]) => { vistas.push(a.join(' ')) }
  try {
    avisoDeCotaIndisponivel()({ message: 'x' })
  } finally {
    console.error = original
  }
  assert.deepEqual(vistas, ['[smsos-alerta] ALERTA cota indisponível: x'])
})

test('index.ts usa o aviso alto, uma vez por pedido', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  assert.match(src, /const avisarCota = avisoDeCotaIndisponivel\(\)\n  for \(const e of lista\)/)
  assert.match(src, /if \(decisao\.regra === 'cota_indisponivel'\) avisarCota\(cota\.error\)/)
  assert.doesNotMatch(src, /console\.warn/)
})
