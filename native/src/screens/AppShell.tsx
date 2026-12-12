import { EventLiveRoomScreen } from "./event-live-room";
import { RewardsScreen } from "./rewards";
import { PharmaciesScreen } from "./pharmacies";
import { useShareIntentContext } from "expo-share-intent";
import { isTabScreen, useWippStore } from "../lib/store";
import { useLiveSession } from "../lib/live-session";
import type { Screen } from "../lib/types";
import { TabBar } from "../components/TabBar";
import {
  LoginScreen,
  OnboardingScreen,
  OtpScreen,
  SetupScreen,
  SignupCelebrationScreen,
  SignupScreen,
  SplashScreen,
  WelcomeScreen,
  PhoneEntryScreen,
  SmsReferenceScreen,
  ProfileReferenceScreen,
} from "./auth";
import {
  ArchivesScreen,
  ChatInfoScreen,
  ChatsScreen,
  GlobalSearchScreen,
  MyGroupsScreen,
  NewChatScreen,
  PrivateChatsScreen,
  RequestsScreen,
} from "./chats";
import { ConversationScreen, E2eInfoScreen } from "./conversation";
import { ShareInboxScreen } from "./share-inbox";
import { CreateLifestyleScreen, CreateListingScreen } from "./publish";
import {
  ConnectScreen,
  FoundProfileScreen,
  MyQrScreen,
  NearbyScreen,
  QrGroupScreen,
  QrProfileScreen,
  ScannerScreen,
  SearchUserScreen,
  TouchIncomingScreen,
  WgoTouchScreen,
} from "./connect";
import { CallOverlay } from "../components/CallOverlay";
import { launchedForCall } from "../lib/push/android-call";
import { ScreenErrorBoundary } from "../components/ScreenErrorBoundary";
import { installCrashLog, noteScreen } from "../lib/crash-log";

installCrashLog();
import { ActiveCallScreen, CallJoinScreen, CallLinkScreen, CallsScreen } from "./calls";
import {
  CreateShopScreen,
  ExploreScreen,
  ListingScreen,
  LifestyleScreen,
  PharmacyScreen,
  ShopScreen,
} from "./explore";
import {
  AccessibilityScreen,
  AccountScreen,
  AdminScreen,
  AppearanceScreen,
  BlockedScreen,
  BusinessCardEditorScreen,
  BusinessCardScreen,
  BusinessCardViewScreen,
  DeleteAccountScreen,
  DevicesScreen,
  HelpScreen,
  LanguageScreen,
  LegalScreen,
  MeScreen,
  MyActivityScreen,
  NotificationsScreen,
  PrivacyScreen,
  SecurityScreen,
} from "./me";
import {
  GroupAddMembersScreen,
  GroupJoinRequestsScreen,
  GroupSettingsScreen,
  GroupInfoFull,
  GroupInviteScreen,
  GroupQrScreen,
  IntroduceScreen,
  IntroDetailScreen,
  LiveCodeScreen,
  NewGroupFlow,
  NewStoryScreen,
  OneTimeQrScreen,
  StoriesScreen,
} from "./extra";
import { useEffect, useState } from "react";
import { colors } from "../theme";
import { WippmojiStudioScreen } from "./wippmoji-studio";
import { useAppearance } from "../lib/appearance";
import { AppState, BackHandler, Platform, View } from "react-native";
import { EdgeSwipeBack, NO_SWIPE_BACK } from "../components/EdgeSwipeBack";
import { RecaptchaHost } from "../components/FirebaseRecaptchaVerifierModal";
import { ScreenProtectionHost } from "../components/ScreenProtectionHost";
import { hydratePrivateVault } from "../lib/private-vault";
import { bootstrapPush, onSessionReady } from "../lib/push";
import { IntroSplash } from "./intro";
import { useDeviceLayout } from "../lib/device-layout";
import { tr } from "../lib/tr";

const AUTH = new Set([
  "splash",
  "onboarding",
  "welcome",
  "phone-entry",
  "sms-reference",
  "profile-reference",
  "signup-celebration",
  "signup",
  "login",
  "otp",
  "setup",
]);

/** The stack entry of a live: it only says « this live is open »; the room itself lives in LiveHost. */
function LiveStackSlot({ eventId }: { eventId: string }) {
  useEffect(() => {
    useLiveSession.getState().open(eventId);
  }, [eventId]);
  return <View style={{ flex: 1, backgroundColor: "#000" }} />;
}

/**
 * The live room, mounted ONCE for as long as the person is in a live: full screen when the live is the
 * top screen, a small floating window over the rest of WIPP otherwise (the connection is never cut).
 */
function LiveHost({ top }: { top: Screen }) {
  const eventId = useLiveSession((s) => s.eventId);
  if (!eventId) return null;
  const full = top.name === "event-live" && top.eventId === eventId;
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
      <EventLiveRoomScreen key={eventId} eventId={eventId} mini={!full} />
    </View>
  );
}

/** The sign-in reload happened once in this launch. */
let reloadedForSignIn = false;

function ScreenSwitch({ screen }: { screen: Screen }) {
  switch (screen.name) {
    case "splash":
      return <SplashScreen />;
    case "onboarding":
      return <OnboardingScreen />;
    case "welcome":
      return <WelcomeScreen />;
    case "phone-entry":
      return <PhoneEntryScreen />;
    case "sms-reference":
      return <SmsReferenceScreen />;
    case "profile-reference":
      return <ProfileReferenceScreen />;
    case "signup-celebration":
      return <SignupCelebrationScreen username={screen.username} back={screen.back} />;
    case "signup":
      return <SignupScreen />;
    case "login":
      return <LoginScreen />;
    case "otp":
      return <OtpScreen />;
    case "setup":
      return <SetupScreen />;
    case "chats":
      return <ChatsScreen />;
    case "conversation":
      return <ConversationScreen chatId={screen.chatId} />;
    case "share-inbox":
      return <ShareInboxScreen />;
    case "archives":
      return <ArchivesScreen />;
    case "chat-info":
      return <ChatInfoScreen chatId={screen.chatId} />;
    case "new-chat":
      return <NewChatScreen />;
    case "requests":
      return <RequestsScreen />;
    case "calls":
      return <CallsScreen />;
    case "active-call":
      return <ActiveCallScreen userId={screen.userId} kind={screen.kind} dir={screen.dir} callId={screen.callId} chatId={screen.chatId} group={screen.group} />;
    case "call-link":
      return <CallLinkScreen />;
    case "call-join":
      return <CallJoinScreen token={screen.token} />;
    case "connect":
      return <ConnectScreen />;
    case "my-qr":
      return <MyQrScreen />;
    case "scanner":
      return <ScannerScreen error={screen.error} />;
    case "search-user":
      return <SearchUserScreen />;
    case "nearby":
      return <NearbyScreen />;
    case "qr-profile":
      return <QrProfileScreen handoffKey={screen.key} />;
    case "qr-group":
      return <QrGroupScreen handoffKey={screen.key} />;
    case "found-profile":
      return <FoundProfileScreen userId={screen.userId} via={screen.via} offerToken={screen.offerToken} offerMinutes={screen.offerMinutes} />;
    case "explore":
      return <ExploreScreen />;
    case "listing":
      return <ListingScreen listingId={screen.listingId} />;
    case "me":
      return <MeScreen />;
    case "my-activity":
      return <MyActivityScreen kind={screen.kind} />;
    case "privacy":
      return <PrivacyScreen />;
    case "wipp-private":
      return <PrivateChatsScreen />;
    case "account":
      return <AccountScreen />;
    case "security":
      return <SecurityScreen />;
    case "notifications":
      return <NotificationsScreen />;
    case "appearance":
      return <AppearanceScreen />;
    case "wippmoji-studio":
      return <WippmojiStudioScreen />;
    case "business-card":
      return <BusinessCardScreen />;
    case "business-card-editor":
      return <BusinessCardEditorScreen />;
    case "business-card-view":
      return <BusinessCardViewScreen publicId={screen.publicId} />;
    case "admin":
      return <AdminScreen />;
    case "devices":
      return <DevicesScreen />;
    case "language":
      return <LanguageScreen />;
    case "accessibility":
      return <AccessibilityScreen />;
    case "help":
      return <HelpScreen />;
    case "rewards":
      return <RewardsScreen />;
    case "blocked":
      return <BlockedScreen />;
    case "delete-account":
      return <DeleteAccountScreen />;
    case "legal":
      return <LegalScreen doc={screen.doc} />;
    case "stories":
      return <StoriesScreen userId={screen.userId} storyId={screen.storyId} />;
    case "global-search":
      return <GlobalSearchScreen />;
    case "new-group":
      return <NewGroupFlow />;
    case "my-groups":
      return <MyGroupsScreen />;
    case "new-story":
      return <NewStoryScreen shared={screen.shared} />;
    case "live-code":
      return <LiveCodeScreen />;
    case "one-time-qr":
      return <OneTimeQrScreen />;
    case "introduce":
      return <IntroduceScreen toUserId={screen.toUserId} />;
    case "intro-detail":
      return <IntroDetailScreen introId={screen.introId} />;
    case "group-qr":
      return <GroupQrScreen chatId={screen.chatId} />;
    case "group-info":
      // The complete group screen is "Infos du groupe" (chat-info).
      return <ChatInfoScreen chatId={screen.chatId} />;
    case "group-add":
      return <GroupAddMembersScreen chatId={screen.chatId} />;
    case "group-settings":
      return <GroupSettingsScreen chatId={screen.chatId} />;
    case "group-requests":
      return <GroupJoinRequestsScreen chatId={screen.chatId} />;
    case "group-invite":
      return <GroupInviteScreen token={screen.token} />;
    case "wgo-touch":
      return <WgoTouchScreen adopt={screen.adopt} />;
    case "touch-incoming":
      return <TouchIncomingScreen />;
    case "pharmacy":
      return <PharmacyScreen pharmacyId={screen.pharmacyId} />;
    case "pharmacies":
      return <PharmaciesScreen />;
    case "shop":
      return <ShopScreen shopId={screen.shopId} />;
    case "create-shop":
      return <CreateShopScreen />;
    case "lifestyle":
      return <LifestyleScreen itemId={screen.itemId} />;
    case "event-live":
      return <LiveStackSlot eventId={screen.eventId} />;
    case "create-lifestyle":
      return <CreateLifestyleScreen eventId={screen.eventId} />;
    case "create-listing":
      return <CreateListingScreen listingId={screen.listingId} />;
    case "e2e-info":
      return <E2eInfoScreen chatId={screen.chatId} />;
    default:
      return <ChatsScreen />;
  }
}

export function AppShell() {
  // Started by an incoming call (phone locked, WIPP closed): no intro video, straight to the call screen.
  const [forCall] = useState(() => launchedForCall());
  const [introDone, setIntroDone] = useState(forCall);
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState(false);
  const stack = useWippStore((s) => s.stack);
  const raw = stack[stack.length - 1] ?? { name: "onboarding" as const };
  const signupMode = useWippStore((s) => s.pendingSignup.mode);
  const holdSignup =
    raw.name === "phone-entry" ||
    raw.name === "profile-reference" ||
    raw.name === "signup-celebration" ||
    raw.name === "signup" ||
    raw.name === "setup" ||
    (raw.name === "sms-reference" && signupMode !== "signin");
  const signedInScreen = firebaseUser && !holdSignup && (raw.name === "splash" || AUTH.has(raw.name));
  const top = signedInScreen ? ({ name: "chats" } as const) : raw.name === "splash" ? ({ name: "onboarding" } as const) : raw;
  const showTabs = isTabScreen(top.name);
  // iPhone: swipe from the left edge goes back (not on the main tabs, sign-in, calls, camera…).
  const underScreen = stack.length > 1 ? stack[stack.length - 2] : undefined;
  const swipeBack =
    top === raw && !showTabs && Boolean(underScreen) && !AUTH.has(top.name) && !AUTH.has(underScreen!.name) && !NO_SWIPE_BACK.has(top.name);
  // Android back button: same pages as the iPhone swipe go back one page. Elsewhere (main tabs, calls,
  // camera, Stories, live…) Android keeps its default (WIPP goes to the background).
  useEffect(() => {
    if (Platform.OS !== "android" || !swipeBack) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      useWippStore.getState().pop();
      return true;
    });
    return () => sub.remove();
  }, [swipeBack]);
  const { tablet, contentWidth } = useDeviceLayout();

  const onboarded = useWippStore((s) => s.onboarded);
  // Redraw every screen when the colour set changes (two light sets share the same brightness).
  const theme = useAppearance((s) => s.skin);
  const { hasShareIntent } = useShareIntentContext();

  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    void (async () => {
      const { watchFirebaseUser } = await import("../lib/firebase-phone");
      const { signinOtp } = await import("../lib/auth-api");
      const { pendingMode } = await import("../lib/auth-flow");
      const { enterLinkedProfile, refreshLinkedProfile, restoreFirebaseSession } = await import("../lib/enter-session");
      const { readLinkedSession } = await import("../lib/firebase-linked-session");
      stop = watchFirebaseUser((user) => {
        if (cancelled) return;
        const creating = pendingMode() === "signup" || useWippStore.getState().pendingSignup.mode === "signup";
        if (!user || creating) {
          setFirebaseUser(false);
          setAuthReady(true);
          return;
        }
        void (async () => {
          const phone = user.phoneNumber ?? "";
          const cached = await readLinkedSession(user.uid);
          if (cancelled) return;
          if (cached?.username) {
            restoreFirebaseSession(cached, phone);
            setFirebaseUser(true);
            setAuthReady(true);
            try {
              const res = await signinOtp();
              if (cancelled || !res.ok) return;
              // Same account as the cached one: keep the inbox and photo already shown.
              refreshLinkedProfile(res.profile, phone);
            } catch {
              /* Firebase keeps the user. A network miss must not sign them out or request an SMS. */
            }
            return;
          }
          // No WIPP profile linked on this device: ask the server before opening the app,
          // so a number without an account stays on the auth screens instead of the demo inbox.
          try {
            const res = await signinOtp();
            if (cancelled) return;
            if (res.ok) {
              enterLinkedProfile(res.profile, phone);
              setFirebaseUser(true);
              setAuthReady(true);
              return;
            }
          } catch {
            /* Offline with nothing linked yet: stay on the auth screens. */
          }
          if (cancelled) return;
          setFirebaseUser(false);
          setAuthReady(true);
        })();
      });
    })();
    void hydratePrivateVault();
    void import("../lib/chat-lock").then(({ hydrateChatLock }) => hydrateChatLock());
    // Keep the encrypted inbox snapshot fresh as messages arrive (debounced in the store).
    const offSnapshot = useWippStore.subscribe((st, prev) => {
      if (st.serverConnected && (st.messages !== prev.messages || st.chats !== prev.chats)) {
        void import("../lib/store").then(({ scheduleInboxSave }) => scheduleInboxSave(useWippStore.getState));
      }
    });
    void import("../lib/push/prefs").then(async ({ loadNotifPrefs }) => {
      const prefs = await loadNotifPrefs();
      useWippStore.setState({ notifs: prefs.notifs, pushMaster: prefs.pushMaster });
    });
    const stopPush = bootstrapPush();
    return () => {
      offSnapshot();
      cancelled = true;
      stop();
      stopPush();
    };
  }, []);

  // Started by a call while the phone was locked, before the sign-in could be read: when WIPP is opened,
  // start again so the saved sign-in is found (instead of staying on the sign-in screen).
  // iPhone only (keychain locked): on Android, "active" also fires right after each reload while the
  // sign-in is still loading, so WIPP restarted in a loop (about every 2 s) and never opened.
  // Event icon of the home screen (chosen in the admin panel).
  useEffect(() => {
    void import("../lib/app-icon").then((m) => m.startAppIconSync());
  }, []);

  // Meta SDK (ad installs): Apple's tracking question at the first launch, then the SDK starts.
  useEffect(() => {
    void import("../lib/meta-ads").then((m) => m.startMetaAds());
  }, []);

  useEffect(() => {
    if (Platform.OS !== "ios") return;
    let prev = AppState.currentState;
    const sub = AppState.addEventListener("change", (st) => {
      const fromBackground = prev === "background";
      prev = st;
      // Only when coming back from the background, and at most once per launch (never a loop).
      if (st !== "active" || !fromBackground || reloadedForSignIn || useWippStore.getState().onboarded) return;
      void import("../lib/firebase-phone").then(async ({ currentFirebaseUser, hasStoredFirebaseUser }) => {
        if (currentFirebaseUser() || !(await hasStoredFirebaseUser())) return;
        reloadedForSignIn = true;
        const { reloadAppAsync } = await import("expo");
        await reloadAppAsync("signed-in user saved but not loaded at launch").catch(() => undefined);
      });
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!introDone || !authReady) return;
    const s = useWippStore.getState();
    const name = s.stack.at(-1)?.name;
    if (firebaseUser || s.onboarded) {
      if (!name || name === "splash" || AUTH.has(name)) s.goTab("chats");
    } else if (!s.stack.length || name === "splash") {
      // Came back while waiting for a sign-in code: reopen the code screen,
      // or the profile screen when the code was already accepted (never ask for a used code again).
      void import("../lib/auth-flow").then(async ({ restorePendingCode }) => {
        const back = await restorePendingCode();
        const now = useWippStore.getState();
        if (now.stack.at(-1)?.name && now.stack.at(-1)?.name !== "splash") return;
        if (back) {
          useWippStore.setState((st) => ({
            pendingSignup: {
              ...st.pendingSignup,
              phone: back.phone,
              country: back.country ?? st.pendingSignup.country,
              ...(back.screen === "profile" ? { mode: "signup" as const } : {}),
            },
          }));
        }
        now.replace(back ? { name: back.screen === "profile" ? "profile-reference" : "sms-reference" } : { name: "onboarding" });
      });
    }
  }, [introDone, authReady, firebaseUser]);

  useEffect(() => {
    if (!onboarded) return;
    void useWippStore.getState().ensureCrypto();
    void useWippStore.getState().syncServerInbox();
    void onSessionReady();
    void import("../lib/presence").then(({ startPresence }) => startPresence());
    let stop = () => {};
    void import("../lib/messaging/live-client").then(({ startMessageStream }) => {
      stop = startMessageStream((event) => {
        void useWippStore.getState().applyLiveEvent(event);
      });
    });
    // One phone per account: check now and each time WIPP comes back.
    void import("../lib/device-lock").then(({ checkThisDevice }) => checkThisDevice());
    const sub = AppState.addEventListener("change", (st) => {
      if (st === "active") {
        void import("../lib/device-lock").then(({ checkThisDevice }) => checkThisDevice());
        void useWippStore.getState().syncServerInbox();
      } else if (st === "background") {
        // Locked conversations ask for the code again after the app was left.
        void import("../lib/chat-lock").then(({ relockAllChats }) => relockAllChats());
      }
    });
    // Contacts' new profile photos and names show up within ~2 minutes while WIPP is open.
    const refresh = setInterval(() => {
      if (AppState.currentState === "active") void useWippStore.getState().syncServerInbox();
    }, 120_000);
    // Long-press on the WIPP icon → "WIPP Touch" opens the Touch screen directly.
    let offQuick = () => {};
    void import("expo-quick-actions")
      .then((QA) => {
        const open = (a?: { id?: string } | null) => {
          if (a?.id !== "wipp-touch") return;
          if (useWippStore.getState().stack.at(-1)?.name !== "wgo-touch") useWippStore.getState().push({ name: "wgo-touch" });
        };
        if (Platform.OS === "android") {
          void QA.setItems([{ id: "wipp-touch", title: tr("WIPP Touch"), subtitle: tr("Rapprochez vos téléphones"), params: { screen: "wgo-touch" } }]).catch(() => undefined);
        }
        open(QA.initial);
        const sub = QA.addListener(open);
        offQuick = () => sub.remove();
      })
      .catch(() => undefined);
    let unbind = () => {};
    let offMatch = () => {};
    void import("../lib/proximity/lifecycle").then(({ bindProximityLifecycle, syncProximityLifecycle }) => {
      unbind = bindProximityLifecycle();
      void syncProximityLifecycle(useWippStore.getState().stack.at(-1)?.name ?? "chats");
    });
    void import("../lib/proximity/touch-passive").then(({ onPassiveTouchMatch }) => {
      // Bump felt while WIPP was simply open, paired with a phone in WIPP Touch: show the card here.
      offMatch = onPassiveTouchMatch((sessionId) => {
        if (useWippStore.getState().stack.at(-1)?.name !== "wgo-touch") {
          useWippStore.getState().push({ name: "wgo-touch", adopt: sessionId });
        }
      });
    });
    return () => {
      stop();
      sub.remove();
      clearInterval(refresh);
      unbind();
      offQuick();
      offMatch();
    };
  }, [onboarded]);

  useEffect(() => {
    if (!onboarded) return;
    void import("../lib/proximity/lifecycle").then(({ syncProximityLifecycle }) => {
      void syncProximityLifecycle(top.name);
    });
  }, [onboarded, top.name]);

  useEffect(() => {
    if (!authReady || !firebaseUser || !hasShareIntent) return;
    const current = useWippStore.getState().stack.at(-1)?.name;
    if (current === "share-inbox") return;
    useWippStore.getState().push({ name: "share-inbox" });
  }, [authReady, firebaseUser, hasShareIntent, top.name]);

  if (!introDone || !authReady) {
    if (forCall) return <View style={{ flex: 1, backgroundColor: "#02081e" }} />;
    return <IntroSplash onDone={() => setIntroDone(true)} />;
  }

  noteScreen(top.name);
  const webPreview = Platform.OS === "web";
  const frameWidth = webPreview ? Math.min(430, contentWidth || 430) : tablet ? contentWidth : "100%";

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: webPreview ? "#05070c" : colors.bg,
        alignItems: tablet || webPreview ? "center" : "stretch",
      }}
    >
      <View
        // Changement de thème : remonter les écrans pour qu'ils relisent la palette
        // (la pile de navigation vit dans le store et est conservée).
        key={theme}
        style={{
          flex: 1,
          width: frameWidth,
          maxWidth: webPreview ? 430 : tablet ? contentWidth : undefined,
          overflow: "visible",
        }}
      >
        {Platform.OS === "web" ? <View nativeID="wipp-recaptcha" /> : <RecaptchaHost />}
        <ScreenProtectionHost>
          <ScreenErrorBoundary
            resetKey={JSON.stringify(top)}
            onBack={() => {
              const st = useWippStore.getState();
              if (st.stack.length > 1) st.pop();
              else st.goTab("chats");
            }}
          >
            <EdgeSwipeBack
              key={stack.length}
              enabled={swipeBack}
              onBack={() => useWippStore.getState().pop()}
              under={underScreen ? <ScreenSwitch screen={underScreen} /> : null}
            >
              <ScreenSwitch screen={top} />
            </EdgeSwipeBack>
          </ScreenErrorBoundary>
          {showTabs ? <TabBar active={top.name} /> : null}
          <ScreenErrorBoundary resetKey="live" silent onBack={() => useLiveSession.getState().clear()}>
            <LiveHost top={top} />
          </ScreenErrorBoundary>
          <ScreenErrorBoundary resetKey="call" silent onBack={() => undefined}>
            <CallOverlay />
          </ScreenErrorBoundary>
        </ScreenProtectionHost>
      </View>
    </View>
  );
}
