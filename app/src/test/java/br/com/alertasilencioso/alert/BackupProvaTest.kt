package br.com.alertasilencioso.alert

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Quando o servidor recusa a prova guardada, o app limpa e pede o código de novo. */
class BackupProvaTest {
    @Test
    fun recusaDaProva_soCom401ESemProva() {
        assertTrue(Backup.provaRecusada(401, """{"ok":false,"erro":"sem_prova"}"""))
        assertTrue(Backup.provaRecusada(401, """{ "ok": false, "erro": "sem_prova" }"""))
        assertFalse(Backup.provaRecusada(200, """{"ok":true}"""))
        assertFalse(Backup.provaRecusada(401, """{"erro":"nao_autorizado"}"""))
        assertFalse(Backup.provaRecusada(503, """{"ok":false,"erro":"nao_configurado"}"""))
        assertFalse(Backup.provaRecusada(400, """{"ok":false,"erro":"sem_prova"}"""))
        assertFalse(Backup.provaRecusada(401, null))
    }
}
