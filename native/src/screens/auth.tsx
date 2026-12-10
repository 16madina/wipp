import { requestPhotoPickerAccess } from "../lib/photo-access";
import { LinearGradient } from "expo-linear-gradient";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { ActivityIndicator, Alert, Animated, Dimensions, FlatList, InputAccessoryView, Keyboard, Modal, Platform, Pressable, StatusBar, Text, TextInput, useWindowDimensions, View, type KeyboardEvent } from "react-native";
import { useVideoPlayer, VideoView } from "expo-video";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowRight, Camera, Check, ChevronDown, ChevronLeft, Pencil } from "lucide-react-native";
import { signinOtp, signupPhone, usernameAvailable } from "../lib/auth-api";
import {
  clearPending,
  continueAsSignup,
  getVerifiedSignup,
  pendingMode,
  pendingPhone,
  setVerifiedSignup,
  startFreshSignup,
  startPhoneCode,
  codeChannelsFor,
  lastCodeChannel,
  type CodeChannel,
  toE164,
  verifyPhoneCode,
} from "../lib/auth-flow";
import { COUNTRIES, DEFAULT_COUNTRY, countryById, flagEmoji, flagUri, type Country } from "../lib/countries";
import { enterLinkedProfile } from "../lib/enter-session";
import {
  authLogin,
  authPhone,
  authProfileBg,
  authMascotAnim,
  authSms,
  authWelcome,
  brandOfficial,
  logoGold,
  wippSrc,
} from "../lib/assets";
import { haptic } from "../lib/haptics";
import type { I18nKey } from "../lib/i18n";
import { useT, useWippStore } from "../lib/store";
import { palettes } from "../theme";

/** Écran immersif (photo, vidéo, caméra ou appel) : toujours en couleurs sombres, quel que soit le thème. */
const colors = palettes.dark;
import { Press, SafeTop } from "../components/ui";
import { tr } from "../lib/tr";

const ONB: { kind: "tap" | "globe" | "privacy" | "together"; title: I18nKey; accent: I18nKey; body: I18nKey }[] = [
  { kind: "tap", title: "onb1Title", accent: "onb1Accent", body: "onb1Body" },
  { kind: "globe", title: "onb3Title", accent: "onb3Accent", body: "onb3Body" },
  { kind: "privacy", title: "onb2Title", accent: "onb2Accent", body: "onb2Body" },
  { kind: "together", title: "onb4Title", accent: "onb4Accent", body: "onb4Body" },
];

type Measurable = { measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => void };

function Artwork({ source, children, fit = "fill", imageTop = 0 }: { source: number; fit?: "fill" | "cover"; imageTop?: number; children?: ReactNode | ((reveal: (target: Measurable | null, footer?: Measurable | null) => void) => ReactNode) }) {
  const insets = useSafeAreaInsets();
  const active = useRef<Measurable | null>(null);
  const activeFooter = useRef<Measurable | null>(null);
  const keyboardTop = useRef<number | null>(null);
  const currentShift = useRef(0);
  const translateY = useRef(new Animated.Value(0)).current;

  // Layout of each field measured once, at rest (never mid-animation): re-measuring while the
  // screen slides gave a wrong position each time the keyboard height changed a little
  // (QuickType bar, « Code de Messages »…), so the form bounced up and down.
  const baseOf = useRef(new Map<Measurable, { top: number; bottom: number }>());

  const animateTo = useCallback((next: number, duration = 220) => {
    if (Math.abs(next - currentShift.current) < 2) return;
    currentShift.current = next;
    Animated.timing(translateY, {
      toValue: next,
      duration,
      useNativeDriver: true,
    }).start();
  }, [translateY]);

  const applyShift = useCallback((base: { top: number; bottom: number }, duration: number) => {
    const top = keyboardTop.current;
    if (top == null) return;
    const gap = 12;
    const requiredShift = Math.min(0, top - gap - base.bottom);
    const safeShift = Math.max(requiredShift, insets.top + gap - base.top);
    animateTo(safeShift, duration);
  }, [animateTo, insets.top]);

  const revealActive = useCallback((duration = 220) => {
    const target = active.current;
    const footer = activeFooter.current;
    if (!target || keyboardTop.current == null) return;
    const known = baseOf.current.get(target);
    if (known) {
      applyShift(known, duration);
      return;
    }
    // Stop any slide first, so the measure and the real offset match.
    translateY.stopAnimation((live) => {
      currentShift.current = live;
      // Android measures from below the status bar, but the keyboard top is counted from the top of the
      // screen: without the status bar height the form moved ~32 dp too little and the keyboard hid half
      // of the number field.
      const bar = Platform.OS === "android" ? (StatusBar.currentHeight ?? 0) : 0;
      target.measureInWindow((_x, y, _width, height) => {
        const base = { top: y + bar - live, bottom: y + bar - live + height };
        if (!footer) {
          baseOf.current.set(target, base);
          applyShift(base, duration);
          return;
        }
        // Android: also lift the « Continuer » button above the keyboard (the field stays visible on top).
        footer.measureInWindow((_fx, fy, _fw, fh) => {
          const withFooter = { top: base.top, bottom: Math.max(base.bottom, fy + bar - live + fh) };
          baseOf.current.set(target, withFooter);
          applyShift(withFooter, duration);
        });
      });
    });
  }, [applyShift, translateY]);

  useEffect(() => {
    const onFrame = (event: KeyboardEvent) => {
      let next = event.endCoordinates.screenY;
      // Android 11+ with WIPP drawn edge to edge: the reported top of the keyboard is often the bottom of
      // the screen (so nothing moved and the number field stayed under the keyboard). Its height is right:
      // the keyboard starts « height » above the navigation bar.
      if (Platform.OS === "android" && event.endCoordinates.height > 0) {
        const fromHeight = Dimensions.get("screen").height - insets.bottom - event.endCoordinates.height;
        next = Math.min(next, fromHeight);
      }
      if (keyboardTop.current != null && Math.abs(next - keyboardTop.current) < 1) return;
      keyboardTop.current = next;
      requestAnimationFrame(() => revealActive(event.duration || 220));
    };
    const onHide = (event: KeyboardEvent) => {
      keyboardTop.current = null;
      animateTo(0, event.duration || 220);
    };
    const frameEvent = Platform.OS === "ios" ? "keyboardWillChangeFrame" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const frameSub = Keyboard.addListener(frameEvent, onFrame);
    const hideSub = Keyboard.addListener(hideEvent, onHide);
    return () => {
      frameSub.remove();
      hideSub.remove();
    };
  }, [animateTo, revealActive, insets.bottom]);

  const reveal = useCallback((target: Measurable | null, footer?: Measurable | null) => {
    if (active.current === target && keyboardTop.current != null) return;
    active.current = target;
    // iPhone is validated as is (its keyboard bar has « OK »): the footer is used on Android only.
    activeFooter.current = Platform.OS === "android" ? footer ?? null : null;
    requestAnimationFrame(() => revealActive());
  }, [revealActive]);

  // Android draws WIPP under the navigation bar: the screens placed in % of the height put « Continuer »
  // under it on shorter phones. On Android the picture and the form stop above the bar.
  const bottomBar = Platform.OS === "android" ? insets.bottom : 0;

  return (
    <View style={{ flex: 1, backgroundColor: imageTop ? "#000" : colors.bg }}>
      <Image
        pointerEvents="none"
        source={source}
        style={{ position: "absolute", zIndex: 0, top: imageTop, left: 0, right: 0, bottom: bottomBar }}
        contentFit={fit}
      />
      <Animated.View style={{ flex: 1, marginBottom: bottomBar, zIndex: 1, elevation: 2, transform: [{ translateY }] }}>
        {Platform.OS === "web" ? (
          // On web, the wrapping Pressable fires after a click inside a TextInput and blurs it.
          <View style={{ flex: 1 }}>{typeof children === "function" ? children(reveal) : children}</View>
        ) : (
          <Pressable onPress={() => Keyboard.dismiss()} style={{ flex: 1 }}>
            {typeof children === "function" ? children(reveal) : children}
          </Pressable>
        )}
      </Animated.View>
    </View>
  );
}

/**
 * Back arrow of the sign-in screens: white on a dark disc (readable on every artwork and theme),
 * drawn above everything. « J’ai déjà un compte » REPLACES the welcome screen, so there is nothing
 * to pop: go back to the welcome screen instead (before, the arrow did nothing).
 */
function AuthBack() {
  const insets = useSafeAreaInsets();
  return (
    <Pressable
      accessibilityLabel={tr("Retour")}
      hitSlop={12}
      onPress={() => {
        const { stack, pop, replace } = useWippStore.getState();
        if (stack.length > 1) pop();
        else replace({ name: "welcome" });
      }}
      style={{ position: "absolute", top: insets.top + 6, left: 12, zIndex: 50, elevation: 50, width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(0,0,0,0.55)", borderWidth: 1, borderColor: "rgba(255,255,255,0.25)", alignItems: "center", justifyContent: "center" }}
    >
      <ChevronLeft size={24} color="#fff" strokeWidth={2.5} />
    </Pressable>
  );
}

/** Français / English, at the top right of the first screens: the whole app follows. */
function LangToggle() {
  const insets = useSafeAreaInsets();
  const language = useWippStore((s) => s.language);
  const setLanguage = useWippStore((s) => s.setLanguage);
  return (
    <View style={{ position: "absolute", top: insets.top + 8, right: 12, zIndex: 60, elevation: 60, flexDirection: "row", padding: 3, borderRadius: 999, backgroundColor: "rgba(0,0,0,0.6)", borderWidth: 1, borderColor: "rgba(255,255,255,0.22)" }}>
      {(["fr", "en"] as const).map((id) => {
        const on = language === id;
        return (
          <Pressable
            key={id}
            accessibilityLabel={id === "fr" ? tr("Français") : "English"}
            accessibilityState={{ selected: on }}
            hitSlop={6}
            onPress={() => {
              if (!on) setLanguage(id);
            }}
            style={{ minWidth: 40, height: 30, paddingHorizontal: 10, borderRadius: 999, alignItems: "center", justifyContent: "center", backgroundColor: on ? "#F7C52B" : "transparent" }}
          >
            <Text style={{ fontSize: 13, fontFamily: "Inter_700Bold", color: on ? "#0a0a0d" : "#fff" }}>{id.toUpperCase()}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Abs({
  t,
  l,
  h,
  w,
  children,
}: {
  t: number;
  l: number;
  h?: number;
  w: number;
  children?: ReactNode;
}) {
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        top: `${t}%`,
        left: `${l}%`,
        height: h == null ? undefined : `${h}%`,
        width: `${w}%`,
        overflow: "visible",
      }}
    >
      {children}
    </View>
  );
}

function Flag({ id, size = 16 }: { id: string; size?: number }) {
  return (
    <View style={{ width: size * 1.5, height: size, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ position: "absolute", fontSize: size * 0.9, lineHeight: size }}>{flagEmoji(id)}</Text>
      <Image source={{ uri: flagUri(id) }} style={{ width: "100%", height: "100%", borderRadius: 2 }} contentFit="cover" />
    </View>
  );
}

function CountrySheet({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (country: Country) => void;
}) {
  return (
    <Modal visible={open} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" }}>
        <Pressable
          onPress={() => {}}
          style={{ maxHeight: "55%", backgroundColor: colors.navy, borderTopLeftRadius: 16, borderTopRightRadius: 16 }}
        >
          <Text style={{ color: colors.fg, fontFamily: "Inter_600SemiBold", fontSize: 16, padding: 16 }}>{tr("Pays")}</Text>
          <FlatList
            data={COUNTRIES}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => (
              <Pressable
                onPress={() => {
                  onPick(item);
                  onClose();
                }}
                style={{ paddingHorizontal: 16, paddingVertical: 14, flexDirection: "row", alignItems: "center", gap: 10 }}
              >
                <Flag id={item.id} />
                <Text style={{ flex: 1, color: colors.fg, fontSize: 15 }}>{item.fr}</Text>
                <Text style={{ color: colors.muted, fontSize: 15 }}>{item.dial}</Text>
              </Pressable>
            )}
          />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function nationalToE164(country: Country, phone: string) {
  let digits = phone.replace(/\D/g, "");
  const dialDigits = country.dial.replace(/\D/g, "");
  if (digits.startsWith(`00${dialDigits}`)) digits = digits.slice(2 + dialDigits.length);
  else if (digits.startsWith(dialDigits) && digits.length > dialDigits.length + 6) digits = digits.slice(dialDigits.length);
  // Côte d'Ivoire : les 10 chiffres gardent le 0. +225 07… et non +225 7…
  if (country.id === "CI") {
    if (digits.length === 9 && !digits.startsWith("0")) digits = `0${digits}`;
  } else {
    digits = digits.replace(/^0+/, "");
  }
  return toE164(`${country.dial}${digits}`);
}

/** "+15145550101" -> "+1 (514) 555-0101", "+2250700000000" -> "+225 07 00 00 00 00". */
function prettyPhone(e164: string) {
  const nanp = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  if (nanp) return `+1 (${nanp[1]}) ${nanp[2]}-${nanp[3]}`;
  const ci = /^\+225(\d{10})$/.exec(e164);
  if (ci) return `+225 ${ci[1].replace(/(\d{2})(?=\d)/g, "$1 ")}`;
  return e164;
}

function phonePlaceholder(country: Country) {
  // Zeros only: a real-looking number made people type it as is.
  if (country.id === "CI") return "00 00 00 00 00";
  if (country.dial === "+1") return "(000) 000-0000";
  return "000 000 0000";
}

/** Keep every auth action reachable while an iOS keyboard is open. */
function KeyboardDone({ nativeID }: { nativeID: string }) {
  if (Platform.OS !== "ios") return null;
  return (
    <InputAccessoryView nativeID={nativeID}>
      <View style={{ height: 46, paddingHorizontal: 16, backgroundColor: "#171A22", borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.14)", alignItems: "flex-end", justifyContent: "center" }}>
        <Pressable accessibilityLabel={tr("Fermer le clavier")} onPress={() => Keyboard.dismiss()} hitSlop={12}>
          <Text style={{ color: colors.accent, fontFamily: "Inter_600SemiBold", fontSize: 16 }}>{tr("Terminé")}</Text>
        </Pressable>
      </View>
    </InputAccessoryView>
  );
}

function CheckLine({
  checked,
  onToggle,
  labelStart,
  linkA,
  onA,
  mid,
  linkB,
  onB,
  end,
}: {
  checked: boolean;
  onToggle: (v: boolean) => void;
  labelStart: string;
  linkA: string;
  onA: () => void;
  mid?: string;
  linkB?: string;
  onB?: () => void;
  end: string;
}) {
  return (
    <Pressable
      onPress={() => onToggle(!checked)}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 1 }}
    >
      <View
        style={{
          width: 18,
          height: 18,
          borderRadius: 5,
          marginTop: 1,
          backgroundColor: checked ? colors.accent : "rgba(255,255,255,0.12)",
          borderWidth: checked ? 0 : 1.5,
          borderColor: "rgba(255,255,255,0.55)",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {checked ? <Check size={12} color={colors.accentFg} strokeWidth={3} /> : null}
      </View>
      <Text style={{ flex: 1, fontSize: 10, lineHeight: 13, color: colors.muted }}>
        {labelStart}
        <Text onPress={onA} style={{ color: colors.accent, fontFamily: "Inter_500Medium", textDecorationLine: "underline" }}>
          {linkA}
        </Text>
        {mid}
        {linkB && onB ? (
          <Text onPress={onB} style={{ color: colors.accent, fontFamily: "Inter_500Medium", textDecorationLine: "underline" }}>
            {linkB}
          </Text>
        ) : null}
        {end}
      </Text>
    </Pressable>
  );
}

// Browsers draw an orange focus ring around inputs on web: the field border is enough.
const noWebOutline = (Platform.OS === "web" ? { outlineStyle: "none", outlineWidth: 0 } : {}) as object;

function ContinueHit({
  ready,
  busy,
  label,
  onPress,
  solid,
}: {
  ready: boolean;
  busy: boolean;
  label: string;
  onPress: () => void;
  /** Draw the yellow button (backgrounds without a baked-in button). */
  solid?: boolean;
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      disabled={busy || !ready}
      onPress={onPress}
      style={{
        flex: 1,
        borderRadius: 999,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: ready ? (solid ? colors.accent : "transparent") : "#3a404c",
      }}
    >
      {busy ? (
        <ActivityIndicator color={solid ? "#0b1220" : colors.accent} />
      ) : ready ? (
        solid ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Text style={{ color: "#0b1220", fontSize: 17, fontFamily: "Inter_700Bold" }}>{label}</Text>
            <ArrowRight size={20} color="#0b1220" />
          </View>
        ) : null
      ) : (
        <Text style={{ color: "rgba(247,249,252,0.62)", fontSize: 16, fontFamily: "Inter_600SemiBold" }}>{label}</Text>
      )}
    </Pressable>
  );
}

export function SplashScreen() {
  return <View style={{ flex: 1, backgroundColor: colors.introBg }} />;
}

/** Grok animations (text cut off: the app writes the title). Slides without one keep the picture. */
const ONB_VIDEO: Partial<Record<(typeof ONB)[number]["kind"], number>> = {
  tap: require("../../assets/onboarding/tap.mp4"),
  globe: require("../../assets/onboarding/globe.mp4"),
  privacy: require("../../assets/onboarding/privacy.mp4"),
  together: require("../../assets/onboarding/together.mp4"),
};

/** Videos that already draw « Retour / Suivant » at the bottom. */
/** Videos that already draw « Retour / Suivant »: where the buttons are, as a fraction of the video height. */
const ONB_DRAWN_BUTTONS: Partial<Record<(typeof ONB)[number]["kind"], { top: number; bottom: number }>> = {
  tap: { top: 0.86, bottom: 0.97 },
  globe: { top: 0.85, bottom: 0.97 },
  together: { top: 0.82, bottom: 0.94 },
};
/** Width / height of each encoded video (assets/onboarding). */
const ONB_RATIO: Record<(typeof ONB)[number]["kind"], number> = { tap: 720 / 1452, globe: 720 / 1264, privacy: 720 / 1280, together: 720 / 1452 };

function OnbVideo({ source }: { source: number }) {
  const player = useVideoPlayer(source, (p) => {
    p.loop = true;
    p.muted = true;
    p.play();
  });
  return <VideoView player={player} style={{ width: "100%", height: "100%" }} contentFit="fill" nativeControls={false} allowsFullscreen={false} allowsPictureInPicture={false} />;
}

export function OnboardingScreen() {
  const t = useT();
  const replace = useWippStore((s) => s.replace);
  const insets = useSafeAreaInsets();
  const [page, setPage] = useState(0);
  const slide = ONB[page];
  const last = page >= ONB.length - 1;
  const video = ONB_VIDEO[slide.kind];
  // Grok's videos already draw the title, dots and buttons: the video fills the screen as made,
  // and invisible zones over its drawn buttons work. Slides without drawn buttons get real ones.
  const drawn = ONB_DRAWN_BUTTONS[slide.kind];
  const next = () => {
    haptic("select");
    if (last) replace({ name: "welcome" });
    else setPage((p) => p + 1);
  };
  const back = () => setPage((p) => Math.max(0, p - 1));
  // The whole video, never cropped: as wide as the screen, centered (thin black bands if needed).
  const [box, setBox] = useState({ w: 0, h: 0 });
  const ratio = ONB_RATIO[slide.kind];
  const vw = box.h ? Math.min(box.w, box.h * ratio) : 0;
  const vh = vw / ratio;
  const vtop = Math.max(0, (box.h - vh) / 2);
  const vleft = (box.w - vw) / 2;

  return (
    <View style={{ flex: 1, backgroundColor: "#000" }} onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {video && vw ? (
        <View style={{ position: "absolute", top: vtop, left: vleft, width: vw, height: vh }}>
          <OnbVideo key={slide.kind} source={video} />
        </View>
      ) : null}
      <View pointerEvents="none" style={{ position: "absolute", top: insets.top + 6, left: 0, right: 0, alignItems: "center" }}>
        <Image source={logoGold} style={{ width: 92, height: 34 }} contentFit="contain" />
      </View>
      {drawn ? (
        <View style={{ position: "absolute", left: vleft, width: vw, top: vtop + vh * drawn.top, height: vh * (drawn.bottom - drawn.top), flexDirection: "row" }}>
          <Press accessibilityLabel={t("back")} disabled={page === 0} onPress={back} style={{ flex: 1 }} />
          <Press accessibilityLabel={last ? t("start") : t("next")} onPress={next} style={{ flex: 1.2 }} />
        </View>
      ) : (
        <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 22, paddingBottom: Math.max(insets.bottom, 12) + (last ? 10 : 40) }}>
          <View style={{ flexDirection: "row", justifyContent: "center", gap: 2, marginBottom: 8 }}>
            {ONB.map((_, i) => (
              <Press key={i} onPress={() => setPage(i)} style={{ width: 22, height: 30, alignItems: "center", justifyContent: "center" }}>
                <View style={{ height: 7, width: i === page ? 22 : 7, borderRadius: 99, backgroundColor: i === page ? colors.accent : "rgba(255,255,255,0.22)" }} />
              </Press>
            ))}
          </View>
          <View style={{ flexDirection: "row", gap: 12 }}>
            <Press onPress={back} style={{ flex: 1, height: 48, borderRadius: 999, backgroundColor: "#121722", borderWidth: 1, borderColor: "rgba(255,255,255,0.12)", alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: "#fff", fontSize: 15, fontFamily: "Inter_600SemiBold" }}>{t("back")}</Text>
            </Press>
            <Press onPress={next} style={{ flex: 1.2, height: 48, borderRadius: 999, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 6 }}>
              <Text style={{ color: colors.accentFg, fontSize: 15, fontFamily: "Inter_600SemiBold" }}>{last ? t("start") : t("next")}</Text>
              <ArrowRight size={16} color={colors.accentFg} />
            </Press>
          </View>
        </View>
      )}
      {/* « Passer » at the bottom, centred under Retour / Commencer: easier to reach than the top corner. */}
      {last ? null : (
        <Press
          accessibilityLabel={t("skip")}
          onPress={() => replace({ name: "welcome" })}
          style={{ position: "absolute", left: 0, right: 0, alignItems: "center", ...(drawn ? { top: Math.min(vtop + vh * drawn.bottom + 4, box.h - insets.bottom - 40) } : { bottom: Math.max(insets.bottom, 12) - 6 }) }}
        >
          <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 14, fontFamily: "Inter_600SemiBold", paddingHorizontal: 16, paddingVertical: 10 }}>{t("skip")}</Text>
        </Press>
      )}
    </View>
  );
}

export function WelcomeScreen() {
  const push = useWippStore((s) => s.push);
  const replace = useWippStore((s) => s.replace);
  const english = useWippStore((s) => s.language) === "en";
  const win = useWindowDimensions();
  return (
    <Artwork source={authWelcome}>
      {/* The picture carries its texts in French. In English, real texts and buttons are drawn over them. */}
      {english ? (
        <>
          <Abs t={17.6} l={18} h={13.2} w={64}>
            <View pointerEvents="none" style={{ flex: 1, borderRadius: 20, backgroundColor: "rgba(6,7,12,0.93)", alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: "#fff", fontSize: win.width * 0.078, lineHeight: win.width * 0.092, fontFamily: "Inter_700Bold", textAlign: "center" }}>
                Come closer.{"\n"}Connect.{"\n"}
                <Text style={{ color: "#F7C52B" }}>That’s WIPP.</Text>
              </Text>
            </View>
          </Abs>
          <Abs t={70.7} l={5} h={7} w={90}>
            <View pointerEvents="none" style={{ flex: 1, borderRadius: 999, backgroundColor: "#F7C52B", alignItems: "center", justifyContent: "center", flexDirection: "row" }}>
              <Text style={{ color: "#0a0a0d", fontSize: 17, fontFamily: "Inter_600SemiBold" }}>Create an account</Text>
              <View style={{ position: "absolute", right: 22 }}><ArrowRight size={20} color="#0a0a0d" /></View>
            </View>
          </Abs>
          <Abs t={79.3} l={5} h={7} w={90}>
            <View pointerEvents="none" style={{ flex: 1, borderRadius: 999, backgroundColor: "#07080c", borderWidth: 1.5, borderColor: "#F7C52B", alignItems: "center", justifyContent: "center", flexDirection: "row" }}>
              <Text style={{ color: "#fff", fontSize: 17, fontFamily: "Inter_500Medium" }}>I already have an account</Text>
              <View style={{ position: "absolute", right: 22 }}><ArrowRight size={20} color="#fff" /></View>
            </View>
          </Abs>
          <Abs t={87.2} l={4} h={7.6} w={92}>
            <View pointerEvents="none" style={{ flex: 1, backgroundColor: "#050609", alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: "rgba(255,255,255,0.72)", fontSize: 13, lineHeight: 20, textAlign: "center" }}>
                By continuing, you accept the <Text style={{ color: "#F7C52B", textDecorationLine: "underline" }}>Terms of Use</Text>{"\n"}and the <Text style={{ color: "#F7C52B", textDecorationLine: "underline" }}>Privacy Policy</Text>.
              </Text>
            </View>
          </Abs>
        </>
      ) : null}
      <LangToggle />
      <Abs t={70.7} l={5} h={7} w={90}>
        <Pressable
          accessibilityLabel={tr("Créer un compte")}
          onPress={() => {
            void startFreshSignup().then(() => push({ name: "phone-entry" }));
          }}
          style={{ flex: 1 }}
        />
      </Abs>
      <Abs t={79.3} l={5} h={7} w={90}>
        <Pressable accessibilityLabel={tr("J’ai déjà un compte")} onPress={() => replace({ name: "login" })} style={{ flex: 1 }} />
      </Abs>
      <Abs t={88} l={48} h={3.5} w={35}>
        <Pressable accessibilityLabel={tr("Conditions d’utilisation")} onPress={() => push({ name: "legal", doc: "terms" })} style={{ flex: 1 }} />
      </Abs>
      <Abs t={91} l={32} h={3.5} w={43}>
        <Pressable accessibilityLabel={tr("Politique de confidentialité")} onPress={() => push({ name: "legal", doc: "privacy" })} style={{ flex: 1 }} />
      </Abs>
    </Artwork>
  );
}

export function PhoneEntryScreen() {
  const pop = useWippStore((s) => s.pop);
  const push = useWippStore((s) => s.push);
  const [country, setCountry] = useState(DEFAULT_COUNTRY);
  const [menuOpen, setMenuOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [legal, setLegal] = useState(false);
  const [adult, setAdult] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const phoneBlockRef = useRef<View>(null);
  const continueRef = useRef<View>(null);
  const [phoneFocused, setPhoneFocused] = useState(false);
  const phoneAccessoryId = "wipp-phone-entry-keyboard";

  async function continueWithPhone() {
    Keyboard.dismiss();
    if (!legal || !adult || busy) return;
    const normalized = nationalToE164(country, phone);
    if (!normalized) {
      setError(tr("Entre un numéro de téléphone valide."));
      return;
    }
    setBusy(true);
    const smsError = await startPhoneCode(normalized, "signup", undefined, country.id);
    setBusy(false);
    if (smsError) {
      setError(smsError);
      return;
    }
    useWippStore.setState((s) => ({ pendingSignup: { ...s.pendingSignup, phone: normalized, country: country.id, mode: "signup" } }));
    setError("");
    push({ name: "sms-reference" });
  }

  return (
    <Artwork source={authPhone}>
      {(reveal) => <>
      {/* The background is decor only (title included): logo and form are drawn here. */}
      <Abs t={4.5} l={32} h={7} w={36}>
        <Image source={logoGold} style={{ width: "100%", height: "100%" }} contentFit="contain" />
      </Abs>
      <Abs t={63.5} l={3} h={34.5} w={94}>
        <View pointerEvents="none" style={{ flex: 1, borderRadius: 24, backgroundColor: "rgba(5,8,18,0.86)", borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" }} />
      </Abs>
      <AuthBack />
      <LangToggle />
      {/* The title is part of the picture, in French: in English it is drawn over it. */}
      {useWippStore.getState().language === "en" ? (
        <Abs t={14.2} l={6} h={14} w={88}>
          <View pointerEvents="none" style={{ flex: 1, borderRadius: 20, backgroundColor: "rgba(4,7,16,0.94)", alignItems: "center", justifyContent: "center", paddingHorizontal: 10 }}>
            <Text style={{ color: "#fff", fontSize: 24, fontFamily: "Inter_700Bold", textAlign: "center" }}>
              Your <Text style={{ color: "#F7C52B" }}>phone number</Text>
            </Text>
            <Text style={{ marginTop: 6, color: "rgba(255,255,255,0.85)", fontSize: 15, lineHeight: 21, textAlign: "center" }}>We will send you a code by SMS{"\n"}to verify your number.</Text>
          </View>
        </Abs>
      ) : null}
      <Abs t={65} l={7} h={9.5} w={86}>
        <View ref={phoneBlockRef} style={{ flex: 1 }}>
          <Text style={{ color: colors.fg, fontSize: 15, fontFamily: "Inter_500Medium", marginBottom: 7 }}>{tr("Numéro de téléphone")}</Text>
          <View style={{ flex: 1, minHeight: 54, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 8, borderRadius: 18, borderWidth: 1.5, borderColor: "rgba(255,255,255,0.48)", backgroundColor: "rgba(9,15,28,0.94)" }}>
            <Pressable
              accessibilityLabel={tr("Pays : {0} ({1})", country.fr, country.dial)}
              onPress={() => setMenuOpen(true)}
              hitSlop={8}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 4 }}
            >
              <Flag id={country.id} size={15} />
              <Text style={{ color: colors.fg, fontSize: 15, fontFamily: "Inter_500Medium" }}>{country.dial}</Text>
              <ChevronDown size={14} color={colors.muted} />
            </Pressable>
            <TextInput
              onFocus={() => {
                setPhoneFocused(true);
                reveal(phoneBlockRef.current, continueRef.current);
              }}
              onBlur={() => setPhoneFocused(false)}
              value={phone}
              onChangeText={(v) => {
                setPhone(v);
                setError("");
              }}
              keyboardType="phone-pad"
              inputAccessoryViewID={Platform.OS === "ios" ? phoneAccessoryId : undefined}
              returnKeyType="done"
              onSubmitEditing={() => Keyboard.dismiss()}
              placeholder={phoneFocused ? "" : phonePlaceholder(country)}
              placeholderTextColor={colors.muted}
              underlineColorAndroid="transparent"
              textAlignVertical="center"
              style={{ flex: 1, height: "100%", color: colors.fg, fontSize: 16, padding: 0, margin: 0, backgroundColor: "transparent", includeFontPadding: false, ...noWebOutline }}
            />
          </View>
        </View>
      </Abs>
      <Abs t={76.3} l={8} w={84}>
        <View style={{ gap: 10 }}>
        <CheckLine
          checked={legal}
          onToggle={setLegal}
          labelStart={tr("En continuant, j’accepte les ")}
          linkA={tr("conditions d’utilisation")}
          onA={() => push({ name: "legal", doc: "terms" })}
          mid={tr(" et les ")}
          linkB={tr("politiques de confidentialité")}
          onB={() => push({ name: "legal", doc: "privacy" })}
          end="."
        />
        <CheckLine checked={adult} onToggle={setAdult} labelStart={tr("Je reconnais avoir ")} linkA={tr("18 ans et plus")} onA={() => push({ name: "legal", doc: "age" })} end="." />
        </View>
      </Abs>
      {error ? (
        <Abs t={85.3} l={10} h={4} w={80}>
          <Text style={{ color: colors.danger, fontSize: 10 }}>{error}</Text>
        </Abs>
      ) : null}
      <Abs t={87.05} l={4.8} h={7} w={90.4}>
        <View ref={continueRef} style={{ flex: 1 }}>
          <ContinueHit ready={legal && adult} busy={busy} label={tr("Continuer")} onPress={() => void continueWithPhone()} solid />
        </View>
      </Abs>
      <CountrySheet open={menuOpen} onClose={() => setMenuOpen(false)} onPick={setCountry} />
      <KeyboardDone nativeID={phoneAccessoryId} />
      </>}
    </Artwork>
  );
}

export function LoginScreen() {
  const t = useT();
  const push = useWippStore((s) => s.push);
  const pop = useWippStore((s) => s.pop);
  const [country, setCountry] = useState(DEFAULT_COUNTRY);
  const [menuOpen, setMenuOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const phoneBlockRef = useRef<View>(null);
  const continueRef = useRef<View>(null);
  const [phoneFocused, setPhoneFocused] = useState(false);
  const phoneAccessoryId = "wipp-login-keyboard";

  async function tryLogin() {
    Keyboard.dismiss();
    if (busy) return;
    const e164 = nationalToE164(country, phone);
    if (!e164) {
      setError(tr("Entre un numéro de téléphone valide."));
      return;
    }
    setBusy(true);
    const smsErr = await startPhoneCode(e164, "signin", undefined, country.id);
    setBusy(false);
    if (smsErr) {
      setError(smsErr);
      return;
    }
    useWippStore.setState((s) => ({ pendingSignup: { ...s.pendingSignup, phone: e164, country: country.id, mode: "signin" } }));
    push({ name: "sms-reference" });
  }

  return (
    <Artwork source={authLogin}>
      {(reveal) => <>
      {/* The background is decor only: everything else is drawn here. */}
      <Abs t={0} l={0} h={100} w={100}>
        <LinearGradient
          pointerEvents="none"
          colors={["rgba(2,5,14,0.82)", "rgba(2,5,14,0.45)", "rgba(2,5,14,0)"]}
          locations={[0, 0.55, 0.85]}
          start={{ x: 0, y: 0.3 }}
          end={{ x: 1, y: 0.3 }}
          style={{ flex: 1 }}
        />
      </Abs>
      <AuthBack />
      <LangToggle />
      <Abs t={11} l={6} w={84}>
        <Image source={logoGold} style={{ width: 120, height: 52 }} contentFit="contain" contentPosition="left" />
        <Text style={{ marginTop: 6, color: colors.accent, fontSize: 10, letterSpacing: 2, fontFamily: "Inter_600SemiBold" }}>{tr("DISCUTE · PARTAGE · DÉCOUVRE")}</Text>
        <Text style={{ marginTop: 20, textShadowColor: "rgba(0,0,0,0.65)", textShadowRadius: 6, color: colors.fg, fontSize: 34, lineHeight: 38, fontFamily: "Inter_700Bold" }}>
          {tr("Content")}{"\n"}{tr("de te")} <Text style={{ color: colors.accent }}>{tr("revoir")}</Text> 👋
        </Text>
        <Text style={{ marginTop: 10, textShadowColor: "rgba(0,0,0,0.65)", textShadowRadius: 6, color: "rgba(247,249,252,0.85)", fontSize: 17, fontFamily: "Inter_500Medium" }}>{tr("Retrouve ton WIPP")}</Text>
        <Text style={{ marginTop: 10, textShadowColor: "rgba(0,0,0,0.65)", textShadowRadius: 6, color: "rgba(247,249,252,0.82)", fontSize: 13, lineHeight: 19, maxWidth: 230 }}>
          {tr("Entre le numéro associé à ton compte. Nous t’enverrons un code par SMS pour vérifier que c’est bien toi.")}
        </Text>
      </Abs>
      <Abs t={58} l={3} h={29} w={94}>
        <View pointerEvents="none" style={{ flex: 1, borderRadius: 24, backgroundColor: "rgba(5,8,18,0.86)", borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" }} />
      </Abs>
      <Abs t={59.5} l={7} h={9.5} w={86}>
        <View ref={phoneBlockRef} style={{ flex: 1 }}>
          <Text style={{ color: colors.fg, fontSize: 15, fontFamily: "Inter_500Medium", marginBottom: 7 }}>{tr("Numéro de téléphone")}</Text>
          <View style={{ flex: 1, minHeight: 54, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 8, borderRadius: 18, borderWidth: 1.5, borderColor: "rgba(255,255,255,0.48)", backgroundColor: "rgba(9,15,28,0.94)" }}>
            <Pressable
              accessibilityLabel={tr("Pays : {0} ({1})", country.fr, country.dial)}
              onPress={() => setMenuOpen(true)}
              hitSlop={8}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 4 }}
            >
              <Flag id={country.id} size={15} />
              <Text style={{ color: colors.fg, fontSize: 15, fontFamily: "Inter_500Medium" }}>{country.dial}</Text>
              <ChevronDown size={14} color={colors.muted} />
            </Pressable>
            <TextInput
              onFocus={() => {
                setPhoneFocused(true);
                reveal(phoneBlockRef.current, continueRef.current);
              }}
              onBlur={() => setPhoneFocused(false)}
              value={phone}
              onChangeText={(v) => {
                setPhone(v);
                setError("");
              }}
              keyboardType="phone-pad"
              inputAccessoryViewID={Platform.OS === "ios" ? phoneAccessoryId : undefined}
              returnKeyType="done"
              onSubmitEditing={() => Keyboard.dismiss()}
              placeholder={phoneFocused ? "" : phonePlaceholder(country)}
              placeholderTextColor={colors.muted}
              underlineColorAndroid="transparent"
              textAlignVertical="center"
              style={{ flex: 1, height: "100%", color: colors.fg, fontSize: 16, padding: 0, margin: 0, backgroundColor: "transparent", includeFontPadding: false, ...noWebOutline }}
            />
          </View>
        </View>
      </Abs>
      {error ? (
        <Abs t={69.6} l={8} w={84}>
          <Text style={{ color: colors.danger, fontSize: 11 }}>{error}</Text>
        </Abs>
      ) : null}
      <Abs t={72} l={6} h={7} w={88}>
        <View ref={continueRef} style={{ flex: 1 }}>
          <ContinueHit ready={phone.replace(/\D/g, "").length >= 6} busy={busy} label={t("continue")} onPress={() => void tryLogin()} solid />
        </View>
      </Abs>
      {/* Consent was given at sign-up: a passive reminder is enough here. */}
      <Abs t={80.3} l={8} w={84}>
        <Text style={{ color: "rgba(247,249,252,0.6)", fontSize: 11, lineHeight: 16, textAlign: "center" }}>
          {tr("En continuant, tu acceptes les")}{" "}
          <Text onPress={() => push({ name: "legal", doc: "terms" })} style={{ color: colors.accent, textDecorationLine: "underline" }}>{tr("Conditions d’utilisation")}</Text>
          {" "}{tr("et la")}{" "}
          <Text onPress={() => push({ name: "legal", doc: "privacy" })} style={{ color: colors.accent, textDecorationLine: "underline" }}>{tr("Politique de confidentialité")}</Text>.
        </Text>
      </Abs>
      <Abs t={90} l={10} h={6} w={80}>
        <Pressable
          accessibilityLabel={tr("Je n’ai pas encore de compte")}
          onPress={() => {
            void startFreshSignup().then(() => push({ name: "phone-entry" }));
          }}
          style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
        >
          <Text style={{ textShadowColor: "rgba(0,0,0,0.65)", textShadowRadius: 6, color: colors.accent, fontSize: 15, fontFamily: "Inter_600SemiBold" }}>{tr("Je n’ai pas encore de compte")}</Text>
        </Pressable>
      </Abs>
      <CountrySheet open={menuOpen} onClose={() => setMenuOpen(false)} onPick={setCountry} />
      <KeyboardDone nativeID={phoneAccessoryId} />
      </>}
    </Artwork>
  );
}

export function SmsReferenceScreen() {
  const pop = useWippStore((s) => s.pop);
  const push = useWippStore((s) => s.push);
  const pending = useWippStore((s) => s.pendingSignup);
  const phone = pendingPhone() ?? pending.phone ?? "";
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(15);
  const [noAccount, setNoAccount] = useState<{ phone: string } | null>(null);
  const otpBlockRef = useRef<View>(null);
  const continueRef = useRef<View>(null);
  const codeAccessoryId = "wipp-sms-code-keyboard";
  const signin = (pendingMode() ?? pending.mode) === "signin";
  useEffect(() => {
    if (seconds <= 0) return;
    const id = setTimeout(() => setSeconds((n) => n - 1), 1000);
    return () => clearTimeout(id);
  }, [seconds]);

  // A fast double tap ran validate() twice before « busy » was drawn: the 2nd check found the code already used.
  const validating = useRef(false);
  async function validate() {
    Keyboard.dismiss();
    if (code.length !== 6 || busy || validating.current) return;
    validating.current = true;
    try {
      await runValidate();
    } finally {
      validating.current = false;
    }
  }

  async function runValidate() {
    setBusy(true);
    setError("");
    setNoAccount(null);
    if (signin) {
      const result = await verifyPhoneCode(code);
      if ("error" in result) {
        setBusy(false);
        setError(result.error);
        return;
      }
      try {
        const res = await signinOtp();
        if (res.ok) {
          enterLinkedProfile(res.profile, phone);
          clearPending();
          setBusy(false);
          // Signed in again (after « Déconnexion »): same animation, « Bon retour sur WIPP ».
          if (res.profile.username) useWippStore.getState().push({ name: "signup-celebration", username: res.profile.username, back: true });
          return;
        }
        if ("noAccount" in res && res.noAccount) {
          // « Se connecter » with a new number: the code is accepted, so go straight to creating the profile.
          // (Before: a small red message, and tapping « Continuer » again checked the used code → « Code expiré ».)
          continueAsSignup(phone);
          useWippStore.setState((s) => ({ pendingSignup: { ...s.pendingSignup, phone, mode: "signup" } }));
          setBusy(false);
          push({ name: "profile-reference" });
          Alert.alert(tr("Bienvenue sur WIPP"), tr("Ce numéro n’a pas encore de compte. Crée ton profil pour commencer."));
          return;
        }
        setError("error" in res ? res.error : tr("Connexion impossible."));
        setBusy(false);
        return;
      } catch {
        setError(tr("Connexion impossible. Réessaie quand le réseau revient."));
        setBusy(false);
        return;
      }
    }
    const result = await verifyPhoneCode(code);
    setBusy(false);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    if (result.phone !== pending.phone) {
      setError(tr("Vérification impossible. Recommence."));
      return;
    }
    setVerifiedSignup(result);
    // « Créer un compte » with a number that already has one: open that account
    // instead of asking for a new profile (the server would ignore it anyway).
    setBusy(true);
    try {
      const existing = await signinOtp();
      if (existing.ok) {
        clearPending();
        enterLinkedProfile(existing.profile, phone);
        // This number already has an account: open it with the « Bon retour sur WIPP » animation.
        if (existing.profile.username) useWippStore.getState().push({ name: "signup-celebration", username: existing.profile.username, back: true });
        return;
      }
    } catch {
      /* network: the profile step still links an existing number at the end */
    } finally {
      setBusy(false);
    }
    push({ name: "profile-reference" });
  }

  // Africa: other ways to get the code (WhatsApp, voice call) when the SMS does not arrive.
  const [channels, setChannels] = useState<CodeChannel[]>([]);
  const [sentBy, setSentBy] = useState<CodeChannel | null>(lastCodeChannel());
  useEffect(() => {
    if (phone) void codeChannelsFor(phone).then(setChannels);
  }, [phone]);

  async function resend(channel?: CodeChannel) {
    if (seconds > 0 || busy || !phone) return;
    setBusy(true);
    setError("");
    const result = await startPhoneCode(phone, signin ? "signin" : "signup", channel);
    setBusy(false);
    if (result) {
      setError(result);
      return;
    }
    setCode("");
    setSentBy(lastCodeChannel());
    setSeconds(15);
  }

  return (
    <Artwork source={authSms}>
      {(reveal) => <>
      {/* The background is decor only: everything else is drawn here. */}
      <Abs t={0} l={0} h={100} w={100}>
        <LinearGradient
          pointerEvents="none"
          colors={["rgba(2,5,14,0.8)", "rgba(2,5,14,0.35)", "rgba(2,5,14,0)"]}
          locations={[0, 0.6, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0.2, y: 0.5 }}
          style={{ flex: 1 }}
        />
      </Abs>
      <AuthBack />
      <Abs t={4.5} l={32} h={7} w={36}>
        <Image source={logoGold} style={{ width: "100%", height: "100%" }} contentFit="contain" />
      </Abs>
      <Abs t={15} l={6} w={88}>
        <Text style={{ textShadowColor: "rgba(0,0,0,0.65)", textShadowRadius: 6, color: colors.fg, fontSize: 32, lineHeight: 36, fontFamily: "Inter_700Bold" }}>
          {tr("Vérifie ton")} <Text style={{ color: colors.accent }}>{tr("numéro")}</Text>
        </Text>
        <Text style={{ marginTop: 10, textShadowColor: "rgba(0,0,0,0.65)", textShadowRadius: 6, color: "rgba(247,249,252,0.85)", fontSize: 15, lineHeight: 21 }}>
          {tr("Nous t’avons envoyé un code par SMS au")}
        </Text>
        <Pressable
          accessibilityLabel={tr("Modifier mon numéro")}
          onPress={pop}
          style={{ marginTop: 12, alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, height: 46, borderRadius: 14, backgroundColor: "rgba(5,8,18,0.82)", borderWidth: 1, borderColor: "rgba(255,255,255,0.14)" }}
        >
          <Flag id={pending.country ?? "CA"} size={16} />
          <Text numberOfLines={1} style={{ color: colors.fg, fontSize: 16, fontFamily: "Inter_600SemiBold" }}>{prettyPhone(phone)}</Text>
          <Pencil size={16} color={colors.accent} />
        </Pressable>
      </Abs>
      <Abs t={66} l={3} h={32.5} w={94}>
        <View pointerEvents="none" style={{ flex: 1, borderRadius: 24, backgroundColor: "rgba(5,8,18,0.86)", borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" }} />
      </Abs>
      <Abs t={67.8} l={7} h={7.2} w={86}>
        <View ref={otpBlockRef} style={{ flex: 1 }}>
          <Pressable onPress={() => {}} style={{ flex: 1, flexDirection: "row", justifyContent: "space-between" }}>
            {Array.from({ length: 6 }, (_, i) => (
              <View key={i} style={{ width: "13.5%", alignItems: "center", justifyContent: "center", borderRadius: 12, borderWidth: 1, borderColor: "rgba(255,255,255,0.32)", backgroundColor: "rgba(9,15,28,0.9)" }}>
                <Text style={{ fontSize: 28, fontFamily: "Inter_600SemiBold", color: colors.fg }}>{code[i] ?? ""}</Text>
              </View>
            ))}
          </Pressable>
          <TextInput
            onFocus={() => reveal(otpBlockRef.current, continueRef.current)}
            value={code}
            onChangeText={(v) => {
              setCode(v.replace(/\D/g, "").slice(0, 6));
              setError("");
            }}
            keyboardType="number-pad"
            inputAccessoryViewID={Platform.OS === "ios" ? codeAccessoryId : undefined}
            returnKeyType="done"
            onSubmitEditing={() => Keyboard.dismiss()}
            maxLength={6}
            autoFocus
            textContentType="oneTimeCode"
            autoComplete="sms-otp"
            style={{ position: "absolute", opacity: 0.02, width: "100%", height: "100%", color: colors.fg, ...noWebOutline }}
          />
        </View>
      </Abs>
      {error ? (
        <Abs t={75.8} l={8} w={84}>
          <Text style={{ color: colors.danger, fontSize: 12 }}>{error}</Text>
          {noAccount ? (
            <Pressable
              onPress={() => {
                useWippStore.setState((s) => ({ pendingSignup: { ...s.pendingSignup, phone: noAccount.phone, mode: "signup" } }));
                setVerifiedSignup(noAccount);
                push({ name: "profile-reference" });
              }}
            >
              <Text style={{ color: colors.accent, fontSize: 12, marginTop: 4 }}>{tr("Créer un compte")}</Text>
            </Pressable>
          ) : null}
        </Abs>
      ) : null}
      <Abs t={78} l={8} h={5} w={84}>
        {channels.length > 1 && seconds === 0 ? (
          <View style={{ flex: 1, justifyContent: "center" }}>
            <Text style={{ textAlign: "center", color: "rgba(247,249,252,0.6)", fontSize: 12 }}>
              {sentBy === "whatsapp" ? tr("Code envoyé sur WhatsApp. Pas reçu ? Reçois-le par :") : tr("Tu n’as pas reçu le code ? Reçois-le par :")}
            </Text>
            <View style={{ marginTop: 4, flexDirection: "row", justifyContent: "center", gap: 18 }}>
              {channels.map((ch) => (
                <Pressable key={ch} disabled={busy} onPress={() => void resend(ch)} hitSlop={8}>
                  <Text style={{ color: colors.accent, fontSize: 13, fontFamily: "Inter_600SemiBold" }}>
                    {ch === "whatsapp" ? tr("WhatsApp") : ch === "voice" ? tr("Appel vocal") : tr("SMS")}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : (
          <Pressable disabled={seconds > 0 || busy} onPress={() => void resend()} style={{ flex: 1, justifyContent: "center" }}>
            <Text style={{ textAlign: "center", color: "rgba(247,249,252,0.6)", fontSize: 12 }}>{sentBy === "whatsapp" ? tr("Regarde tes messages WhatsApp : ton code y est.") : tr("Tu n’as pas reçu le code ?")}</Text>
            <Text style={{ marginTop: 3, textAlign: "center", color: seconds > 0 ? "rgba(255,216,77,0.6)" : colors.accent, fontSize: 13, fontFamily: "Inter_600SemiBold" }}>
              {seconds > 0 ? tr("Renvoyer le code dans 00:{0}", String(seconds).padStart(2, "0")) : tr("Renvoyer le code")}
            </Text>
          </Pressable>
        )}
      </Abs>
      <Abs t={84} l={6} h={6.6} w={88}>
        <View ref={continueRef} style={{ flex: 1 }}>
          <ContinueHit ready={code.length === 6} busy={busy} label={tr("Continuer")} onPress={() => void validate()} solid />
        </View>
      </Abs>
      <Abs t={91.5} l={20} h={5} w={60}>
        <Pressable accessibilityLabel={tr("Modifier mon numéro")} onPress={pop} style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: colors.accent, fontSize: 14, fontFamily: "Inter_600SemiBold" }}>{tr("Modifier mon numéro")}</Text>
        </Pressable>
      </Abs>
      <KeyboardDone nativeID={codeAccessoryId} />
      </>}
    </Artwork>
  );
}

export function ProfileReferenceScreen() {
  const pop = useWippStore((s) => s.pop);
  const push = useWippStore((s) => s.push);
  const country = useWippStore((s) => s.pendingSignup.country ?? "CA");
  const phone = useWippStore((s) => s.pendingSignup.phone ?? "");
  const [firstName, setFirst] = useState("");
  const [lastName, setLast] = useState("");
  const [username, setUser] = useState("");
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  // Optional: the @pseudo of the friend who invited me (Gagne des récompenses).
  const [invitedBy, setInvitedBy] = useState("");
  const [availability, setAvailability] = useState<"available" | "taken" | "checking" | "error" | null>(null);
  const [checkedUsername, setCheckedUsername] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const firstNameBlockRef = useRef<View>(null);
  const lastNameBlockRef = useRef<View>(null);
  const usernameBlockRef = useRef<View>(null);
  const continueRef = useRef<View>(null);
  const profileAccessoryId = "wipp-profile-keyboard";
  const insets = useSafeAreaInsets();
  const okUser = /^[a-z0-9_]{3,20}$/.test(username);
  const countryLabel = countryById(country);

  useEffect(() => {
    if (!okUser) return;
    let cancelled = false;
    setAvailability("checking");
    const timer = setTimeout(() => {
      void usernameAvailable(username)
        .then((available) => {
          if (!cancelled) {
            setCheckedUsername(username);
            setAvailability(available ? "available" : "taken");
          }
        })
        .catch(() => {
          if (!cancelled) {
            setCheckedUsername(username);
            setAvailability("error");
          }
        });
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [username, okUser]);

  async function choosePhoto() {
    const perm = await requestPhotoPickerAccess();
    if (!perm.granted) {
      setError(tr("Autorise l’accès aux photos pour choisir ta photo de profil."));
      return;
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });
    const uri = res.assets?.[0]?.uri;
    if (!res.canceled && uri) setPhotoUri(uri);
  }

  async function finish() {
    Keyboard.dismiss();
    const verified = getVerifiedSignup();
    if (!verified || verified.phone !== phone) {
      setError(tr("Code SMS expiré. Recommence la vérification."));
      return;
    }
    if (!firstName.trim() || !lastName.trim() || !okUser) {
      setError(tr("Renseigne ton prénom, ton nom et un pseudo valide."));
      return;
    }
    setBusy(true);
    setError("");
    // Always ask the server again right before creating: someone may have taken it meanwhile.
    try {
      const free = await usernameAvailable(username);
      setCheckedUsername(username);
      setAvailability(free ? "available" : "taken");
      if (!free) {
        setError(tr("@{0} est déjà utilisé. Choisis un autre pseudo.", username));
        setBusy(false);
        return;
      }
    } catch {
      setError(tr("Impossible de vérifier le pseudo. Vérifie ta connexion et réessaie."));
      setBusy(false);
      return;
    }
    try {
      const result = await signupPhone({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        username,
        country,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const wantedName = `${firstName.trim()} ${lastName.trim()}`.replace(/\s+/g, " ").toLowerCase();
      const gotName = (result.profile.displayName || "").replace(/\s+/g, " ").trim().toLowerCase();
      const gotUser = (result.profile.username || "").toLowerCase();
      if (gotUser !== username.toLowerCase() || (gotName && gotName !== wantedName)) {
        setError(tr("Ce numéro a déjà un compte WIPP. Pour une autre personne, entre un autre numéro. Pour revenir sur celui-ci, choisis « J’ai déjà un compte »."));
        const { signOutFirebase } = await import("../lib/firebase-phone");
        const { clearLinkedSession } = await import("../lib/firebase-linked-session");
        await signOutFirebase().catch(() => undefined);
        await clearLinkedSession().catch(() => undefined);
        return;
      }
      clearPending();
      useWippStore.setState((s) => ({ pendingSignup: { country: s.pendingSignup.country } }));
      enterLinkedProfile(result.profile, phone);
      const inviter = invitedBy.trim().replace(/^@/, "");
      if (inviter) {
        void import("../lib/proximity/wipp-session")
          .then(({ wippApi }) => wippApi("rewards/referrer", { method: "POST", body: JSON.stringify({ code: inviter }) }))
          .catch(() => undefined);
      }
      if (photoUri) {
        useWippStore.getState().changeAvatar(photoUri);
        void import("../lib/profile-photo").then(({ saveProfilePhotoFromUri }) =>
          saveProfilePhotoFromUri(photoUri).catch(() => undefined),
        );
      }
      push({ name: "signup-celebration", username: result.profile.username || username });
    } catch {
      setError(tr("Inscription impossible. Réessaie."));
    } finally {
      setBusy(false);
    }
  }

  const status =
    username.length > 0 && !okUser
      ? { text: tr("3 à 20 caractères (a-z, 0-9, _)"), color: colors.muted }
      : availability === "checking"
        ? { text: tr("Vérification…"), color: colors.muted }
        : checkedUsername === username && availability === "available"
          ? { text: "✓ Disponible", color: colors.success }
          : checkedUsername === username && availability === "taken"
            ? { text: tr("Déjà utilisé"), color: colors.danger }
            : checkedUsername === username && availability === "error"
              ? { text: tr("Vérification impossible"), color: colors.danger }
              : null;
  // The background is drawn "cover": find where the mascot's feet land on this screen,
  // so the form starts right under them (image 941×1670, feet at ~38.5 % of its height).
  const win = useWindowDimensions();
  // The picture starts under the status bar, so the clock never covers the WIPP sign.
  const boxH = win.height - insets.top;
  const imgH = Math.max((win.width / 941) * 1670, boxH);
  const feetY = insets.top + (boxH - imgH) / 2 + imgH * 0.385;
  // Animated mascot (transparent WebP, ~5 s loop) standing where the picture's floor is.
  const imgW = (imgH * 941) / 1670;
  const mascotSize = imgH * 0.24;
  const mascotLeft = (win.width - imgW) / 2 + imgW * 0.62 - mascotSize * 0.507;
  const mascotIn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(mascotIn, { toValue: 1, friction: 6, tension: 60, delay: 150, useNativeDriver: true }).start();
  }, [mascotIn]);
  const field = { height: 44, borderRadius: 12, borderWidth: 1, borderColor: "rgba(255,216,77,0.28)", backgroundColor: "rgba(0,0,0,0.38)", paddingHorizontal: 12, justifyContent: "center" as const };
  const input = { flex: 1, color: colors.fg, fontSize: 15, ...noWebOutline };
  const label = { color: "rgba(255,255,255,0.75)", fontSize: 12, fontFamily: "Inter_500Medium", marginBottom: 5 };

  return (
    <Artwork source={authProfileBg} fit="cover" imageTop={insets.top}>
      {(reveal) => <>
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: mascotLeft,
          top: feetY - mascotSize * 0.98 + 2,
          width: mascotSize,
          height: mascotSize,
          opacity: mascotIn,
          transform: [
            { translateY: mascotIn.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) },
            { scale: mascotIn.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) },
          ],
        }}
      >
        <Image source={authMascotAnim} style={{ width: "100%", height: "100%" }} contentFit="contain" autoplay />
      </Animated.View>
      {/* Thin arrow in the corner, clear of the WIPP sign (no dark disc over the picture). */}
      <View style={{ position: "absolute", top: insets.top, left: 0 }}>
        <Pressable accessibilityLabel={tr("Retour")} hitSlop={10} onPress={pop} style={{ marginLeft: 4, marginTop: 2, width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.55)", borderWidth: 1, borderColor: "rgba(255,216,77,0.45)" }}>
          <ChevronLeft size={22} color="#fff" strokeWidth={3} />
        </Pressable>
      </View>
      {/* No card: the form sits in the empty space of the picture, under the mascot. */}
      <View style={{ position: "absolute", left: 0, right: 0, top: feetY + 10, bottom: Platform.OS === "android" ? 14 : Math.max(insets.bottom, 14), paddingHorizontal: 22 }}>
        <Text style={{ color: colors.fg, fontSize: 22, fontFamily: "Inter_700Bold", textShadowColor: "rgba(0,0,0,0.6)", textShadowRadius: 6 }}>
          {tr("Complète ton")} <Text style={{ color: colors.accent }}>{tr("profil")}</Text>
        </Text>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 14, marginTop: 12, marginBottom: 12 }}>
          <Pressable accessibilityLabel={tr("Photo de profil")} onPress={() => void choosePhoto()} style={{ width: 84, height: 84, borderRadius: 42, borderWidth: 2, borderColor: colors.accent, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.38)" }}>
            {photoUri ? <Image source={{ uri: photoUri }} style={{ width: "100%", height: "100%" }} contentFit="cover" /> : <Camera size={30} color={colors.accent} />}
          </Pressable>
          <Pressable accessibilityLabel={tr("Choisir une photo")} onPress={() => void choosePhoto()}>
            <Text style={{ color: colors.fg, fontSize: 15, fontFamily: "Inter_600SemiBold" }}>{photoUri ? tr("Changer la photo") : tr("Ajouter une photo")}</Text>
            <Text style={{ color: "rgba(255,255,255,0.6)", fontSize: 12, marginTop: 1 }}>{tr("Facultatif · visible par tes contacts")}</Text>
          </Pressable>
        </View>

        <View style={{ flexDirection: "row", gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Text style={label}>{tr("Prénom")}</Text>
            <View ref={firstNameBlockRef} style={field}>
              <TextInput onFocus={() => reveal(firstNameBlockRef.current, continueRef.current)} value={firstName} onChangeText={setFirst} inputAccessoryViewID={Platform.OS === "ios" ? profileAccessoryId : undefined} placeholder={tr("Prénom")} placeholderTextColor={colors.muted} autoCapitalize="words" textContentType="givenName" style={input} />
            </View>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={label}>{tr("Nom")}</Text>
            <View ref={lastNameBlockRef} style={field}>
              <TextInput onFocus={() => reveal(lastNameBlockRef.current, continueRef.current)} value={lastName} onChangeText={setLast} inputAccessoryViewID={Platform.OS === "ios" ? profileAccessoryId : undefined} placeholder={tr("Nom")} placeholderTextColor={colors.muted} autoCapitalize="words" textContentType="familyName" style={input} />
            </View>
          </View>
        </View>

        <Text style={[label, { marginTop: 12 }]}>{tr("Ton WIPP · c’est ainsi qu’on te trouvera")}</Text>
        <View ref={usernameBlockRef} style={[field, { flexDirection: "row", alignItems: "center" }]}>
          <Text style={{ color: colors.accent, fontSize: 15, marginRight: 2 }}>@</Text>
          <TextInput
            onFocus={() => reveal(usernameBlockRef.current, continueRef.current)}
            value={username}
            onChangeText={(v) => {
              setUser(v.toLowerCase().replace(/[^a-z0-9_]/g, ""));
              setAvailability(null);
            }}
            placeholder="pseudo"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={20}
            inputAccessoryViewID={Platform.OS === "ios" ? profileAccessoryId : undefined}
            style={input}
          />
          {status ? <Text style={{ marginLeft: 8, fontSize: 12, fontFamily: "Inter_600SemiBold", color: status.color }}>{status.text}</Text> : null}
        </View>

        <View style={[field, { marginTop: 12, flexDirection: "row", alignItems: "center" }]}>
          <Text style={{ color: colors.accent, fontSize: 15, marginRight: 2 }}>@</Text>
          <TextInput
            value={invitedBy}
            onChangeText={(v) => setInvitedBy(v.toLowerCase().replace(/[^a-z0-9_.]/g, ""))}
            placeholder={tr("Code d’invitation (facultatif)")}
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={32}
            inputAccessoryViewID={Platform.OS === "ios" ? profileAccessoryId : undefined}
            style={input}
          />
        </View>

        <View style={[field, { marginTop: 12, flexDirection: "row", alignItems: "center", justifyContent: "flex-start", gap: 10 }]}>
          <Text style={{ fontSize: 18 }}>{flagEmoji(countryLabel.id)}</Text>
          <Text style={{ color: colors.fg, fontSize: 15 }}>
            {countryLabel.fr} ({countryLabel.dial})
          </Text>
        </View>

        {error ? <Text style={{ marginTop: 8, color: colors.danger, fontSize: 13 }}>{error}</Text> : null}

        {/* Small gap only: the button stays close to the country box (extra space goes below). */}
        <View style={{ flexGrow: 1, minHeight: 14, maxHeight: 24 }} />
        <Pressable
          ref={continueRef}
          accessibilityLabel={tr("Continuer")}
          disabled={busy}
          onPress={() => void finish()}
          style={{ height: 52, borderRadius: 26, backgroundColor: colors.accent, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, opacity: busy ? 0.7 : 1 }}
        >
          {busy ? <ActivityIndicator color={colors.accentFg} /> : <Text style={{ color: colors.accentFg, fontSize: 17, fontFamily: "Inter_700Bold" }}>{tr("Continuer")}</Text>}
          {busy ? null : <ArrowRight size={20} color={colors.accentFg} />}
        </Pressable>
      </View>
      <KeyboardDone nativeID={profileAccessoryId} />
      </>}
    </Artwork>
  );
}

/** Animated WIPP logo (Grok, black background removed, loop) — same as the call « Je reviens » screen. */
const WELCOME_LOGO = require("../../assets/call-reactions/welcome-logo.webp");

/** `back`: signed in again after signing out → « Bon retour sur WIPP ». */
export function SignupCelebrationScreen({ username, back }: { username: string; back?: boolean }) {
  const pop = useWippStore((s) => s.pop);
  const title = useRef(new Animated.Value(0)).current;
  const rest = useRef(new Animated.Value(0)).current;
  const out = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    // The logo turns into gold ribbons and forms again (4.1 s); « Bienvenue sur WIPP » pops in, then everything fades out to the messages.
    Animated.sequence([
      // Ribbons swirl, then the logo forms again (≈ 2.8 s): « Bienvenue sur WIPP » arrives with it.
      Animated.delay(2600),
      Animated.parallel([
        Animated.spring(title, { toValue: 1, friction: 6, tension: 70, useNativeDriver: true }),
        Animated.sequence([Animated.delay(350), Animated.timing(rest, { toValue: 1, duration: 280, useNativeDriver: true })]),
      ]),
      Animated.delay(500),
      Animated.timing(out, { toValue: 0, duration: 400, useNativeDriver: true }),
    ]).start(({ finished }) => {
      if (finished) pop();
    });
    // Safety: never stay stuck on this screen.
    const id = setTimeout(pop, 6000);
    return () => clearTimeout(id);
  }, [pop, title, rest, out]);
  return (
    <View style={{ flex: 1, backgroundColor: "#02081e" }}>
      <Animated.View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, opacity: out, transform: [{ scale: out.interpolate({ inputRange: [0, 1], outputRange: [1.06, 1] }) }] }}>
        <Image source={WELCOME_LOGO} style={{ width: 290, height: 290 }} contentFit="contain" autoplay />
        <Animated.Text
          style={{
            marginTop: 6,
            fontSize: 32,
            fontFamily: "Inter_700Bold",
            color: "#fff",
            textAlign: "center",
            opacity: title,
            transform: [{ translateY: title.interpolate({ inputRange: [0, 1], outputRange: [26, 0] }) }, { scale: title.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1] }) }],
          }}
        >
          {back ? tr("Bon retour sur WIPP") : tr("Bienvenue sur WIPP")}
        </Animated.Text>
        <Animated.View style={{ alignItems: "center", opacity: rest, transform: [{ translateY: rest.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }}>
          <Text style={{ marginTop: 12, fontSize: 19, fontFamily: "Inter_600SemiBold", color: "#FFD84D" }}>@{username}</Text>
          <Text style={{ marginTop: 8, fontSize: 17, color: "rgba(255,255,255,0.85)" }}>{back ? tr("Content de te revoir.") : tr("Ton WIPP est prêt.")}</Text>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

export function OtpScreen() {
  return <SmsReferenceScreen />;
}

export function SetupScreen() {
  return <ProfileReferenceScreen />;
}

export function SignupScreen() {
  return <PhoneEntryScreen />;
}
