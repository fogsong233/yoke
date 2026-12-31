package fogsong.yoke.ui.screens.surface

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.core.UiText

private val navigationKeys = listOf(
    SurfaceKey("Escape", "Esc"), SurfaceKey("Tab"), SurfaceKey("ArrowLeft", "←"),
    SurfaceKey("ArrowUp", "↑"), SurfaceKey("ArrowDown", "↓"), SurfaceKey("ArrowRight", "→"),
    SurfaceKey("Backspace", "⌫"), SurfaceKey("Delete", "Del"), SurfaceKey("Enter", "↵"),
    SurfaceKey(" ", "Space", "Space"), SurfaceKey("Home"), SurfaceKey("End"),
    SurfaceKey("PageUp", "PgUp"), SurfaceKey("PageDown", "PgDn"),
)

private val functionKeys = (1..12).map { SurfaceKey("F$it") }

@Composable
internal fun CommandKey(label: String, active: Boolean = false, onClick: () -> Unit) {
    Box(
        Modifier.clip(RoundedCornerShape(7.dp))
            .background(if (active) Color.White else Color.White.copy(alpha = .095f))
            .semantics { selected = active }
            .clickable(role = Role.Button, onClick = onClick)
            .widthIn(min = 38.dp).heightIn(min = 38.dp).padding(horizontal = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = if (active) Color.Black else Color.White, fontSize = 13.sp, maxLines = 1)
    }
}

@Composable
internal fun KeyRow(content: @Composable RowScope.() -> Unit) {
    Row(
        modifier = Modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
internal fun RemoteKeyboard(target: String, input: SurfaceInput) {
    var modifiers by remember { mutableStateOf(setOf<SurfaceModifier>()) }
    var draft by remember { mutableStateOf("") }
    var address by remember { mutableStateOf("") }
    var navigate by remember { mutableStateOf(false) }
    fun send() {
        if (navigate) {
            if (input.navigate(address)) address = ""
        } else if (input.text(draft)) draft = ""
    }
    fun press(key: SurfaceKey) {
        if (input.key(key, modifiers)) modifiers = emptySet()
    }

    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
            if (target == "browser") {
                CommandKey(UiText.remote_address, navigate) { navigate = !navigate }
            }
            val text = if (navigate) address else draft
            BasicTextField(
                value = text,
                onValueChange = {
                    if (navigate) address = it else draft = it
                },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = if (navigate) ImeAction.Go else ImeAction.Send),
                keyboardActions = KeyboardActions(onGo = { send() }, onSend = { send() }),
                textStyle = TextStyle(color = Color.White, fontSize = 15.sp),
                cursorBrush = SolidColor(Color.White),
                modifier = Modifier.weight(1f)
                    .background(Color.White.copy(alpha = .1f), RoundedCornerShape(7.dp)).padding(10.dp),
                decorationBox = { field ->
                    Box {
                        if (text.isEmpty()) Text(if (navigate) "https://" else UiText.send_text,
                            color = Color.LightGray, fontSize = 14.sp, maxLines = 1)
                        field()
                    }
                },
            )
            CommandKey(if (navigate) UiText.go else UiText.send) { send() }
        }
        if (if (navigate) remoteAddress(address).length > MAX_REMOTE_URL else draft.length > MAX_REMOTE_TEXT) {
            Text(UiText.remote_input_too_long, color = Color.White, fontSize = 12.sp)
        }
        KeyRow {
            CommandKey(UiText.back) { input.nav(SurfaceNav.BACK) }
            CommandKey(UiText.home_label) { input.nav(SurfaceNav.HOME) }
            if (target == "browser") {
                CommandKey(UiText.remote_forward) { input.nav(SurfaceNav.FORWARD) }
                CommandKey(UiText.refresh) { input.nav(SurfaceNav.RELOAD) }
            } else if (target != "desktop") {
                CommandKey(UiText.remote_recents) { input.nav(SurfaceNav.RECENTS) }
            }
            if (target == "desktop" || target == "browser") {
                for (letter in "CVZXA") CommandKey("Ctrl+$letter") {
                    if (input.key(SurfaceKey(letter.lowercase(), code = "Key$letter"), setOf(SurfaceModifier.CTRL))) {
                        modifiers = emptySet()
                    }
                }
            }
        }
        if (target == "desktop" || target == "browser") {
            KeyRow {
                SurfaceModifier.entries.forEach { item ->
                    CommandKey(item.label, item in modifiers) {
                        modifiers = if (item in modifiers) modifiers - item else modifiers + item
                    }
                }
                functionKeys.forEach { key -> CommandKey(key.label) { press(key) } }
            }
            KeyRow { navigationKeys.forEach { key -> CommandKey(key.label) { press(key) } } }
            if (modifiers.isNotEmpty()) {
                KeyRow {
                    for (letter in "QWERTYUIOPASDFGHJKLZXCVBNM0123456789") {
                        CommandKey(letter.toString()) {
                            val name = if (SurfaceModifier.SHIFT in modifiers) letter.toString() else letter.lowercase()
                            press(SurfaceKey(name, code = if (letter.isDigit()) "Digit$letter" else "Key$letter"))
                        }
                    }
                }
            }
        }
    }
}
