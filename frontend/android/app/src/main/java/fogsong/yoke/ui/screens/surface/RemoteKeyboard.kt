package fogsong.yoke.ui.screens.surface

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.core.UiText

private val KeyboardSurfaceBg = Color(0xEC181B22)
private val KeyBg = Color(0xFF282D38)
private val KeyActiveBg = Color(0xFF2563EB)
private val TabBlue = Color(0xFF3B82F6)

private val navigationKeys = listOf(
    SurfaceKey("Escape", "Esc"), SurfaceKey("Tab"), SurfaceKey("ArrowLeft", "←"),
    SurfaceKey("ArrowUp", "↑"), SurfaceKey("ArrowDown", "↓"), SurfaceKey("ArrowRight", "→"),
    SurfaceKey("Backspace", "⌫"), SurfaceKey("Delete", "Del"), SurfaceKey("Enter", "↵"),
    SurfaceKey(" ", "Space", "Space"), SurfaceKey("Home"), SurfaceKey("End"),
    SurfaceKey("PageUp", "PgUp"), SurfaceKey("PageDown", "PgDn"),
)

private val functionKeys = (1..12).map { SurfaceKey("F$it") }

private val pcRowNumbers = listOf("1", "2", "3", "4", "5", "6", "7", "8", "9", "0")
private val pcRowTop = listOf("Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P")
private val pcRowMid = listOf("A", "S", "D", "F", "G", "H", "J", "K", "L")
private val pcRowBot = listOf("Z", "X", "C", "V", "B", "N", "M")

@Composable
internal fun CommandKey(
    label: String,
    active: Boolean = false,
    description: String = label,
    onClick: () -> Unit,
) {
    Box(
        Modifier.clip(RoundedCornerShape(7.dp))
            .background(if (active) KeyActiveBg else KeyBg)
            .border(1.dp, if (active) Color(0xFF60A5FA) else Color.White.copy(alpha = 0.08f), RoundedCornerShape(7.dp))
            .semantics {
                contentDescription = description
                role = Role.Button
                selected = active
            }
            .clickable(role = Role.Button, onClick = onClick)
            .widthIn(min = 34.dp).heightIn(min = 32.dp).padding(horizontal = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label,
            color = Color.White,
            fontSize = 12.sp,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
            maxLines = 1,
        )
    }
}

@Composable
internal fun KeyRow(content: @Composable RowScope.() -> Unit) {
    Row(
        modifier = Modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

/**
 * Compact 3-tab dark keyboard & IME overlay matching the reference landscape UX:
 * - Slim top bar (`输入法` | `快捷键` | `电脑键盘` + `✕` close) docked directly above the system IME
 *   so the remote screen stays visible in the top strip and auto-shifts upward above it.
 */
@Composable
internal fun RemoteKeyboardOverlay(
    target: String,
    input: SurfaceInput,
    tab: KeyboardTab,
    onSelectTab: (KeyboardTab) -> Unit,
    onDismiss: () -> Unit,
    onOverlayHeightChanged: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val keyboardController = LocalSoftwareKeyboardController.current
    val focusRequester = remember { FocusRequester() }
    var draft by remember { mutableStateOf("") }
    var address by remember { mutableStateOf("") }
    var navigate by remember { mutableStateOf(false) }
    var comboLatch by remember { mutableStateOf(false) }
    var modifiers by remember { mutableStateOf(setOf<SurfaceModifier>()) }

    LaunchedEffect(tab) {
        if (tab != KeyboardTab.PC_KEYS) {
            modifiers = emptySet()
            comboLatch = false
        }
        if (tab == KeyboardTab.IME) {
            runCatching { focusRequester.requestFocus() }
            keyboardController?.show()
        } else {
            keyboardController?.hide()
        }
    }

    fun sendDraft() {
        if (navigate) {
            if (input.navigate(address)) address = ""
        } else if (draft.isNotEmpty()) {
            if (input.text(draft)) draft = ""
        } else {
            input.key(SurfaceKey("Enter"), emptySet())
        }
    }

    fun pressKey(key: SurfaceKey) {
        if (input.key(key, modifiers) && !comboLatch) {
            modifiers = emptySet()
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .onSizeChanged { onOverlayHeightChanged(it.height) }
            .background(KeyboardSurfaceBg)
            .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
    ) {
        HorizontalDivider(thickness = 1.dp, color = Color.White.copy(alpha = 0.12f))
        // Slim 3-tab header bar + circular white close button
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(34.dp)
                .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier.weight(1f),
                horizontalArrangement = Arrangement.spacedBy(20.dp, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                KeyboardModeTab(UiText.remote_ime, tab == KeyboardTab.IME) { onSelectTab(KeyboardTab.IME) }
                KeyboardModeTab(UiText.remote_shortcuts, tab == KeyboardTab.SHORTCUTS) { onSelectTab(KeyboardTab.SHORTCUTS) }
                if (target == "desktop" || target == "browser") {
                    KeyboardModeTab(UiText.remote_pc_keyboard, tab == KeyboardTab.PC_KEYS) { onSelectTab(KeyboardTab.PC_KEYS) }
                }
            }
            Box(
                modifier = Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.9f))
                    .semantics {
                        contentDescription = UiText.close_label
                        role = Role.Button
                    }
                    .clickable(role = Role.Button) {
                        keyboardController?.hide()
                        onDismiss()
                    },
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.Close, null, Modifier.size(16.dp), tint = Color.Black)
            }
        }

        when (tab) {
            KeyboardTab.IME -> {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 10.dp, end = 10.dp, bottom = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (target == "browser") {
                        CommandKey(UiText.remote_address, navigate) { navigate = !navigate }
                    }
                    val text = if (navigate) address else draft
                    BasicTextField(
                        value = text,
                        onValueChange = { if (navigate) address = it else draft = it },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(imeAction = if (navigate) ImeAction.Go else ImeAction.Send),
                        keyboardActions = KeyboardActions(onGo = { sendDraft() }, onSend = { sendDraft() }),
                        textStyle = TextStyle(color = Color.White, fontSize = 14.sp),
                        cursorBrush = SolidColor(TabBlue),
                        modifier = Modifier
                            .weight(1f)
                            .focusRequester(focusRequester)
                            .clip(RoundedCornerShape(8.dp))
                            .background(Color.White.copy(alpha = 0.10f))
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                        decorationBox = { field ->
                            Box {
                                if (text.isEmpty()) {
                                    Text(
                                        if (navigate) "https://" else UiText.send_text,
                                        color = Color.White.copy(alpha = 0.48f),
                                        fontSize = 13.sp,
                                        maxLines = 1,
                                    )
                                }
                                field()
                            }
                        },
                    )
                    CommandKey("⌫", description = "Backspace") { input.key(SurfaceKey("Backspace"), emptySet()) }
                    CommandKey(
                        label = if (navigate) UiText.go else if (text.isEmpty()) "↵" else UiText.send,
                        active = text.isNotEmpty(),
                        description = if (navigate) UiText.go else if (text.isEmpty()) "Enter" else UiText.send,
                    ) {
                        sendDraft()
                    }
                }
                if (if (navigate) remoteAddress(address).length > MAX_REMOTE_URL else draft.length > MAX_REMOTE_TEXT) {
                    Text(
                        UiText.remote_input_too_long,
                        color = Color(0xFFFCA5A5),
                        fontSize = 11.sp,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
                    )
                }
            }
            KeyboardTab.SHORTCUTS -> {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    KeyRow {
                        if (target == "desktop" || target == "browser") {
                            for (letter in listOf("C", "V", "X", "A", "Z")) {
                                CommandKey("Ctrl+$letter") {
                                    input.key(SurfaceKey(letter.lowercase(), code = "Key$letter"), setOf(SurfaceModifier.CTRL))
                                }
                            }
                            if (target == "desktop") {
                                CommandKey("Alt+Tab") {
                                    input.key(SurfaceKey("Tab"), setOf(SurfaceModifier.ALT))
                                }
                                CommandKey("Win+D") { input.nav(SurfaceNav.HOME) }
                                CommandKey("Win+Tab") { input.nav(SurfaceNav.RECENTS) }
                            }
                        }
                        CommandKey(UiText.back) { input.nav(SurfaceNav.BACK) }
                        if (target == "browser") {
                            CommandKey(UiText.remote_forward) { input.nav(SurfaceNav.FORWARD) }
                            CommandKey(UiText.refresh) { input.nav(SurfaceNav.RELOAD) }
                        } else if (target == "android") {
                            CommandKey(UiText.home_label) { input.nav(SurfaceNav.HOME) }
                            CommandKey(UiText.remote_recents) { input.nav(SurfaceNav.RECENTS) }
                        }
                    }
                    if (target == "desktop" || target == "browser") {
                        KeyRow { navigationKeys.forEach { k -> CommandKey(k.label) { pressKey(k) } } }
                        KeyRow { functionKeys.forEach { k -> CommandKey(k.label) { pressKey(k) } } }
                    }
                }
            }
            KeyboardTab.PC_KEYS -> {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(start = 6.dp, end = 6.dp, bottom = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    // Modifier row with combo-key latch toggle
                    KeyRow {
                        CommandKey(UiText.remote_combo_mode, comboLatch) {
                            comboLatch = !comboLatch
                            if (!comboLatch) modifiers = emptySet()
                        }
                        SurfaceModifier.entries.forEach { mod ->
                            CommandKey(mod.label, mod in modifiers) {
                                modifiers = if (mod in modifiers) modifiers - mod else modifiers + mod
                            }
                        }
                        CommandKey("Esc") { pressKey(SurfaceKey("Escape")) }
                        CommandKey("Tab") { pressKey(SurfaceKey("Tab")) }
                        CommandKey("←") { pressKey(SurfaceKey("ArrowLeft")) }
                        CommandKey("↑") { pressKey(SurfaceKey("ArrowUp")) }
                        CommandKey("↓") { pressKey(SurfaceKey("ArrowDown")) }
                        CommandKey("→") { pressKey(SurfaceKey("ArrowRight")) }
                    }
                    PcKeyRow(pcRowNumbers) { ch ->
                        pressKey(SurfaceKey(ch, code = "Digit$ch"))
                    }
                    PcKeyRow(pcRowTop) { ch ->
                        val name = if (SurfaceModifier.SHIFT in modifiers) ch else ch.lowercase()
                        pressKey(SurfaceKey(name, code = "Key$ch"))
                    }
                    PcKeyRow(pcRowMid) { ch ->
                        val name = if (SurfaceModifier.SHIFT in modifiers) ch else ch.lowercase()
                        pressKey(SurfaceKey(name, code = "Key$ch"))
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        pcRowBot.forEach { ch ->
                            PcKeyCap(ch, Modifier.weight(1f)) {
                                val name = if (SurfaceModifier.SHIFT in modifiers) ch else ch.lowercase()
                                pressKey(SurfaceKey(name, code = "Key$ch"))
                            }
                        }
                        PcKeyCap("⌫", Modifier.weight(1.3f)) { pressKey(SurfaceKey("Backspace")) }
                        PcKeyCap("Space", Modifier.weight(1.6f)) { pressKey(SurfaceKey(" ", code = "Space")) }
                        PcKeyCap("↵", Modifier.weight(1.3f), accent = true) { pressKey(SurfaceKey("Enter")) }
                    }
                }
            }
        }
    }
}

@Composable
private fun KeyboardModeTab(label: String, selected: Boolean, onClick: () -> Unit) {
    Column(
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .semantics {
                this.selected = selected
                role = Role.Tab
            }
            .clickable(role = Role.Tab, onClick = onClick)
            .padding(horizontal = 6.dp, vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(
            text = label,
            color = if (selected) TabBlue else Color.White.copy(alpha = 0.72f),
            fontSize = 13.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
        )
        Box(
            Modifier
                .widthIn(min = 24.dp)
                .height(2.dp)
                .background(if (selected) TabBlue else Color.Transparent, RoundedCornerShape(1.dp)),
        )
    }
}

@Composable
private fun PcKeyRow(keys: List<String>, onKey: (String) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        keys.forEach { key ->
            PcKeyCap(key, Modifier.weight(1f)) { onKey(key) }
        }
    }
}

@Composable
private fun PcKeyCap(
    label: String,
    modifier: Modifier = Modifier,
    accent: Boolean = false,
    onClick: () -> Unit,
) {
    Box(
        modifier = modifier
            .height(34.dp)
            .clip(RoundedCornerShape(6.dp))
            .background(if (accent) KeyActiveBg else KeyBg)
            .clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1)
    }
}
