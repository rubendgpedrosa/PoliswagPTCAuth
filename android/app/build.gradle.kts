import java.io.File
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction

plugins {
    id("com.android.application")
}

abstract class PageScriptsTask : DefaultTask() {
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sourceDir: DirectoryProperty

    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val contentAndroid: RegularFileProperty

    @get:Input
    abstract val minify: Property<Boolean>

    @get:Input
    abstract val minifierScript: Property<String>

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun copy() {
        val src = sourceDir.get().asFile
        val scripts = src.listFiles { f -> f.isFile && f.extension == "js" }
        if (scripts.isNullOrEmpty()) {
            throw GradleException("No page scripts (*.js) in ${src.absolutePath}")
        }
        val outDir = outputDir.get().asFile
        outDir.mkdirs()
        val all = scripts.sortedBy { it.name } + contentAndroid.get().asFile
        for (file in all) {
            val dest = File(outDir, file.name)
            var minified = false
            if (minify.get()) {
                try {
                    val process = ProcessBuilder(
                        "node", minifierScript.get(), file.absolutePath, dest.absolutePath
                    ).redirectErrorStream(true).start()
                    process.inputStream.bufferedReader().readText()
                    if (process.waitFor() == 0 && dest.exists() && dest.length() > 0L) {
                        minified = true
                    }
                } catch (_: Exception) {
                }
            }
            if (!minified) file.copyTo(dest, overwrite = true)
        }
    }
}

val releaseKeystoreFile = System.getenv("POLISWAG_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }
val releaseKeystorePassword = System.getenv("POLISWAG_KEYSTORE_PASSWORD")?.takeIf { it.isNotBlank() }
val releaseKeyAlias = System.getenv("POLISWAG_KEY_ALIAS")?.takeIf { it.isNotBlank() }
val releaseKeyPassword = System.getenv("POLISWAG_KEY_PASSWORD")?.takeIf { it.isNotBlank() }
val hasReleaseSigning = releaseKeystoreFile != null &&
    releaseKeystorePassword != null &&
    releaseKeyAlias != null &&
    releaseKeyPassword != null
val expectedSignerSha256 = System.getenv("POLISWAG_CERT_SHA256")
    ?.trim()?.lowercase()?.replace(":", "") ?: ""
require(expectedSignerSha256.isEmpty() || Regex("^[0-9a-f]{64}$").matches(expectedSignerSha256)) {
    "POLISWAG_CERT_SHA256 must be a 64-character SHA-256 hex digest"
}

android {
    namespace = "com.poliswag.passport"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.poliswag.passport"
        minSdk = 26
        targetSdk = 34
        versionCode = 24
        // Release CI passes the git tag (without the leading "v").
        versionName = System.getenv("POLISWAG_VERSION_NAME")?.takeIf { it.isNotBlank() } ?: "1.10.2"
        buildConfigField("String", "EXPECTED_SIGNER_SHA256", "\"$expectedSignerSha256\"")
    }

    if (hasReleaseSigning) {
        signingConfigs {
            create("release") {
                storeFile = file(releaseKeystoreFile!!)
                storePassword = releaseKeystorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
    buildFeatures {
        buildConfig = true
    }
}

androidComponents {
    onVariants { variant ->
        val isRelease = variant.buildType == "release"
        val pageScriptsTask = tasks.register<PageScriptsTask>(
            "pageScripts${variant.name.replaceFirstChar { it.uppercase() }}"
        ) {
            sourceDir.set(rootProject.layout.projectDirectory.dir("../extension/lib"))
            contentAndroid.set(rootProject.layout.projectDirectory.file("page-scripts/content_android.js"))
            minify.set(isRelease)
            minifierScript.set(
                rootProject.layout.projectDirectory.file("../extension/obfuscate-android-asset.mjs").asFile.absolutePath
            )
            outputDir.set(layout.buildDirectory.dir("generated/assets/pageScripts/${variant.name}"))
        }
        variant.sources.assets?.addGeneratedSourceDirectory(
            pageScriptsTask,
            PageScriptsTask::outputDir
        )
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
