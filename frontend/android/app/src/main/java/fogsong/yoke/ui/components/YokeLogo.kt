package fogsong.yoke.ui.components

import androidx.compose.foundation.Image
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import fogsong.yoke.R
import fogsong.yoke.ui.theme.LocalBloomColors

/** The framed icon always uses the white mark on its own dark surface. */
@Composable
internal fun YokeLogo(
    modifier: Modifier = Modifier,
    dark: Boolean = LocalBloomColors.current.isDark,
    framed: Boolean = false,
    contentDescription: String? = null,
) {
    val resource = when {
        framed -> R.drawable.ic_yoke_icon
        dark -> R.drawable.ic_yoke_mark_dark
        else -> R.drawable.ic_yoke_mark_light
    }
    Image(painterResource(resource), contentDescription, modifier)
}
