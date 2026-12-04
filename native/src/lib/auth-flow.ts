import { tr } from "./tr";
import { confirmSmsCode, currentFirebaseUser, explainSmsError, hasPendingSms, sendSmsCode, signInWithServerToken, signOutFirebase, toE164, waitForFirebaseUser } from "./firebase-phone";
import { WIPP_WEB_ORIGIN } from "./firebase-config";
import { clearLinkedSession } from "./firebase-linked-session";
import { demoMe } from "./seed";
import { useWippStore } from "./store";

export type AuthMode = "signup" | "signin";

export { toE164 };

type Pending = {
  phone: string;
  mode: AuthMode;
  /** "termii": code sent by the WIPP server (Twilio Verify), checked by the server. */
  via?: "firebase" | "termii";
  /** Country chosen on the phone screen (kept so a restart can reopen the profile screen). */
  country?: string;
};

/**
 * Twilio accepts a code only once. After that, the Firebase sign-in for this number is the proof.
 * Without this, a second tap on « Continuer » (or a restart) asked Twilio again → « Code expiré ».
 */
let approved: { phone: string; token: string; at: number } | null = null;

async function alreadyVerified(phone: string) {
  const user = currentFirebaseUser() ?? (await waitForFirebaseUser().catch(() => null));
  return Boolean(phone && user?.phoneNumber === phone);
}

export type CodeChannel = "sms" | "whatsapp" | "voice";
type OtpConfig = { enabled: boolean; prefixes: string[]; whatsapp: boolean; voice: boolean };
let otpConfigCache: { at: number; value: OtpConfig } | null = null;

/** Which countries get their code from the WIPP server (Termii) instead of Firebase SMS. */
export async function otpConfig(): Promise<OtpConfig> {
  if (otpConfigCache && Date.now() - otpConfigCache.at < 5 * 60_000) return otpConfigCache.value;
  try {
    const res = await fetch(`${WIPP_WEB_ORIGIN}/api/wipp/auth/otp/config`);
    const value = (await res.json()) as OtpConfig;
    otpConfigCache = { at: Date.now(), value };
    return value;
  } catch {
    return { enabled: false, prefixes: [], whatsapp: false, voice: false };
  }
}

/** Ways to receive the code for this number (empty = the usual Firebase SMS only). */
export async function codeChannelsFor(rawPhone: string): Promise<CodeChannel[]> {
  const phone = toE164(rawPhone);
  // Fictional test numbers (+1 XXX 555-01XX) keep their fixed code in Firebase.
  if (phone && /^\+1\d{3}55501\d{2}$/.test(phone)) return [];
  const cfg = await otpConfig();
  if (!phone || !cfg.enabled || !cfg.prefixes.some((p) => phone.startsWith(p))) return [];
  // SMS first; WhatsApp and a voice call as other choices.
  return ["sms", ...(cfg.whatsapp ? (["whatsapp"] as const) : []), ...(cfg.voice ? (["voice"] as const) : [])];
}

async function otpCall<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${WIPP_WEB_ORIGIN}/api/wipp/auth/otp/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(json.message || tr("Le code n’a pas pu être envoyé. Réessaie."));
  return json;
}

let lastChannel: CodeChannel | null = null;
/** How the last code was sent (to tell the person where to look). */
export function lastCodeChannel(): CodeChannel | null {
  return pending?.via === "termii" ? lastChannel : null;
}

export function pendingVia(): "firebase" | "termii" | null {
  return pending?.via ?? null;
}

let pending: Pending | null = null;
let verifiedSignup: { phone: string } | null = null;

export function setVerifiedSignup(value: { phone: string }) {
  verifiedSignup = value;
}
export function getVerifiedSignup() {
  if (verifiedSignup) return verifiedSignup;
  // Lost (e.g. WIPP restarted): the Firebase sign-in with this number already proves the code was right.
  const phone = currentFirebaseUser()?.phoneNumber;
  return phone ? { phone } : null;
}

export async function startPhoneCode(rawPhone: string, mode: AuthMode, channel?: CodeChannel, country?: string): Promise<string | null> {
  const phone = toE164(rawPhone);
  if (!phone) return tr("Numéro invalide. Vérifie l'indicatif et le numéro.");
  country ??= pending?.phone === phone ? pending.country : undefined;
  approved = null;
  // Twilio Verify through the WIPP server (SMS first, else a voice call); Firebase SMS only when it is off.
  const channels = await codeChannelsFor(phone);
  if (channels.length) {
    try {
      const sent = await otpCall<{ channel?: CodeChannel }>("send", { phone, channel: channel ?? channels[0] });
      // The server may switch WhatsApp to SMS when WhatsApp fails.
      lastChannel = sent.channel ?? channel ?? channels[0];
      pending = { phone, mode, via: "termii", country };
      rememberPending();
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : tr("Le code n’a pas pu être envoyé. Réessaie.");
    }
  }
  try {
    await sendSmsCode(phone);
    pending = { phone, mode, via: "firebase", country };
    return null;
  } catch (err) {
    console.warn("[wipp] sms send failed", err);
    return explainSmsError(err);
  }
}

export function pendingPhone(): string | null {
  return pending?.phone ?? null;
}

export function pendingHasSms(): boolean {
  return hasPendingSms();
}

export function pendingMode(): AuthMode | null {
  return pending?.mode ?? null;
}

export async function verifyPhoneCode(code: string): Promise<{ phone: string } | { error: string }> {
  if (!pending) return { error: tr("Code expiré. Renvoie un nouveau code.") };
  // Code already accepted for this number (second tap, or WIPP restarted): do not check it again.
  if (await alreadyVerified(pending.phone)) return { phone: pending.phone };
  if (pending.via === "termii") {
    try {
      // Accepted by Twilio but the Firebase sign-in failed (network…): retry with the same token (valid 1 h).
      let token = approved?.phone === pending.phone && Date.now() - approved.at < 50 * 60_000 ? approved.token : null;
      if (!token) {
        token = (await otpCall<{ token: string }>("verify", { phone: pending.phone, code })).token;
        approved = { phone: pending.phone, token, at: Date.now() };
      }
      await signInWithServerToken(token);
      if (!currentFirebaseUser()) return { error: tr("Connexion impossible. Appuie de nouveau sur « Continuer ».") };
      return { phone: pending.phone };
    } catch (err) {
      return { error: err instanceof Error ? err.message : tr("Code incorrect ou expiré.") };
    }
  }
  if (!hasPendingSms()) {
    return {
      error:
        tr("Aucun SMS n’a été envoyé. Ce n’est pas ton code WIPP (QR / 6 chiffres pour te connecter à quelqu’un). Demande un texto, puis entre le code reçu."),
    };
  }
  try {
    await confirmSmsCode(code);
    if (!currentFirebaseUser()) {
      return { error: tr("Code SMS incorrect ou expiré. Utilise le dernier texto reçu — pas ton code WIPP.") };
    }
    return { phone: pending.phone };
  } catch {
    return { error: tr("Code SMS incorrect ou expiré. Utilise le dernier texto reçu — pas ton code WIPP.") };
  }
}

const PENDING_KEY = "wipp_pending_code";

/** Keeps the code in progress, so coming back after a phone call reopens the code screen. */
function rememberPending() {
  if (!pending) return;
  void import("expo-secure-store")
    .then((S) => S.setItemAsync(PENDING_KEY, JSON.stringify({ ...pending, channel: lastChannel, at: Date.now() })))
    .catch(() => undefined);
}

/**
 * After the app was closed during sign-up / sign-in (called only when this number has no WIPP account yet):
 * - code already accepted (Firebase signed in with this number, less than a day ago): « profile », the profile screen;
 * - code still waiting (less than 10 minutes): « code », the code screen;
 * - otherwise null.
 */
export async function restorePendingCode(): Promise<{ screen: "code" | "profile"; phone: string; country?: string } | null> {
  try {
    const S = await import("expo-secure-store");
    const raw = await S.getItemAsync(PENDING_KEY);
    const saved = raw ? (JSON.parse(raw) as Pending & { channel?: CodeChannel | null; at: number }) : null;
    const current = pending ?? saved;
    if (!current?.phone) return null;
    const age = saved ? Date.now() - saved.at : 0;
    if (age < 24 * 3600_000 && (await alreadyVerified(current.phone))) {
      // The code was accepted before the restart: never ask for it again, finish the profile.
      pending = { phone: current.phone, mode: "signup", via: current.via, country: current.country };
      verifiedSignup = { phone: current.phone };
      return { screen: "profile", phone: current.phone, country: current.country };
    }
    if (pending) return { screen: "code", phone: pending.phone, country: pending.country };
    if (!saved || saved.via !== "termii" || age > 10 * 60_000) {
      await S.deleteItemAsync(PENDING_KEY);
      return null;
    }
    pending = { phone: saved.phone, mode: saved.mode, via: "termii", country: saved.country };
    lastChannel = saved.channel ?? null;
    return { screen: "code", phone: saved.phone, country: saved.country };
  } catch {
    return null;
  }
}

/** « Se connecter » with a number that has no account yet (code already accepted): continue as a sign-up. */
export function continueAsSignup(phone: string) {
  if (pending) pending = { ...pending, mode: "signup" };
  verifiedSignup = { phone };
  rememberPending();
}

export function clearPending() {
  void import("expo-secure-store").then((S) => S.deleteItemAsync(PENDING_KEY)).catch(() => undefined);
  pending = null;
  verifiedSignup = null;
}

/** Leave the current phone session so a new account can collect its own name, username and photo. */
export async function startFreshSignup() {
  pending = { phone: "", mode: "signup" };
  verifiedSignup = null;
  try {
    await signOutFirebase();
  } catch {
    /* no firebase user yet */
  }
  try {
    await clearLinkedSession();
  } catch {
    /* nothing cached */
  }
  const blank = demoMe();
  useWippStore.setState({
    onboarded: false,
    serverUsername: null,
    serverProfileId: null,
    pendingSignup: { mode: "signup", country: useWippStore.getState().pendingSignup.country ?? "CI" },
    me: {
      ...blank,
      firstName: "",
      lastName: "",
      displayName: "",
      username: "",
      avatar: "",
      phone: "",
      email: "",
      bio: "",
    },
  });
}
