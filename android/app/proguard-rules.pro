# Keep OkHttp and AndroidX WebKit classes
-dontwarn okhttp3.**
-dontwarn okio.**

# Release obfuscation: repackage and allow shrinking/optimization.
-repackageclasses 'o'
-allowaccessmodification
-renamesourcefileattribute SourceFile

# Generated slot services/activities are loaded by name via reflection.
-keep class com.poliswag.passport.SlotService { *; }
-keep class com.poliswag.passport.ChallengeActivity { *; }
-keep class com.poliswag.passport.SlotService* { *; }
-keep class com.poliswag.passport.ChallengeActivity* { *; }

# Strip Android logcat calls in release builds; in-app event logs stay.
-assumenosideeffects class android.util.Log {
    public static *** v(...);
    public static *** d(...);
    public static *** i(...);
    public static *** w(...);
    public static *** e(...);
    public static *** wtf(...);
    public static *** println(...);
}
