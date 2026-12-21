package com.arteam.node.runtime

import android.content.Context
import java.io.File
import java.nio.file.Files
import java.util.zip.ZipInputStream

// Only data is extracted. All executable targets remain installer-owned.
@Synchronized
internal fun installPython(context: Context): File? {
    val native = File(context.applicationInfo.nativeLibraryDir)
    val launcher = File(native, "libpython-bin.so")
    if (!launcher.isFile) return null
    val home = File(context.noBackupFilesDir, "python-3.14.4")
    val bin = File(home, "bin")
    val dyn = File(home, "lib/python3.14/lib-dynload")
    val marker = File(home, ".installed")
    if (marker.isFile && marker.readText() == native.path && File(bin, "python3").canExecute()) return home
    marker.delete()
    check(bin.mkdirs() || bin.isDirectory)
    check(dyn.mkdirs() || dyn.isDirectory)
    ZipInputStream(context.assets.open("python.zip").buffered()).use { zip ->
        while (true) {
            val entry = zip.nextEntry ?: break
            val dest = File(home, entry.name).canonicalFile
            require(dest.toPath().startsWith(home.canonicalFile.toPath()) && !entry.isDirectory)
            dest.parentFile!!.mkdirs()
            dest.outputStream().use { zip.copyTo(it) }
        }
    }
    fun link(file: File, target: File) {
        Files.deleteIfExists(file.toPath())
        Files.createSymbolicLink(file.toPath(), target.toPath())
    }
    for (lib in requireNotNull(native.listFiles())) {
        if (lib.name.startsWith("libpyext_") && lib.name.endsWith(".so")) {
            link(File(dyn, lib.name.removePrefix("libpyext_")), lib)
        }
    }
    link(File(bin, "python3"), launcher)
    marker.writeText(native.path)
    return home
}

internal fun pythonEnvironment(paths: RuntimePaths): Map<String, String> {
    val home = paths.python.value ?: return emptyMap()
    return mapOf(
        "PATH" to "$home/bin:/system/bin:/system/xbin",
        "PYTHONHOME" to home.absolutePath,
        "PYTHONPATH" to "$home/lib/python3.14:$home/lib/python3.14/lib-dynload",
        "LD_LIBRARY_PATH" to paths.binary.parentFile!!.absolutePath,
        "PYTHONDONTWRITEBYTECODE" to "1",
    )
}
