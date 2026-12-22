plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.google.devtools.ksp")
}

android {
    namespace = "com.smartview.player"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.smartview.player"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        vectorDrawables {
            useSupportLibrary = true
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
            // Use debug signing fallback when no release keystore env vars are set
            val storeFilePath = System.getenv("SMARTVIEW_KEYSTORE_PATH")
            if (!storeFilePath.isNullOrBlank() && file(storeFilePath).exists()) {
                signingConfig = signingConfigs.create("release") {
                    storeFile = file(storeFilePath)
                    storePassword = System.getenv("SMARTVIEW_KEYSTORE_PASSWORD") ?: ""
                    keyAlias = System.getenv("SMARTVIEW_KEY_ALIAS") ?: ""
                    keyPassword = System.getenv("SMARTVIEW_KEY_PASSWORD") ?: ""
                }
            } else {
                signingConfig = signingConfigs.getByName("debug")
            }
        }
        debug {
            isDebuggable = true
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        viewBinding = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

// Automatically emit SmartView.apk alongside standard outputs
tasks.configureEach {
    if (name == "assembleRelease") {
        doLast {
            val outDir = layout.buildDirectory.dir("outputs/apk/release").get().asFile
            val src = outDir.listFiles()?.firstOrNull { it.extension == "apk" && it.name != "SmartView.apk" }
            if (src != null && src.exists()) {
                src.copyTo(File(outDir, "SmartView.apk"), overwrite = true)
            }
        }
    }
    if (name == "assembleDebug") {
        doLast {
            val outDir = layout.buildDirectory.dir("outputs/apk/debug").get().asFile
            val src = outDir.listFiles()?.firstOrNull { it.extension == "apk" && it.name != "SmartView.apk" }
            if (src != null && src.exists()) {
                src.copyTo(File(outDir, "SmartView.apk"), overwrite = true)
            }
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.fragment:fragment-ktx:1.8.5")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.constraintlayout:constraintlayout:2.2.0")
    implementation("com.google.android.material:material:1.12.0")

    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    // Room with FTS4 search for 200k-300k catalogs
    implementation("androidx.room:room-runtime:2.6.1")
    implementation("androidx.room:room-ktx:2.6.1")
    ksp("androidx.room:room-compiler:2.6.1")

    // Media3 ExoPlayer (HLS, DASH, RTSP, SmoothStreaming, progressive, OkHttp)
    implementation("androidx.media3:media3-exoplayer:1.4.1")
    implementation("androidx.media3:media3-exoplayer-hls:1.4.1")
    implementation("androidx.media3:media3-exoplayer-dash:1.4.1")
    implementation("androidx.media3:media3-exoplayer-rtsp:1.4.1")
    implementation("androidx.media3:media3-exoplayer-smoothstreaming:1.4.1")
    implementation("androidx.media3:media3-ui:1.4.1")
    implementation("androidx.media3:media3-datasource-okhttp:1.4.1")
    implementation("androidx.media3:media3-common:1.4.1")

    // Networking & JSON
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.code.gson:gson:2.11.0")

    // Image loading & disk caching for channel logos and posters
    implementation("io.coil-kt:coil:2.7.0")

    // Unit tests
    testImplementation("junit:junit:4.13.2")
}
