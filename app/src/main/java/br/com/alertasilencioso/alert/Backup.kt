package br.com.alertasilencioso.alert

import android.util.Log
import br.com.alertasilencioso.BuildConfig
import br.com.alertasilencioso.core.PhoneNumbers
import br.com.alertasilencioso.data.Repository
import br.com.alertasilencioso.data.StateJson
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Backup da CONFIGURAÇÃO (guardiões, lugares, ajustes) na nuvem, pela conta = telefone.
 * O HISTÓRICO não entra (fica só no aparelho). Restaurar exige o código OTP (prova de posse do número).
 *
 * 19/12/2026 (P1 da OS 268): SALVAR também exige a prova do número (Settings.provaDoNumero), que o
 * servidor entrega quando o código confere. Sem ela, nem tenta. O "tem" saiu: o servidor não diz mais,
 * a quem não provou o número, se ele tem conta; a restauração vai direto para o código.
 */
object Backup {
    private const val TAG = "Backup"
    private const val TIMEOUT_MS = 15_000
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    data class Restauracao(val ok: Boolean, val erro: String?, val dados: String?, val prova: String?)

    fun configurado(): Boolean = BuildConfig.GATEWAY_URL.isNotBlank() && BuildConfig.GATEWAY_KEY.isNotBlank()

    private fun url(): String = BuildConfig.GATEWAY_URL.substringBeforeLast('/') + "/guardioes-backup"

    /** Resposta crua do servidor: o código HTTP e o texto (null = sem conexão). */
    private data class Resposta(val codigo: Int, val texto: String)

    /** O servidor recusou a prova guardada (falta ou venceu): 401 com erro "sem_prova". */
    internal fun provaRecusada(codigo: Int, texto: String?): Boolean =
        codigo == 401 && texto.orEmpty().replace(" ", "").contains("\"erro\":\"sem_prova\"")

    private fun post(corpo: JSONObject): String? {
        val r = postComCodigo(corpo) ?: return null
        return if (r.codigo in 200..299) r.texto else null
    }

    private fun postComCodigo(corpo: JSONObject): Resposta? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(url()).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("x-smsos-app", BuildConfig.GATEWAY_KEY)
            }
            conn.outputStream.use { it.write(corpo.toString().toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            val txt = (if (code in 200..299) conn.inputStream else conn.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (code !in 200..299) Log.w(TAG, "erro $code: $txt")
            Resposta(code, txt)
        } catch (e: Exception) {
            Log.w(TAG, "falha", e); null
        } finally {
            conn?.disconnect()
        }
    }

    /** Salva o backup da config (sem o histórico) em background. Chame ao sair do app. */
    fun salvarEmBackground() {
        val s = Repository.state.value.settings
        if (!configurado() || s.userPhone.isBlank() || s.provaDoNumero.isBlank()) return
        scope.launch { salvar() }
    }

    private fun salvar(): Boolean {
        val state = Repository.state.value
        val s = state.settings
        if (s.userPhone.isBlank() || s.provaDoNumero.isBlank()) return false
        // Tira o histórico, o alerta ativo e a prova do backup — só vai a configuração.
        val dados = StateJson.encode(
            state.copy(history = emptyList(), activeAlert = null, settings = s.copy(provaDoNumero = "")),
        )
        val resumo = "${state.alwaysContacts.size} guardião(ões), ${state.places.size} lugar(es)"
        val corpo = JSONObject()
            .put("acao", "salvar")
            .put("telefone", PhoneNumbers.normalize(s.userPhone))
            .put("prova", s.provaDoNumero)
            .put("resumo", resumo)
            .put("dados", JSONObject(dados))
        val r = postComCodigo(corpo) ?: return false
        if (provaRecusada(r.codigo, r.texto)) {
            // Limpa a prova guardada: os Ajustes voltam a mostrar "Confirmar seu número".
            // Só se ainda for a mesma (uma prova nova, recebida nesse meio tempo, fica).
            val enviada = s.provaDoNumero
            runCatching {
                Repository.updateSettings { if (it.provaDoNumero == enviada) it.copy(provaDoNumero = "") else it }
            }.onFailure { Log.w(TAG, "nao limpou a prova", it) }
            return false
        }
        if (r.codigo !in 200..299) return false
        return runCatching { JSONObject(r.texto).optBoolean("ok", false) }.getOrDefault(false)
    }

    /** Restaura: devolve os dados (JSON) se o código OTP conferir. */
    suspend fun restaurar(telefone: String, codigo: String): Restauracao = withContext(Dispatchers.IO) {
        if (!configurado()) return@withContext Restauracao(false, "sem_conexao", null, null)
        val txt = post(
            JSONObject().put("acao", "restaurar")
                .put("telefone", PhoneNumbers.normalize(telefone))
                .put("codigo", codigo.trim()),
        ) ?: return@withContext Restauracao(false, "sem_conexao", null, null)
        val o = runCatching { JSONObject(txt) }.getOrNull() ?: return@withContext Restauracao(false, "falhou", null, null)
        val dados = if (o.isNull("dados")) null else o.optJSONObject("dados")?.toString()
        val prova = if (o.isNull("prova")) null else o.optString("prova").ifBlank { null }
        Restauracao(o.optBoolean("ok", false), o.optString("erro").ifBlank { null }, dados, prova)
    }
}
