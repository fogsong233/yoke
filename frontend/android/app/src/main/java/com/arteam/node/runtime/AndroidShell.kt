package com.arteam.node.runtime

import com.arteam.node.core.json

import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.json.JSONObject

// Android has neither /bin/sh nor a login shell. Execute scripts via the OS shell
// and leave MCP credentials in the app-server process.
internal class AndroidShell(
    private val cwd: File,
    private val env: Map<String, String>,
    private val shell: String = "/system/bin/sh",
) {
    constructor(cwd: File, paths: RuntimePaths, proxy: LocalProxy) :
        this(cwd, runtimeEnvironment(paths, proxy.url, null))

    fun run(script: String, active: () -> Boolean): JSONObject {
        check(active()) { "Turn ended" }
        val process = ProcessBuilder(shell, "-c", script).directory(cwd).redirectErrorStream(true).apply {
            environment().clear()
            environment().putAll(env)
        }.start()
        val output = ByteArrayOutputStream()
        val limit = 48 * 1024
        val drain = thread(name = "android-shell-output", isDaemon = true) {
            runCatching {
                process.inputStream.use { input ->
                    val buffer = ByteArray(8192)
                    while (true) {
                        val size = input.read(buffer)
                        if (size < 0) break
                        output.write(buffer, 0, minOf(size, limit + 1 - output.size()))
                    }
                }
            }
        }
        try {
            process.outputStream.close()
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(50)
            while (!process.waitFor(100, TimeUnit.MILLISECONDS)) {
                check(active()) { "Turn ended" }
                check(System.nanoTime() < deadline) { "Shell command timed out after 50 seconds" }
            }
            drain.join(1000)
            val bytes = output.toByteArray()
            return json("exitCode" to process.exitValue(), "cwd" to cwd.absolutePath,
                "output" to String(bytes, 0, minOf(bytes.size, limit), Charsets.UTF_8),
                "truncated" to (bytes.size > limit || drain.isAlive))
        } finally {
            if (process.isAlive) process.destroyForcibly()
            process.inputStream.close()
        }
    }
}
