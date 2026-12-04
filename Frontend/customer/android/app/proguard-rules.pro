# Razorpay checkout (razorpay_flutter): keep the SDK and its payment callbacks
# from being stripped or renamed in the release build.
-keepattributes *Annotation*
-dontwarn com.razorpay.**
-keep class com.razorpay.** {*;}
-optimizations !method/inlining/
-keepclasseswithmembers class * {
  public void onPayment*(...);
}
-dontwarn proguard.annotation.**
