/* eslint-disable @typescript-eslint/no-require-imports -- bundled images */
/**
 * Event icon of the home screen (Noël, Saint-Valentin, …), chosen in the admin panel.
 * The images are shipped inside the build (plugins/withWippAppIcons.js); the server only says which one
 * is on right now. Asked when WIPP opens or comes back on screen.
 *  - iPhone: changed at once (iOS only allows it while the app is on screen, and shows its own alert).
 *  - Android: changed when WIPP leaves the screen — some launchers close the app when its entry changes.
 * Never during a call. Builds made before the icons existed ignore everything here.
 */
import { AppState, Platform } from "react-native";
import { getAppIcon, setAppIcon } from "wipp-touch-native";
import { WIPP_WEB_ORIGIN } from "./firebase-config";

export const APP_ICONS = {
  default: { label: "Normale", image: require("../../assets/icones-evenements/apercu/default.webp") },
  anneau: { label: "Anneau doré", image: require("../../assets/icones-evenements/apercu/anneau.webp") },
  noel_neige: { label: "Noël (neige)", image: require("../../assets/icones-evenements/apercu/noel_neige.webp") },
  noel_boule: { label: "Noël (boule)", image: require("../../assets/icones-evenements/apercu/noel_boule.webp") },
  jour_de_lan: { label: "Jour de l’an 2027", image: require("../../assets/icones-evenements/apercu/jour_de_lan.webp") },
  saint_valentin: { label: "Saint-Valentin", image: require("../../assets/icones-evenements/apercu/saint_valentin.webp") },
  femme_rouge: { label: "Journée de la femme (rouge)", image: require("../../assets/icones-evenements/apercu/femme_rouge.webp") },
  femme_violet: { label: "Journée de la femme (violet)", image: require("../../assets/icones-evenements/apercu/femme_violet.webp") },
  femme_hibiscus: { label: "Journée de la femme (hibiscus)", image: require("../../assets/icones-evenements/apercu/femme_hibiscus.webp") },
  paques: { label: "Pâques", image: require("../../assets/icones-evenements/apercu/paques.webp") },
  ramadan_aid: { label: "Ramadan / Aïd", image: require("../../assets/icones-evenements/apercu/ramadan_aid.webp") },
  canada: { label: "Fête du Canada", image: require("../../assets/icones-evenements/apercu/canada.webp") },
  cote_divoire: { label: "Indépendance Côte d’Ivoire", image: require("../../assets/icones-evenements/apercu/cote_divoire.webp") },
  halloween: { label: "Halloween", image: require("../../assets/icones-evenements/apercu/halloween.webp") },
  anniversaire: { label: "Anniversaire de WIPP", image: require("../../assets/icones-evenements/apercu/anniversaire.webp") },
  couronne: { label: "Couronne", image: require("../../assets/icones-evenements/apercu/couronne.webp") },
} as const;

export type AppIconKey = keyof typeof APP_ICONS;

let wanted: string | null = null;
let lastAsk = 0;
let started = false;

async function inCall() {
  try {
    const { useCallSession } = await import("./calls/session");
    return useCallSession.getState().session != null;
  } catch {
    return false;
  }
}

async function apply() {
  if (!wanted || !(wanted in APP_ICONS) || (await inCall())) return;
  const now = await getAppIcon();
  // null: build made before the event icons existed.
  if (now == null || now === wanted) return;
  await setAppIcon(wanted === "default" ? null : wanted);
}

async function ask() {
  if (Date.now() - lastAsk < 10 * 60_000) return;
  lastAsk = Date.now();
  try {
    const res = await fetch(`${WIPP_WEB_ORIGIN}/api/wipp/app-icon`);
    if (!res.ok) return;
    const data = (await res.json()) as { icon?: string };
    if (typeof data.icon === "string") wanted = data.icon;
  } catch {
    /* offline: keep the current icon */
  }
}

/** Call once at startup. */
export function startAppIconSync() {
  if (started) return;
  started = true;
  const onState = (st: string) => {
    if (st === "active") {
      void ask().then(() => (Platform.OS === "ios" ? apply() : undefined));
    } else if (st === "background" && Platform.OS === "android") {
      void apply();
    }
  };
  AppState.addEventListener("change", onState);
  // A few seconds after launch: not on top of the first screen, nor of a call that started the app.
  setTimeout(() => onState(AppState.currentState), 4000);
}

/** Admin panel: apply on this phone right away, without waiting for the next launch. */
export async function applyAppIconNow(key: string) {
  wanted = key;
  lastAsk = Date.now();
  await apply();
}
