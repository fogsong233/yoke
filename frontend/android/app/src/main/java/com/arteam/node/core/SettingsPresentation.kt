package com.arteam.node.core

import com.arteam.node.runtime.CodexCatalog
import com.arteam.node.runtime.CodexSelection
import com.arteam.node.runtime.CodexStatus
import com.arteam.node.runtime.line

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel

// Retain unsaved edits across rotations, but never put credentials into saved instance state.
internal class PairingDraft : ViewModel() {
    private var source: CenterConfig? = null
    var url by mutableStateOf("")
    var id by mutableStateOf("")
    var name by mutableStateOf("")
    var token by mutableStateOf("")
    var editing by mutableStateOf(false)

    fun sync(config: CenterConfig) {
        if (source == config) return
        source = config
        url = config.address?.url ?: RECOMMENDED_CENTER
        id = config.id
        name = config.name
        token = config.token
        editing = !config.configured
    }

    fun wire() = json("url" to url, "name" to name, "id" to id, "token" to token)
}

internal val DevicePermissions.sharingLabel get() = when {
    projection -> UiText.sharing
    projectionPending -> UiText.waiting_for_local_confirmation
    else -> UiText.ready_starts_on_demand
}

internal val CodexStatus.accountLabel get() = when (val account = catalog.account) {
    null -> when {
        login != null -> UiText.signing_in
        checked -> UiText.signed_out
        error != null -> UiText.could_not_read
        else -> UiText.loading
    }
    else -> when (account.type) {
        "chatgpt" -> account.plan?.replaceFirstChar(Char::uppercase)?.let { "ChatGPT · $it" } ?: UiText.chatgpt_subscription
        "apiKey" -> UiText.api_key
        else -> account.type
    }
}

internal fun CodexCatalog.switchTo(name: String?, previous: CodexSelection): CodexSelection {
    val model = selectedModel(CodexSelection(name))
    return CodexSelection(name, previous.effort?.takeIf { model?.efforts?.contains(it) == true })
}

internal fun CodexCatalog.modelLabel(selection: CodexSelection): String {
    val model = selectedModel(selection) ?: return selection.model ?: UiText.use_codex_default
    return when {
        model.name != selection.baseModel -> UiText.auto(model.label)
        selection.model != selection.baseModel -> "${model.label} · 1M"
        else -> model.label
    }
}

internal fun CodexCatalog.changeEffort(selection: CodexSelection, effort: String?) =
    CodexSelection(selection.model?.takeIf { selection.baseModel == selectedModel(selection)?.name }, effort)

internal fun SettingsSnapshot.safeDiagnostic(line: String): String {
    val secrets = listOfNotNull(config.token, codex.login?.code, codex.login?.url, codex.catalog.account?.email)
    return sanitizeDiagnostic(secrets.filter { it.isNotBlank() }.fold(line) { text, secret ->
        text.replace(secret, "[REDACTED]")
    })
}

internal fun SettingsSnapshot.diagnosticLines(): List<String> =
    (listOfNotNull(center.detail, codex.error) + codex.diagnostics)
        .map(::safeDiagnostic)
        .filter(String::isNotBlank)
