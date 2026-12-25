import java.util.Properties
import java.io.FileInputStream

plugins {
    id("com.android.application")
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
    id("com.google.gms.google-services")
}

// Release signing — loaded from android/key.properties (gitignored). Falls back
// to debug signing when the file is absent (e.g. local `flutter run`).
val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("key.properties")
if (keystorePropertiesFile.exists()) {
    keystoreProperties.load(FileInputStream(keystorePropertiesFile))
}

android {
    namespace = "app.bytebox.bytebox_app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        // flutter_local_notifications (notification channels + foreground
        // display + tray grouping) uses java.time, which needs the desugared
        // JDK library to run on the minSdk this app targets.
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_17.toString()
    }

    defaultConfig {
        // Ship to the existing Play listing (immutable package). namespace/Kotlin
        // package stay app.bytebox.bytebox_app — only the Play identity changes.
        applicationId = "com.byteboxapp.com"
        // firebase_messaging requires Android 23+ (overrides flutter.minSdkVersion).
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        create("release") {
            if (keystorePropertiesFile.exists()) {
                keyAlias = keystoreProperties["keyAlias"] as String
                keyPassword = keystoreProperties["keyPassword"] as String
                storeFile = file(keystoreProperties["storeFile"] as String)
                storePassword = keystoreProperties["storePassword"] as String
            }
        }
    }

    buildTypes {
        release {
            signingConfig = if (keystorePropertiesFile.exists())
                signingConfigs.getByName("release")
            else
                signingConfigs.getByName("debug")
        }
    }
}

// AdMob mediation adapters. AdMob stays the mediation *hub* — these only add
// demand partners that bid into the existing units; no ad call in Dart changes.
// They stay completely inert until each network is configured in a mediation
// group in the AdMob console, so shipping this ahead of the console setup is safe.
//
// Versions are pinned deliberately, not floated: every adapter below declares
// play-services-ads 25.4.0, which matches the 25.3.0 that google_mobile_ads
// 9.0.0 pins (same major — Gradle resolves up to 25.4.0, which is fine). Do not
// downgrade google_mobile_ads below 9.0.0 without re-checking this pairing: the
// 5.x line pins GMA 23.6.0 and these adapters would force it up two majors
// underneath a plugin compiled against it.
dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
    implementation("com.google.ads.mediation:applovin:13.6.3.0")
    implementation("com.google.ads.mediation:pangle:8.2.0.4.0")
    implementation("com.google.ads.mediation:mintegral:17.1.71.0")
    implementation("com.google.ads.mediation:unity:4.19.0.0")
}

flutter {
    source = "../.."
}
