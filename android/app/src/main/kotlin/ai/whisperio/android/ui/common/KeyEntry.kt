package ai.whisperio.android.ui.common

import ai.whisperio.android.R
import ai.whisperio.android.settings.KeyUi
import ai.whisperio.core.BaseUrlError
import ai.whisperio.core.ProviderId
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp

/** [provider] matters for the user's own server, which is not "the provider". */
@Composable
fun keyUiText(ui: KeyUi, provider: ProviderId? = null): String? = when (ui) {
    KeyUi.Idle, KeyUi.Validating -> null
    is KeyUi.Valid -> stringResource(
        when {
            !ui.answered -> R.string.server_saved_offline
            !ui.checked -> R.string.server_unchecked
            ui.serverOnly -> R.string.server_valid
            else -> R.string.key_valid
        },
    ) + if (ui.keyDropped) " " + stringResource(R.string.server_key_dropped) else ""
    KeyUi.Invalid -> stringResource(if (provider == ProviderId.SELFHOSTED) R.string.server_key_invalid else R.string.key_invalid)
    KeyUi.Missing -> stringResource(R.string.key_lost)
    KeyUi.BadCharacters -> stringResource(R.string.key_bad_characters)
    // The technical details stay out: they are in English and tell the user nothing to do.
    is KeyUi.Network -> stringResource(R.string.key_network)
    is KeyUi.Unexpected -> stringResource(
        when {
            ui.status == 429 -> R.string.error_too_many_requests
            ui.status == 408 || ui.status >= 500 -> R.string.error_server_down
            else -> R.string.key_unexpected
        },
    )
    is KeyUi.InvalidUrl -> stringResource(
        if (BaseUrlError.isInsecureHttp(ui.message)) R.string.key_url_insecure else R.string.key_invalid_url,
    )
}

/** Paste field + "Check and save" for one provider; used by onboarding and the settings key dialog. */
@Composable
fun KeyEntry(
    provider: ProviderId,
    key: String,
    baseUrl: String,
    ui: KeyUi,
    onKeyChange: (String) -> Unit,
    onBaseUrlChange: (String) -> Unit,
    onSubmit: () -> Unit,
    onSaveAnyway: () -> Unit,
    modifier: Modifier = Modifier,
) {
    // The user's own server may only be switched off, so not reaching it must not stop the setup.
    val offline = provider == ProviderId.SELFHOSTED && ui is KeyUi.Network
    val message = if (offline) stringResource(R.string.server_offline) else keyUiText(ui, provider)
    val isError = ui is KeyUi.Invalid || ui is KeyUi.Network || ui is KeyUi.Unexpected || ui is KeyUi.InvalidUrl ||
        ui is KeyUi.BadCharacters
    Column(modifier, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedTextField(
            value = key,
            onValueChange = onKeyChange,
            label = {
                Text(
                    if (provider == ProviderId.SELFHOSTED) stringResource(R.string.key_field_optional)
                    else stringResource(R.string.key_field, providerLabel(provider)),
                )
            },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            isError = isError && !offline && ui !is KeyUi.InvalidUrl,
            modifier = Modifier.fillMaxWidth(),
        )
        if (provider == ProviderId.SELFHOSTED || provider == ProviderId.OPENAI) {
            OutlinedTextField(
                value = baseUrl,
                onValueChange = onBaseUrlChange,
                label = {
                    Text(
                        if (provider == ProviderId.SELFHOSTED) stringResource(R.string.url_selfhosted)
                        else stringResource(R.string.url_openai_custom),
                    )
                },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                isError = offline || ui is KeyUi.InvalidUrl,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (message != null) {
            Text(
                message,
                style = MaterialTheme.typography.bodyMedium,
                color = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                modifier = Modifier.liveStatus(),
            )
        }
        Button(
            onClick = onSubmit,
            enabled = ui != KeyUi.Validating && (key.isNotBlank() || provider == ProviderId.SELFHOSTED),
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        ) {
            Text(if (ui == KeyUi.Validating) stringResource(R.string.key_checking) else stringResource(R.string.key_check_save))
        }
        if (offline) {
            OutlinedButton(onClick = onSaveAnyway, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                Text(stringResource(R.string.server_save_anyway))
            }
        }
    }
}
