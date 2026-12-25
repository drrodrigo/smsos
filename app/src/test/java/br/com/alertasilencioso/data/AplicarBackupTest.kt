package br.com.alertasilencioso.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Ao restaurar, o telefone da conta é o confirmado por SMS, não o que veio no backup. */
class AplicarBackupTest {
    @Test
    fun telefoneEOConfirmado_naoODoBackup() {
        val aqui = AppState(settings = Settings(dispositivo = "este"))
        val bk = AppState(settings = Settings(userPhone = "31911112222", dispositivo = "outro"))
        val r = aplicarBackup(aqui, bk, "(31) 99999-8888", "recibo")
        assertEquals("31999998888", r.settings.userPhone)
        assertTrue(r.settings.numeroVerificado)
        assertEquals("recibo", r.settings.provaDoNumero)
        assertEquals("este", r.settings.dispositivo)
    }
}
