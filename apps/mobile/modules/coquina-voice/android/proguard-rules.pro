# Vosk talks to its native code through JNA, which finds classes and fields by reflection: R8 must keep them as they are.
# JNA also mentions java.awt (desktop only), which Android does not have.
-dontwarn java.awt.**
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keepclassmembers class * extends com.sun.jna.** { public *; }
-keep class org.vosk.** { *; }
