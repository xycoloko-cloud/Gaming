plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val studioAppUrl: String =
    (project.findProperty("STUDIO_APP_URL") as String?)
        ?.takeIf { it.isNotBlank() }
        ?: "https://ais-pre-pqyz2auxzplb5sgxup5afe-1056830355546.asia-northeast1.run.app"

android {
    namespace = "com.ipa2apk.studio"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.ipa2apk.studio"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        buildConfigField("String", "STUDIO_APP_URL", "\"${studioAppUrl.replace("\"", "")}\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
        debug {
            isMinifyEnabled = false
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
}
