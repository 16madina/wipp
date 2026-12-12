/**
 * Meta (Facebook) SDK — only for measuring ad installs: « app activated » (sent by the SDK itself once it
 * is started) and « CompleteRegistration » when an account is created. No Facebook login, no other event.
 *
 * iPhone: Apple's « Allow tracking » question is asked once, at the first launch; the answer is passed
 * to the SDK (setAdvertiserTrackingEnabled). Refused: Meta only receives anonymous, aggregated installs.
 * Everything is best effort: a build without the SDK, or a failure here, never blocks WIPP.
 */
import { AppState, Platform } from "react-native";

let started = false;

function whenOnScreen() {
  return new Promise<void>((resolve) => {
    if (AppState.currentState === "active") return resolve();
    const sub = AppState.addEventListener("change", (st) => {
      if (st !== "active") return;
      sub.remove();
      resolve();
    });
  });
}

/** Call once at startup. */
export async function startMetaAds() {
  if (started || (Platform.OS !== "ios" && Platform.OS !== "android")) return;
  started = true;
  try {
    const { Settings } = await import("react-native-fbsdk-next");
    if (Platform.OS === "ios") {
      const att = await import("expo-tracking-transparency");
      let perm = await att.getTrackingPermissionsAsync();
      if (perm.status === "undetermined") {
        // iOS only shows the question while the app is on screen; a short pause lets the first screen settle.
        await whenOnScreen();
        await new Promise((r) => setTimeout(r, 1500));
        await whenOnScreen();
        perm = await att.requestTrackingPermissionsAsync();
      }
      await Settings.setAdvertiserTrackingEnabled(perm.granted);
    }
    // Starts the SDK; with automatic events on, it reports the app activation (fb_mobile_activate_app) itself.
    Settings.initializeSDK();
  } catch {
    /* SDK missing in this build */
  }
}

/** A new WIPP account was just created. */
export async function logMetaRegistration(method: "phone" | "wipp" = "phone") {
  try {
    const { AppEventsLogger } = await import("react-native-fbsdk-next");
    AppEventsLogger.logEvent(AppEventsLogger.AppEvents.CompletedRegistration, {
      [AppEventsLogger.AppEventParams.RegistrationMethod]: method,
    });
  } catch {
    /* SDK missing in this build */
  }
}
