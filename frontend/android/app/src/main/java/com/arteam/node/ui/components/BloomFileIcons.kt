package com.arteam.node.ui.components

import android.content.res.Resources
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arteam.node.R
import org.json.JSONObject

internal class FileIconTable(private val table: JSONObject) {
    fun defaultIndex(directory: Boolean) = table.optInt(if (directory) "folder" else "file", -1)

    fun index(name: String, directory: Boolean): Int {
        val base = name.replace('\\', '/').trimEnd('/').substringAfterLast('/').lowercase()
        if (directory) return table.getJSONObject("folders").optInt(base, table.getInt("folder"))
        val names = table.getJSONObject("names")
        if (names.has(base)) return names.getInt(base)
        val extensions = table.getJSONObject("exts")
        var dot = base.indexOf('.')
        while (dot >= 0) {
            val extension = base.substring(dot + 1)
            if (extensions.has(extension)) return extensions.getInt(extension)
            dot = base.indexOf('.', dot + 1)
        }
        return table.getInt("file")
    }
}

internal fun IntArray.iconResource(index: Int, fallback: Int = -1): Int =
    getOrNull(index)?.takeIf { it != 0 } ?: getOrNull(fallback) ?: 0

private class FileIcons(resources: Resources) {
    val table = FileIconTable(JSONObject(resources.openRawResource(R.raw.vscode_icons)
        .bufferedReader().use { it.readText() }))
    val ids = resources.obtainTypedArray(R.array.vscode_icons).let { array ->
        try {
            IntArray(array.length()) { array.getResourceId(it, 0) }
        } finally {
            array.recycle()
        }
    }

    companion object {
        @Volatile private var instance: FileIcons? = null

        fun get(resources: Resources): FileIcons = instance ?: synchronized(this) {
            instance ?: FileIcons(resources).also { instance = it }
        }
    }
}

@Composable
internal fun BloomFileIcon(
    name: String,
    isDir: Boolean,
    modifier: Modifier = Modifier,
    size: Dp = 21.dp,
) {
    val resources = LocalContext.current.resources
    val id = remember(resources, name, isDir) {
        val icons = FileIcons.get(resources)
        icons.ids.iconResource(icons.table.index(name, isDir), icons.table.defaultIndex(isDir))
    }
    if (id == 0) BloomArtIcon(if (isDir) "folder_open" else "mark", modifier = modifier, size = size)
    else Image(painterResource(id), null, modifier.size(size))
}
