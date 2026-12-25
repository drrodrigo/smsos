package br.com.alertasilencioso.data

import br.com.alertasilencioso.core.PhoneNumbers

/**
 * Junta o backup restaurado ao que é deste aparelho. O telefone da pessoa é SEMPRE o que ela acabou
 * de confirmar por SMS, nunca o que veio escrito dentro do backup.
 */
internal fun aplicarBackup(cur: AppState, bk: AppState, telefoneConfirmado: String, prova: String?): AppState =
    cur.copy(
        alwaysContacts = bk.alwaysContacts,
        places = bk.places,
        settings = bk.settings.copy(
            userPhone = PhoneNumbers.normalize(telefoneConfirmado),
            dispositivo = cur.settings.dispositivo,
            tokenPush = cur.settings.tokenPush,
            registroVisto = true,
            registrado = cur.settings.registrado,
            numeroVerificado = true,
            provaDoNumero = prova.orEmpty(),
            onboardingDone = cur.settings.onboardingDone,
        ),
    )
