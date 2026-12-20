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
    ?: "0.3.0"
val resolvedVersionCode = providers.gradleProperty("versionCode").orNull
    ?.toIntOrNull()
    ?: 300

// Use the same index and SVG sources as webview/src/panels/Icon.tsx.
val iconResources = layout.buildDirectory.dir("generated/bloomIcons/res")
val generateBloomIcons = tasks.register("generateBloomIcons") {
    val table = rootProject.file("../webview/src/panels/vscode-icons.json")
    val icons = rootProject.file("../webview/public/file-icons")
    inputs.file(table)
    inputs.dir(icons)
    outputs.dir(iconResources)
    doLast {
        val res = iconResources.get().asFile
        val raw = res.resolve("raw").apply { mkdirs() }
        table.copyTo(raw.resolve("vscode_icons.json"), overwrite = true)
        icons.listFiles()!!.single { it.extension == "txt" }
            .copyTo(raw.resolve("vscode_icons_license.txt"), overwrite = true)
        val drawables = res.resolve("drawable").apply { mkdirs() }
        val values = res.resolve("values").apply { mkdirs() }
        val names = (JsonSlurper().parse(table) as Map<*, *>)["icons"] as List<*>
        val refs = names.mapIndexed { index, name ->
            val svg = icons.resolve("$name.svg")
            val output = ByteArrayOutputStream()
            val errors = Svg2Vector.parseSvgToXml(svg.toPath(), output)
            val xml = output.toString("UTF-8")
            if ("android:pathData" in xml) {
                // AAPT replaces path strings over 64 KiB with STRING_TOO_LARGE.
                val vector = drawables.resolve("vscode_$index.xml")
                val bitmap = drawables.resolve("vscode_$index.png")
                if (xml.length > 65000) {
                    vector.delete()
                    val image = VdPreview.getPreviewFromVectorXml(
                        VdPreview.TargetSize.createFromMaxDimension(96), xml, StringBuilder()
                    )
                    ImageIO.write(checkNotNull(image) { "Cannot render $name" }, "png", bitmap)
                } else {
                    bitmap.delete()
                    vector.writeText(xml)
                }
                "<item>@drawable/vscode_$index</item>"
            } else {
                logger.warn("Cannot convert $name: $errors")
                "<item>@null</item>"
            }
        }
        values.resolve("vscode.xml").writeText(
            """<resources><array name="vscode_icons">${refs.joinToString("")}</array></resources>"""
        )
    }
}

android {
    sourceSets.getByName("main").res.srcDir(iconResources)
    namespace = "com.arteam.node"
    compileSdk = 34
    buildToolsVersion = "34.0.0"

    defaultConfig {
        applicationId = "com.arteam.node"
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
        release {
            isMinifyEnabled = false
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    buildFeatures {
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
            keepDebugSymbols += "**/libcodex.so"
        }
    }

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
    implementation(platform("androidx.compose:compose-bom:2024.09.03"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.9.2")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.github.webrtc-sdk:android:150.7871.10")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}

val codexBinary = layout.projectDirectory.file("src/main/jniLibs/arm64-v8a/libcodex.so")
val checkCodexBinary by tasks.registering {
    doLast {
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

tasks.named("preBuild").configure { dependsOn(generateBloomIcons) }
