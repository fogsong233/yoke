import java.security.MessageDigest
import java.util.Base64
import com.android.ide.common.vectordrawable.Svg2Vector
import com.android.ide.common.vectordrawable.VdPreview
import javax.imageio.ImageIO
import java.io.ByteArrayOutputStream
import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    id("com.android.application") version "8.5.2"
    id("org.jetbrains.kotlin.android") version "2.0.21"
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21"
}

val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.isFile) {
        keystorePropsFile.inputStream().use { load(it) }
    }
}

fun signingValue(envName: String, propName: String): String? =
    System.getenv(envName)?.takeIf { it.isNotBlank() }
        ?: keystoreProps.getProperty(propName)?.takeIf { it.isNotBlank() }

val releaseStorePath = signingValue("ANDROID_KEYSTORE_PATH", "storeFile")
val releaseStorePassword = signingValue("ANDROID_KEYSTORE_PASSWORD", "storePassword")
val releaseKeyAlias = signingValue("ANDROID_KEY_ALIAS", "keyAlias")
val releaseKeyPassword = signingValue("ANDROID_KEY_PASSWORD", "keyPassword")
val hasReleaseSigning =
    !releaseStorePath.isNullOrBlank() &&
        !releaseStorePassword.isNullOrBlank() &&
        !releaseKeyAlias.isNullOrBlank() &&
        !releaseKeyPassword.isNullOrBlank()

val resolvedVersionName = providers.gradleProperty("versionName").orNull
    ?.takeIf { it.isNotBlank() }
    ?: "2.0.5"
val resolvedVersionCode = providers.gradleProperty("versionCode").orNull
    ?.toIntOrNull()
    ?: 20005

val kernelSource = rootProject.file("../../wire/rust")
val kernelJni = layout.buildDirectory.dir("generated/kernel/jniLibs")
val kernelHost = layout.buildDirectory.dir("generated/kernel/host")
fun kernelBuild(name: String, platform: String, output: Provider<Directory>) =
    tasks.register<Exec>(name) {
        val build = kernelSource.resolve("build.mjs")
        inputs.files(build, kernelSource.resolve("src"), kernelSource.resolve("../src/kernel"),
            file("src/main/java/fogsong/yoke/kernel/DeviceKernel.kt"))
        outputs.dir(output)
        commandLine("node", build, platform, output.get().asFile)
    }
val buildAndroidKernel = kernelBuild("buildAndroidKernel", "android", kernelJni.map { it.dir("arm64-v8a") })
val buildHostKernel = kernelBuild("buildHostKernel", "host", kernelHost)
tasks.named("preBuild").configure { dependsOn(buildAndroidKernel) }
tasks.withType<Test>().configureEach {
    dependsOn(buildHostKernel)
    inputs.file(kernelHost.map { it.file(System.mapLibraryName("yoke_kernel")) })
    systemProperty("java.library.path", kernelHost.get().asFile.absolutePath)
    val vectors = kernelSource.resolve("vectors.json")
    inputs.file(vectors)
    systemProperty("yoke.kernel.vectors", vectors.absolutePath)
    val scenarios = kernelSource.resolve("scenarios.json")
    inputs.file(scenarios)
    systemProperty("yoke.kernel.scenarios", scenarios.absolutePath)
    val failures = rootProject.file("../../wire/tests/device-failures.json")
    inputs.file(failures)
    systemProperty("yoke.device.failures", failures.absolutePath)
    val harnessSettings = rootProject.file("../../wire/tests/harness-settings.json")
    inputs.file(harnessSettings)
    systemProperty("yoke.harness.settings", harnessSettings.absolutePath)
}

val webview = rootProject.projectDir.resolveSibling("webview")
val mathAssets = layout.buildDirectory.dir("generated/math/assets")
val katexPackage = System.getenv("YOKE_KATEX_DIR")?.let { file(it) }
    ?: webview.resolve("node_modules/katex").takeIf { it.isDirectory }
    ?: rootProject.file("../../node_modules/katex")
val generateMathAssets by tasks.registering(Exec::class) {
    val script = rootProject.file("tools/package-math.mjs")
    val renderer = rootProject.file("tools/math-renderer.js")
    inputs.files(script, renderer, katexPackage.resolve("dist"), katexPackage.resolve("LICENSE"))
    outputs.dir(mathAssets)
    commandLine("node", script, katexPackage, mathAssets.get().asFile)
}

val iconResources = layout.buildDirectory.dir("generated/bloomIcons/res")
val iconTable = webview.resolve("src/panels/vscode-icons.json")
val iconSources = webview.resolve("public/file-icons")
val iconFallbacks = rootProject.file("tools/icon-fallbacks.json")

fun checkedIconNames(table: Map<*, *>): List<String> {
    val names = (table["icons"] as List<*>).map { it as String }
    fun validate(value: Any?) {
        check(value is Int && value in names.indices) { "Invalid file icon index $value" }
    }
    listOf("file", "folder").forEach { validate(table[it]) }
    listOf("names", "exts", "folders").forEach { (table[it] as Map<*, *>).values.forEach(::validate) }
    return names
}

fun generateIconResources(res: File, names: List<String>) {
    val fallbacks = JsonSlurper().parse(iconFallbacks) as Map<*, *>
    val drawables = res.resolve("drawable").apply { mkdirs() }
    // Only this task owns these files. Remove both representations, even when the table shrinks.
    drawables.listFiles()!!.filter { it.name.matches(Regex("""vscode_\d+\.(xml|png)""")) }.forEach {
        check(it.delete()) { "Cannot remove obsolete icon $it" }
    }
    val refs = names.mapIndexed { index, name ->
        val svg = iconSources.resolve("$name.svg")
        val bitmap = drawables.resolve("vscode_$index.png")
        val fallback = fallbacks[name] as? Map<*, *>
        if (fallback != null) {
            // Browser-rendered originals for masks, embedded images, filters, text and symbols.
            val source = svg.readText().replace("\r\n", "\n").toByteArray()
            val digest = MessageDigest.getInstance("SHA-256").digest(source)
                .joinToString("") { "%02x".format(it) }
            check(digest == fallback["source"]) { "Changed $name. Refresh frontend/android/tools/render-icons.mjs outputs." }
            bitmap.writeBytes(Base64.getDecoder().decode(fallback["png"] as String))
            val image = checkNotNull(ImageIO.read(bitmap))
            check(image.width == 96 && image.height == 96 && (0 until 96).any { y ->
                (0 until 96).any { x -> image.getRGB(x, y) ushr 24 > 0 }
            }) { "Invalid raster for $name" }
        } else {
            val output = ByteArrayOutputStream()
            val diagnostics = Svg2Vector.parseSvgToXml(svg.toPath(), output)
            val xml = output.toString("UTF-8")
            check(diagnostics.isNullOrBlank() && "android:pathData" in xml) { "$name: $diagnostics" }
            if (xml.length > 65000) {
                // AAPT replaces path strings over 64 KiB with STRING_TOO_LARGE.
                val errors = StringBuilder()
                val image = VdPreview.getPreviewFromVectorXml(
                    VdPreview.TargetSize.createFromMaxDimension(96), xml, errors
                )
                check(image != null && errors.isBlank()) { "Cannot render $name: $errors" }
                check(ImageIO.write(image, "png", bitmap))
            } else {
                drawables.resolve("vscode_$index.xml").writeText(xml)
            }
        }
        "<item>@drawable/vscode_$index</item>"
    }
    val values = res.resolve("values").apply { mkdirs() }
    values.resolve("vscode.xml").writeText(
        """<resources><array name="vscode_icons">${refs.joinToString("")}</array></resources>"""
    )
}

val bloomFontRes = layout.buildDirectory.dir("generated/bloomFont/res")
val generateBloomFont = tasks.register("generateBloomFont") {
    val source = webview.resolve("src/fonts/google-sans-flex")
    val resource = rootProject.file("tools/google-sans-flex.txt")
    inputs.files(source, resource)
    outputs.dir(bloomFontRes)
    doLast {
        val (hash, data) = resource.readLines()
        val digest = MessageDigest.getInstance("SHA-256").digest(source.resolve("latin.woff2").readBytes())
        check(hash == digest.joinToString("") { "%02x".format(it) }) { "Refresh with python frontend/android/tools/prepare-font.py" }
        val res = bloomFontRes.get().asFile
        res.resolve("font").mkdirs()
        res.resolve("font/google_sans_flex.ttf").writeBytes(Base64.getDecoder().decode(data))
        source.resolve("LICENSE").copyTo(res.resolve("raw/google_sans_flex_license.txt"), overwrite = true)
    }
}

val generateBloomIcons = tasks.register("generateBloomIcons") {
    inputs.files(iconTable, iconSources, iconFallbacks)
    outputs.dir(iconResources)
    doLast {
        val res = iconResources.get().asFile
        val names = checkedIconNames(JsonSlurper().parse(iconTable) as Map<*, *>)
        generateIconResources(res, names)
        val raw = res.resolve("raw").apply { mkdirs() }
        iconTable.copyTo(raw.resolve("vscode_icons.json"), overwrite = true)
        iconSources.listFiles()!!.single { it.extension == "txt" }
            .copyTo(raw.resolve("vscode_icons_license.txt"), overwrite = true)
    }
}

val verifyBloomIcons = tasks.register("verifyBloomIcons") {
    group = "verification"
    dependsOn(generateBloomIcons)
    doLast {
        val table = JsonSlurper().parse(iconTable) as Map<*, *>
        val names = checkedIconNames(table)
        check(runCatching { checkedIconNames(table + ("folder" to names.size)) }.isFailure)
        val fixture = temporaryDir.resolve("fixture")
        fun verify(count: Int, res: File = fixture) {
            val files = res.resolve("drawable").listFiles()!!
            check(files.size == count && files.map { it.nameWithoutExtension }.toSet() ==
                (0 until count).map { "vscode_$it" }.toSet())
        }
        verify(names.size, iconResources.get().asFile)
        generateIconResources(fixture, names + names.first())
        verify(names.size + 1)
        generateIconResources(fixture, names)
        verify(names.size)
    }
}

tasks.matching { it.name == "testDebugUnitTest" }.configureEach { dependsOn(verifyBloomIcons) }

android {
    sourceSets.getByName("main").jniLibs.srcDir(kernelJni)
    sourceSets.getByName("main").assets.srcDir(mathAssets)
    sourceSets.getByName("main").res.srcDir(bloomFontRes)
    sourceSets.getByName("main").res.srcDir(iconResources)
    sourceSets.getByName("main").assets.srcDir(webview.resolve("src/plugin/sandbox"))
    namespace = "fogsong.yoke"
    compileSdk = 34
    buildToolsVersion = "34.0.0"

    defaultConfig {
        applicationId = "fogsong.yoke"
        minSdk = 26
        targetSdk = 34
        versionCode = resolvedVersionCode
        versionName = resolvedVersionName
        ndk {
            abiFilters += "arm64-v8a"
        }
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = rootProject.file(releaseStorePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            if (providers.gradleProperty("isolatedDebug").orNull == "true") applicationIdSuffix = ".probe"
        }
        release {
            isMinifyEnabled = false
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    buildFeatures {
        aidl = true
        buildConfig = true
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
            keepDebugSymbols += "**/libyoke_kernel.so"
            keepDebugSymbols += "**/libcodex.so"
            keepDebugSymbols += "**/libcodexmode_host.so"
            keepDebugSymbols += "**/libpy*.so"
            keepDebugSymbols += "**/lib*_python.so"
        }
    }

    testOptions.unitTests.isIncludeAndroidResources = true
    testOptions.unitTests.all {
        it.jvmArgs("--add-opens=java.base/java.io=ALL-UNNAMED")
        it.systemProperty("robolectric.dependency.repo.url", "https://repo.maven.apache.org/maven2")
        it.systemProperty("maven.repo.local", gradle.gradleUserHomeDir.resolve("robolectric-artifacts").absolutePath)
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    val commonmark = "0.24.0"
    implementation("org.commonmark:commonmark:$commonmark")
    implementation("org.commonmark:commonmark-ext-gfm-tables:$commonmark")
    implementation("org.commonmark:commonmark-ext-gfm-strikethrough:$commonmark")
    implementation("org.commonmark:commonmark-ext-task-list-items:$commonmark")
    implementation("org.nibor.autolink:autolink:0.11.0")
    implementation(platform("androidx.compose:compose-bom:2024.09.03"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("me.saket.telephoto:zoomable:0.14.0")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.9.2")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.tom-roush:pdfbox-android:2.0.27.0")
    implementation("io.github.webrtc-sdk:android:150.7871.10")
    implementation("dev.rikka.shizuku:api:13.1.5")
    implementation("dev.rikka.shizuku:provider:13.1.5")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}

val codexBinary = layout.projectDirectory.file("src/main/jniLibs/arm64-v8a/libcodex.so")
val codexHost = codexBinary.asFile.resolveSibling("libcodexmode_host.so")
val checkCodexBinary by tasks.registering {
    doLast {
        if (codexBinary.asFile.isFile || codexHost.isFile) {
            for ((file, expected) in listOf(
                codexBinary.asFile to "ef161da2c75d77c3f2d87938fc56d0ad4814f52db545e2cefe99593bd8a698a7",
                codexHost to "0142e06abfe1f2d4003d8821794dadba9b02011253ba891b9e9760580e3760b5",
            )) {
                val digest = MessageDigest.getInstance("SHA-256")
                check(file.isFile) { "Missing ${file.name}. Run node scripts/fetch-codex-android.mjs" }
                file.inputStream().use { input ->
                    val buffer = ByteArray(65536)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        digest.update(buffer, 0, count)
                    }
                }
                check(digest.digest().joinToString("") { "%02x".format(it) } == expected) {
                    "Incompatible ${file.name}. Run node scripts/fetch-codex-android.mjs"
                }
            }
        }
        if (!codexBinary.asFile.isFile) {
            val message = "Missing ARM64 Codex binary at ${codexBinary.asFile}. Run node scripts/fetch-codex-android.mjs from the repository root."
            if (System.getenv("ANDROID_REQUIRE_CODEX") == "true") {
                throw GradleException(message)
            }
            logger.warn("Building without Codex. $message")
        }
    }
}

val checkReleaseSigning by tasks.registering {
    doLast {
        if (System.getenv("ANDROID_REQUIRE_RELEASE_SIGNING") == "true") {
            if (!hasReleaseSigning || !rootProject.file(releaseStorePath!!).isFile) {
                throw GradleException("Release signing is required but keystore credentials or file are missing.")
            }
        }
    }
}

tasks.named("preBuild") {
    dependsOn(checkCodexBinary)
}

tasks.configureEach {
    if (name == "assembleRelease" || name == "bundleRelease") {
        dependsOn(checkReleaseSigning)
    }
}

tasks.named("preBuild").configure { dependsOn(generateBloomIcons, generateBloomFont, generateMathAssets) }
