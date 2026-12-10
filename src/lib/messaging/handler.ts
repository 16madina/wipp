import {
  acceptTouchCode,
  cancelTouchShare,
  createTouchShare,
  getTouchShare,
  peekTouchCodePublic,
  rejectTouchCode,
  resolveTouchCode,
  WIPP_TOUCH_CODE_ENTROPY_BITS,
  WIPP_TOUCH_CODE_LENGTH,
  WIPP_TOUCH_SERVICE_UUID,
} from "@/lib/messaging/touch";
import {
  getDetectStatus,
  reportTouchDetect,
  reportTouchShock,
} from "@/lib/messaging/touch-bump";
import { getTouchBumpConfig } from "@/lib/messaging/touch-config";
import { TOUCH_RL, touchRateLimit } from "@/lib/messaging/touch-rate-limit";
import { getNearbyVisibility, resolveNearbyToken, setNearbyVisibility } from "@/lib/messaging/nearby";
import { DatabaseConfigError, productionDatabaseMissing } from "@/lib/db";
import {
  getMyBusinessCard,
  getPublicBusinessCard,
  getBusinessCardByOwner,
  issueTempQr,
  listPublicBusinessCards,
  listIncomingConnectionRequests,
  redeemTempQr,
  respondConnectionRequest,
  saveMyBusinessCard,
  sendConnectionRequest,
  listBusinessChatContexts,
  openBusinessChat,
} from "@/lib/messaging/social";
import { liveKitPublicConfig } from "@/lib/livekit/config";
import { mintCallToken } from "@/lib/livekit/token";
import {
  answerCallInvite,
  createCallInvite,
  getOutgoingCallStatus,
  hangupCallInvite,
  listIncomingCalls,
  registerPushToken,
  unregisterPushToken,
} from "@/lib/messaging/calls";
import {
  WippHttpError,
  adminBlockUser,
  adminListFlags,
  adminListRecentMessages,
  adminListUsers,
  adminStats,
  adminUnblockUser,
  claimLinkCode,
  createLinkCode,
  deleteAccount,
  deleteOwnAccount,
  ensureMessagingReady,
  getLinkStatus,
  getOrCreateDm,
  linkAdminPhone,
  listChats,
  listDevices,
  listMessages,
  isUsernameAvailable,
  linkFirebaseThirdPartyProfile,
  loginProfile,
  logoutSession,
  publishE2ePublicKey,
  registerProfile,
  resolveSession,
  searchProfiles,
  sendMessage,
  blockUser,
  listMyBlocks,
  unblockUser,
  setDisappear,
  assertNotBlocked,
} from "./server";

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "86400",
};

function withCors(response: Response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function json(data: unknown, status = 200) {
  return withCors(
    new Response(JSON.stringify(data), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  );
}

function dbCode(err: unknown): string {
  return typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
}

function safeDbMessage(err: unknown): { code: string; message: string } | null {
  const code = dbCode(err);
  if (code === "WP001") return { code: "offensive_text", message: "Ce texte contient un mot interdit. Modifie-le et réessaie." };
  if (code === "22P02") return { code: "invalid_payload", message: "Une information envoyée n’a pas le format attendu." };
  if (code === "23505") return { code: "conflict", message: "Cette fiche existe déjà." };
  if (code === "23503") return { code: "missing_profile", message: "Profil WIPP introuvable." };
  if (code === "23502") return { code: "invalid_payload", message: "Une information obligatoire est manquante." };
  if (code === "42501") return { code: "forbidden", message: "Permission refusée pour cette fiche." };
  if (code === "42P01") return { code: "unavailable", message: "Cette fonction n’est pas encore disponible sur le serveur." };
  return null;
}

function errorResponse(err: unknown) {
  if (err instanceof DatabaseConfigError) {
    return json({ error: "config_error", message: err.message }, 503);
  }
  if (err instanceof WippHttpError) {
    return json({ error: err.code, message: err.message }, err.status);
  }
  const safe = safeDbMessage(err);
  const code = dbCode(err);
  const raw = err instanceof Error ? err.message : "";
  console.error("[wipp-api]", code || "internal", raw.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]").slice(0, 300));
  if (safe) return json({ error: safe.code, message: safe.message }, 400);
  return json({ error: "internal", message: "Le serveur n’a pas pu enregistrer. Réessaie." }, 500);
}

/** Preflight for mobile / cross-origin web clients. */
export function handleWippOptions() {
  return withCors(new Response(null, { status: 204 }));
}

function bearer(request: Request) {
  const h = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m?.[1]?.trim() || null;
}

function pathParts(request: Request) {
  const url = new URL(request.url);
  const raw = url.pathname.replace(/^\/api\/wipp\/?/, "");
  return raw.split("/").filter(Boolean);
}

async function readBody<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new WippHttpError(400, "bad_json", "JSON invalide.");
  }
}

export async function handleWippApi(request: Request): Promise<Response> {
  try {
    const method = request.method.toUpperCase();
    if (method === "OPTIONS") {
      return handleWippOptions();
    }

    if (productionDatabaseMissing()) {
      return json({ error: "config_error", message: "DATABASE_URL est requis en production." }, 503);
    }

    await ensureMessagingReady();
    const parts = pathParts(request);
    const [a, b, c, d, e] = parts;

    if (method === "GET" && a === "health") {
      const livekit = liveKitPublicConfig();
      return json({
        ok: true,
        service: "wipp-messaging",
        ...(process.env.NODE_ENV === "production" ? {} : { demoPassword: "wipp-demo" }),
        livekit,
        touch: {
          serviceUuid: WIPP_TOUCH_SERVICE_UUID,
          codeLength: WIPP_TOUCH_CODE_LENGTH,
          codeEntropyBits: WIPP_TOUCH_CODE_ENTROPY_BITS,
          bump: await getTouchBumpConfig(),
        },
      });
    }

    // Event icon of the home screen (public: asked by every app at launch, even signed out).
    if (method === "GET" && a === "app-icon") {
      return json(await (await import("./admin")).currentAppIcon());
    }

    // Wippmoji Studio (personal animated stickers).
    if (a === "wippmoji") {
      const me = await resolveSession(bearer(request));
      const w = await import("@/lib/wippmoji/service");
      if (method === "GET" && b === "status") return json(await w.wippmojiStatus(me.id));
      if (method === "GET" && b === "library") return json(await w.listWippmojiLibrary(me.id));
      if (method === "POST" && b === "avatars" && !c) {
        return json(await w.createWippmojiAvatar(me.id, await readBody<{ photo?: string; style?: string; consent?: boolean; framing?: string; kind?: string }>(request)));
      }
      if (method === "POST" && b === "avatars" && c && d === "delete") return json(await w.deleteWippmojiAvatar(me.id, c));
      if (method === "POST" && b === "packs" && !c) {
        return json(await w.createWippmojiPack(me.id, await readBody<{ avatarId?: string; expressions?: string[]; language?: string | null; type?: string; purchase?: { productId?: string; transactionId?: string } }>(request)));
      }
      if (method === "GET" && b === "packs" && c) return json(await w.getWippmojiPack(me.id, c));
      throw new WippHttpError(404, "not_found", "Route inconnue.");
    }

    if (method === "GET" && a === "calls" && b === "config") {
      return json(liveKitPublicConfig());
    }

    if (method === "POST" && a === "calls" && b === "token") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ callId?: string; video?: boolean }>(request);
      if (!body.callId?.trim()) throw new WippHttpError(400, "call_required", "callId requis");
      const { authorizeLiveKitJoin } = await import("@/lib/messaging/calls");
      const { deviceAllowed } = await import("./device-lock");
      if (!(await deviceAllowed(me.id, request.headers.get("x-wipp-installation")))) {
        throw new WippHttpError(409, "device_replaced", "Ton compte est maintenant utilisé sur un autre téléphone.");
      }
      const allowed = await authorizeLiveKitJoin(me.id, body.callId.trim());
      const identity = `p_${me.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 40)}`;
      const token = await mintCallToken({
        roomName: allowed.roomName,
        identity,
        displayName: me.displayName || `@${me.username}`,
        metadata: JSON.stringify({ username: me.username, avatar: me.avatarUrl ?? null }),
        video: Boolean(body.video) || allowed.kind === "video",
      });
      return json(token);
    }

    if (method === "POST" && a === "calls" && b === "group" && !c) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ chatId?: string; kind?: "audio" | "video" }>(request);
      if (!body.chatId?.trim()) throw new WippHttpError(400, "chat_required", "chatId requis");
      const { createGroupCall } = await import("@/lib/messaging/calls");
      return json({ invite: await createGroupCall({ callerId: me.id, chatId: body.chatId, kind: body.kind }) }, 201);
    }

    if (a === "calls" && b === "links") {
      const links = await import("@/lib/messaging/calls");
      // Public: lets wippapp.com/c/<code> show « Appel WIPP de @x » to someone without the app.
      if (method === "GET" && c === "peek" && d) return json(await links.peekCallLink(d));
      const me = await resolveSession(bearer(request));
      if (method === "POST" && !c) {
        const body = await readBody<{ kind?: string; hours?: number }>(request);
        return json({ link: await links.createCallLink(me.id, body.kind, body.hours) }, 201);
      }
      if (method === "GET" && !c) return json({ links: await links.listCallLinks(me.id) });
      if (method === "POST" && c === "join") {
        const body = await readBody<{ token?: string }>(request);
        return json(await links.joinCallLink(me.id, body.token ?? ""));
      }
      if (method === "POST" && c && d === "revoke") return json(await links.revokeCallLink(me.id, c));
    }

    if (method === "GET" && a === "calls" && b === "group" && c && d === "active") {
      const me = await resolveSession(bearer(request));
      const { activeGroupCall } = await import("@/lib/messaging/calls");
      return json({ call: await activeGroupCall(me.id, c) });
    }

    if (method === "POST" && a === "calls" && b === "group" && c && d === "state") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ state?: string }>(request);
      const { setGroupCallState } = await import("@/lib/messaging/calls");
      return json(await setGroupCallState({ meId: me.id, callId: c, state: body.state ?? "" }));
    }

    if (method === "POST" && a === "devices" && b === "push" && c === "unregister") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ token?: string; installationId?: string }>(request);
      return json(
        await unregisterPushToken({
          profileId: me.id,
          token: body.token,
          installationId: body.installationId,
        }),
      );
    }

    if (method === "POST" && a === "devices" && b === "push") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{
        token?: string;
        platform?: string;
        kind?: string;
        installationId?: string;
        lang?: string;
      }>(request);
      // A phone replaced by another one no longer registers for this account's calls and notifications.
      const { deviceAllowed } = await import("./device-lock");
      if (!(await deviceAllowed(me.id, body.installationId))) return json({ ok: false, reason: "device_replaced" });
      const result = await registerPushToken({
        profileId: me.id,
        token: body.token ?? "",
        platform: body.platform,
        kind: body.kind,
        installationId: body.installationId,
        lang: body.lang,
      });
      return json(result);
    }

    if (method === "POST" && a === "chats" && b && c === "notify" && !d) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ messageId?: string; vault?: boolean }>(request);
      const { notifyStoredMessage } = await import("./message-actions");
      return json(await notifyStoredMessage(me.id, b, body.messageId ?? "", Boolean(body.vault)));
    }

    if (a === "presence") {
      const me = await resolveSession(bearer(request));
      const pr = await import("./presence");
      if (method === "POST" && b === "ping") return json(await pr.pingPresence(me.id));
      if (method === "POST" && b === "leave") return json(await pr.leavePresence(me.id));
      if (method === "GET" && b === "settings") return json(await pr.myPresenceSettings(me.id));
      if (method === "POST" && b === "settings") {
        const body = await readBody<{ hidden?: boolean }>(request);
        return json(await pr.setPresenceHidden(me.id, Boolean(body.hidden)));
      }
      if (method === "GET" && b === "hidden-from") return json({ ids: await pr.hiddenFromList(me.id) });
      if (method === "POST" && b === "hidden-from") {
        const body = await readBody<{ viewerId?: string; hidden?: boolean }>(request);
        if (!body.viewerId) throw new WippHttpError(400, "viewer_required", "Contact requis.");
        return json(await pr.setHiddenFrom(me.id, body.viewerId.replace(/^srvuser:/, ""), Boolean(body.hidden)));
      }
      if (method === "POST" && b === "of") {
        const body = await readBody<{ ids?: string[] }>(request);
        return json({ presence: await pr.presenceOf(me.id, Array.isArray(body.ids) ? body.ids : []) });
      }
      throw new WippHttpError(404, "not_found", "Route inconnue.");
    }

    if (method === "POST" && a === "device" && b === "claim" && !c) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ installationId?: string; platform?: string; force?: boolean }>(request);
      const { claimDevice } = await import("./device-lock");
      return json(await claimDevice({ profileId: me.id, installationId: body.installationId, platform: body.platform, force: Boolean(body.force) }));
    }

    if (method === "POST" && a === "push" && b === "connection") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ username?: string; requestId?: string }>(request);
      const sql = await import("@/lib/db").then((m) => m.getSql()).then((s) => s);
      const username = (body.username ?? "").trim().replace(/^@/, "").toLowerCase();
      try {
        const rows = body.requestId
          ? await sql<{ id: string; recipient_id: string; expires_at: string }>`
              select id, recipient_id, expires_at::text
              from wipp_connection_requests
              where id = ${body.requestId} and sender_id = ${me.id} and status = ${"pending"}
              limit 1
            `
          : username
            ? await sql<{ id: string; recipient_id: string; expires_at: string }>`
                select r.id, r.recipient_id, r.expires_at::text
                from wipp_connection_requests r
                join wipp_profiles p on p.id = r.recipient_id
                where r.sender_id = ${me.id}
                  and r.status = ${"pending"}
                  and lower(p.username) = ${username}
                order by r.created_at desc
                limit 1
              `
            : [];
        const row = rows[0];
        if (!row || Date.parse(row.expires_at) <= Date.now()) {
          return json({ ok: false, skipped: true });
        }
        const { notifyConnectionRequest } = await import("@/lib/push/notify");
        await notifyConnectionRequest({
          senderId: me.id,
          recipientId: row.recipient_id,
          requestId: row.id,
          senderName: me.displayName,
        });
        return json({ ok: true, requestId: row.id });
      } catch {
        return json({ ok: false, skipped: true });
      }
    }

    if (method === "GET" && a === "places" && b === "pharmacies") {
      const me = await resolveSession(bearer(request));
      const rl = touchRateLimit(`places:${me.id}`, 30, 60_000);
      if (!rl.ok) throw new WippHttpError(429, "rate_limited", `Trop de recherches. Réessaie dans ${rl.retryAfterSec}s.`);
      const url = new URL(request.url);
      const lang = (url.searchParams.get("lang") || "fr").slice(0, 5);
      const places = await import("@/lib/pharmacy/places");
      if (c === "duty") {
        const lat = Number(url.searchParams.get("lat"));
        const lng = Number(url.searchParams.get("lng"));
        const { onDutyPharmacies } = await import("@/lib/pharmacy/duty");
        return json(await onDutyPharmacies(lat, lng, async () => (await places.nearbyPharmacies(lat, lng, lang)).places));
      }
      const q = url.searchParams.get("q");
      if (q) return json(await places.pharmaciesByText(q, lang));
      return json(await places.nearbyPharmacies(Number(url.searchParams.get("lat")), Number(url.searchParams.get("lng")), lang));
    }

    if (method === "POST" && a === "touch" && b === "passive-bump" && !c) {
      const me = await resolveSession(bearer(request));
      const rl = touchRateLimit(`touch:passive:${me.id}`, 30, 60_000);
      if (!rl.ok) return json({ session: null });
      const ts = await import("@/lib/messaging/touch-session");
      const body = await readBody<{ platform?: string; caps?: { motion?: boolean; uwb?: boolean; uwbKind?: string; uwbCapable?: boolean }; at?: number; peak?: number; durMs?: number; energy?: number; rtt?: number }>(request);
      return json(await ts.passiveTouchBump(me.id, body));
    }

    if (a === "touch" && b === "session") {
      const me = await resolveSession(bearer(request));
      const ts = await import("@/lib/messaging/touch-session");
      if (method === "POST" && !c) {
        const rl = touchRateLimit(`touch:session:${me.id}`, 20, 60_000);
        if (!rl.ok) throw new WippHttpError(429, "rate_limited", `Trop de tentatives. Réessaie dans ${rl.retryAfterSec}s.`);
        const body = await readBody<{ platform?: string; caps?: { motion?: boolean; uwb?: boolean; uwbKind?: string; uwbCapable?: boolean } }>(request);
        return json(await ts.startTouchSession(me.id, body), 201);
      }
      if (method === "GET" && c && !d) return json(await ts.view(me.id, c));
      if (method === "POST" && c && d === "bump") {
        const body = await readBody<{ at?: number; peak?: number; durMs?: number; energy?: number; rtt?: number }>(request);
        return json(await ts.reportTouchBump(me.id, c, body));
      }
      if (method === "POST" && c && d === "uwb-token") {
        const body = await readBody<{ token?: string }>(request);
        return json(await ts.postTouchUwbToken(me.id, c, body.token ?? ""));
      }
      if (method === "POST" && c && d === "uwb-result") {
        const body = await readBody<{ distanceCm?: number | null; status?: string }>(request);
        return json(await ts.postTouchUwbResult(me.id, c, body));
      }
      if (method === "POST" && c && d === "accept") return json(await ts.acceptTouchSession(me.id, c));
      if (method === "POST" && c && d === "propose") {
        const body = await readBody<{ type?: string; minutes?: number }>(request);
        return json(await ts.proposeTouchConnection(me.id, c, body));
      }
      if (method === "POST" && c && d === "proposal") {
        const body = await readBody<{ accept?: boolean }>(request);
        return json(await ts.respondTouchProposal(me.id, c, body.accept === true));
      }
      if (method === "POST" && c && d === "decline") return json(await ts.declineTouchSession(me.id, c));
      if (method === "POST" && c && d === "cancel") {
        const body = await readBody<{ diag?: { spikes?: number; maxPeak?: number } | null }>(request);
        return json(await ts.cancelTouchSession(me.id, c, body.diag));
      }
    }

    if (method === "GET" && a === "touch" && b === "time") {
      return json({ serverNow: Date.now() });
    }

    if (method === "POST" && a === "touch" && b === "share" && c && d === "shock") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ shockedAt?: number }>(request);
      const result = await reportTouchShock(me.id, c, body.shockedAt ?? Date.now());
      return json(result);
    }

    if (method === "POST" && a === "touch" && b === "share" && c && d === "cancel") {
      const me = await resolveSession(bearer(request));
      const invite = await cancelTouchShare(me.id, c);
      return json({ invite });
    }

    if (method === "POST" && a === "touch" && b === "share" && !c) {
      const me = await resolveSession(bearer(request));
      const rl = touchRateLimit(`touch:create:${me.id}`, TOUCH_RL.create.limit, TOUCH_RL.create.windowMs);
      if (!rl.ok) {
        throw new WippHttpError(429, "rate_limited", `Trop de partages. Réessaie dans ${rl.retryAfterSec}s.`);
      }
      const invite = await createTouchShare(me.id);
      return json({ invite }, 201);
    }

    if (method === "GET" && a === "touch" && b === "share" && c && !d) {
      const me = await resolveSession(bearer(request));
      const invite = await getTouchShare(me.id, c);
      return json({ invite });
    }

    if (method === "POST" && a === "touch" && b === "detect" && !c) {
      const me = await resolveSession(bearer(request));
      const rl = touchRateLimit(`touch:detect:${me.id}`, TOUCH_RL.resolve.limit, TOUCH_RL.resolve.windowMs);
      if (!rl.ok) {
        throw new WippHttpError(429, "rate_limited", `Trop de tentatives. Réessaie dans ${rl.retryAfterSec}s.`);
      }
      const body = await readBody<{
        code?: string;
        rssiSamples?: number[];
        detectedAt?: number;
        shockAt?: number | null;
        platform?: string;
        foreground?: boolean;
        channel?: "ble" | "nfc" | "manual" | "qr";
      }>(request);
      if (!body.code?.trim()) throw new WippHttpError(400, "bad_request", "code requis");
      const result = await reportTouchDetect({
        code: body.code,
        profileId: me.id,
        rssiSamples: body.rssiSamples || [],
        detectedAt: body.detectedAt ?? Date.now(),
        shockAt: body.shockAt,
        platform: body.platform,
        foreground: body.foreground,
        channel: body.channel,
      });
      return json(result);
    }

    if (method === "GET" && a === "touch" && b === "detect" && c && d === "status") {
      const me = await resolveSession(bearer(request));
      const result = await getDetectStatus(me.id, c);
      return json(result);
    }

    if (method === "GET" && a === "touch" && b === "config") {
      return json({ bump: await getTouchBumpConfig() });
    }

    if (method === "GET" && a === "touch" && b === "peek" && c) {
      const ip =
        request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
        request.headers.get("x-real-ip") ||
        "anon";
      const rl = touchRateLimit(`touch:peek:${ip}`, 30, 60_000);
      if (!rl.ok) {
        throw new WippHttpError(429, "rate_limited", `Trop de requêtes. Réessaie dans ${rl.retryAfterSec}s.`);
      }
      const peek = await peekTouchCodePublic(c);
      return json({ peek });
    }

    if (method === "GET" && a === "touch" && b === "code" && c) {
      const me = await resolveSession(bearer(request));
      const url = new URL(request.url);
      const source = url.searchParams.get("source") || "ble";
      const manual = source === "manual" || source === "qr" || source === "nfc";
      const cfg = manual ? TOUCH_RL.manual : TOUCH_RL.resolve;
      const rl = touchRateLimit(`touch:resolve:${me.id}`, cfg.limit, cfg.windowMs);
      if (!rl.ok) {
        throw new WippHttpError(429, "rate_limited", `Trop de tentatives. Réessaie dans ${rl.retryAfterSec}s.`);
      }
      const invite = await resolveTouchCode(me.id, c, { source });
      return json({ invite });
    }

    if (method === "POST" && a === "touch" && b === "code" && c && d === "accept") {
      const me = await resolveSession(bearer(request));
      const rl = touchRateLimit(`touch:accept:${me.id}`, TOUCH_RL.accept.limit, TOUCH_RL.accept.windowMs);
      if (!rl.ok) {
        throw new WippHttpError(429, "rate_limited", `Trop de tentatives. Réessaie dans ${rl.retryAfterSec}s.`);
      }
      const invite = await acceptTouchCode(me.id, c);
      return json({ invite });
    }

    if (method === "POST" && a === "touch" && b === "code" && c && d === "reject") {
      const me = await resolveSession(bearer(request));
      const rl = touchRateLimit(`touch:reject:${me.id}`, TOUCH_RL.reject.limit, TOUCH_RL.reject.windowMs);
      if (!rl.ok) {
        throw new WippHttpError(429, "rate_limited", `Trop de tentatives. Réessaie dans ${rl.retryAfterSec}s.`);
      }
      const invite = await rejectTouchCode(me.id, c);
      return json({ invite });
    }

    if (method === "POST" && a === "cron" && b === "live-reminders") {
      const { runLiveReminders } = await import("./event-live");
      return json(await runLiveReminders(request.headers.get("x-wipp-cron") ?? ""));
    }

    if (method === "POST" && a === "cron" && b === "live-presence") {
      const { runLivePresence } = await import("./event-live");
      return json(await runLivePresence(request.headers.get("x-wipp-cron") ?? ""));
    }
    if (method === "GET" && a === "live-mine" && !b) {
      const me = await resolveSession(bearer(request));
      const { myActiveLive } = await import("./event-live");
      return json(await myActiveLive(me.id));
    }

    if (a === "lives" && b) {
      const me = await resolveSession(bearer(request));
      const live = await import("./event-live");
      if (method === "POST" && c === "beat") return json(await live.hostBeat(me.id, decodeURIComponent(b)));
      const eventId = decodeURIComponent(b);
      if (method === "GET" && !c) return json(await live.getEventLive(me.id, eventId));
      if (method === "POST" && !c) {
        const body = await readBody<{ visibility?: string; mode?: string; durationMin?: number; maxViewers?: number; showRegistered?: boolean }>(request);
        return json(await live.saveEventLive(me.id, eventId, body));
      }
      if (method === "POST" && c === "register") return json(await live.registerEventLive(me.id, eventId, true));
      if (method === "POST" && c === "unregister") return json(await live.registerEventLive(me.id, eventId, false));
      if (method === "POST" && c === "invite") {
        const body = await readBody<{ usernames?: string[] }>(request);
        return json(await live.inviteToEventLive(me.id, eventId, Array.isArray(body.usernames) ? body.usernames : []));
      }
      if (method === "POST" && c === "link") return json(await live.newInviteLink(me.id, eventId));
      if (method === "POST" && c === "link-revoke") return json(await live.revokeInviteLink(me.id, eventId));
      if (method === "POST" && c === "join-link") {
        const body = await readBody<{ k?: string }>(request);
        return json(await live.acceptInviteLink(me.id, eventId, String(body.k ?? "")));
      }
      if (method === "POST" && c === "start") return json(await live.startEventLive(me.id, eventId));
      if (method === "POST" && c === "end") return json(await live.endEventLive(me.id, eventId, false));
      if (method === "POST" && c === "cancel") return json(await live.endEventLive(me.id, eventId, true));
      if (method === "POST" && c === "token") return json(await live.eventLiveToken(me.id, eventId, me.displayName || me.username, me.avatarUrl));
      if (method === "POST" && c === "settings") {
        const body = await readBody<{ commentsOn?: boolean; reactionsOn?: boolean; questionsOn?: boolean; qaMode?: boolean }>(request);
        return json(await live.setEventLiveSettings(me.id, eventId, body));
      }
      if (method === "POST" && c === "ban") {
        const body = await readBody<{ identity?: string }>(request);
        return json(await live.banFromEventLive(me.id, eventId, String(body.identity ?? "")));
      }
      if (method === "GET" && c === "stage") return json(await live.liveStage(me.id, eventId));
      if (method === "POST" && c === "stage") {
        const body = await readBody<{ action?: string; pid?: string; up?: boolean; accept?: boolean; micRevoked?: boolean; camRevoked?: boolean; identity?: string | null; mode?: string }>(request);
        const pid = String(body.pid ?? "");
        switch (body.action) {
          case "hand": return json(await live.setHand(me.id, eventId, body.up !== false));
          case "invite": return json(await live.inviteToStage(me.id, eventId, pid));
          case "dismiss": return json(await live.dismissStageRequest(me.id, eventId, pid));
          case "answer": return json(await live.answerStageInvite(me.id, eventId, Boolean(body.accept)));
          case "leave": return json(await live.leaveStage(me.id, eventId, pid || undefined));
          case "media": return json(await live.setSpeakerMedia(me.id, eventId, pid, { micRevoked: body.micRevoked, camRevoked: body.camRevoked }));
          case "feature": return json(await live.setFeatured(me.id, eventId, body.identity ?? null));
          case "mode": return json(await live.setLiveMode(me.id, eventId, String(body.mode ?? "")));
          case "sharing": return json(await live.setSharing(me.id, eventId, Boolean((body as { on?: boolean }).on)));
          case "layout": return json(await live.setStageLayout(me.id, eventId, String((body as { layout?: string }).layout ?? "")));
          default: throw new WippHttpError(400, "invalid", "Action inconnue.");
        }
      }
      if (method === "GET" && c === "summary") return json(await live.liveSummary(me.id, eventId));
      if (method === "POST" && c === "review") {
        const body = await readBody<{ rating?: number | null; text?: string }>(request);
        return json(await live.saveLiveReview(me.id, eventId, body));
      }
      if (method === "GET" && c === "questions") return json(await live.listLiveQuestions(me.id, eventId));
      if (method === "POST" && c === "questions" && !d) {
        const body = await readBody<{ text?: string }>(request);
        return json(await live.askLiveQuestion(me.id, eventId, String(body.text ?? "")));
      }
      if (method === "POST" && c === "questions" && d && e === "vote") {
        const body = await readBody<{ on?: boolean }>(request);
        return json(await live.voteLiveQuestion(me.id, eventId, decodeURIComponent(d), body.on !== false));
      }
      if (method === "POST" && c === "questions" && d && e === "moderate") {
        const body = await readBody<{ action?: string }>(request);
        return json(await live.moderateLiveQuestion(me.id, eventId, decodeURIComponent(d), String(body.action ?? "")));
      }
      if (method === "POST" && c === "comment") {
        const body = await readBody<{ text?: string }>(request);
        return json(await live.postLiveComment(me.id, me.displayName || me.username, eventId, String(body.text ?? "")));
      }
      if (method === "POST" && c === "delete-comment") {
        const body = await readBody<{ id?: string }>(request);
        return json(await live.deleteLiveComment(me.id, eventId, String(body.id ?? "")));
      }
    }

    if (a === "rewards") {
      const me = await resolveSession(bearer(request));
      const rewards = await import("./rewards");
      if (method === "GET" && !b) return json(await rewards.getMyRewards(me.id));
      if (method === "POST" && b === "referrer") {
        const body = await readBody<{ code?: string }>(request);
        return json(await rewards.setMyReferrer(me.id, String(body.code ?? "")));
      }
      if (method === "POST" && b === "redeem") {
        const body = await readBody<{ code?: string }>(request);
        return json(await rewards.redeemPinCode(me.id, String(body.code ?? "")));
      }
      if (method === "GET" && b === "top") return json(await rewards.topReferrers(me.id));
      if (method === "POST" && b === "certify") {
        const body = await readBody<{ profileId?: string; on?: boolean }>(request);
        return json(await rewards.setCertified(me.id, String(body.profileId ?? ""), Boolean(body.on)));
      }
    }

    if (method === "POST" && a === "profile" && b === "username" && !c) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ username?: string }>(request);
      const { changeMyUsername } = await import("./server");
      return json(await changeMyUsername(me.id, String(body.username ?? "")));
    }

    if (a === "profile" && b === "gender" && !c) {
      const me = await resolveSession(bearer(request));
      const nz = await import("@/lib/messaging/nearby-zones");
      if (method === "GET") return json(await nz.getMyGender(me.id));
      if (method === "POST") return json(await nz.setMyGender(me.id, (await readBody<{ gender?: unknown }>(request)).gender));
    }

    // À proximité par zone (sans Bluetooth). Les anciennes routes /nearby/visibility|resolve restent isolées.
    if (a === "nearby" && (b === "state" || b === "mode" || b === "cell" || b === "search" || b === "request" || b === "clear") && !c) {
      const me = await resolveSession(bearer(request));
      const nz = await import("@/lib/messaging/nearby-zones");
      if (method === "GET" && b === "state") return json(await nz.getNearbyState(me.id));
      if (method === "POST" && b === "mode") return json(await nz.setNearbyMode(me.id, await readBody<{ mode?: unknown; cell?: unknown }>(request)));
      if (method === "POST" && b === "cell") return json(await nz.refreshNearbyCell(me.id, (await readBody<{ cell?: unknown }>(request)).cell));
      if (method === "POST" && b === "search") return json(await nz.searchNearby(me.id, (await readBody<{ cell?: unknown }>(request)).cell));
      if (method === "POST" && b === "request") return json(await nz.requestFromNearby(me.id, String((await readBody<{ peerId?: string }>(request)).peerId ?? "")));
      if (method === "POST" && b === "clear") return json(await nz.clearNearby(me.id));
    }

    if (method === "POST" && a === "nearby" && b === "visibility") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ durationMin?: number }>(request);
      const result = await setNearbyVisibility(me.id, body.durationMin ?? 0);
      return json(result);
    }

    if (method === "GET" && a === "nearby" && b === "visibility") {
      const me = await resolveSession(bearer(request));
      return json(await getNearbyVisibility(me.id));
    }

    if (method === "POST" && a === "nearby" && b === "resolve") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ token?: string }>(request);
      if (!body.token?.trim()) throw new WippHttpError(400, "bad_request", "token requis");
      return json(await resolveNearbyToken(me.id, body.token));
    }

    if (method === "POST" && a === "calls" && b === "invite") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{
        peerUsername?: string;
        peerId?: string;
        kind?: "audio" | "video";
      }>(request);
      const invite = await createCallInvite({
        callerId: me.id,
        peerUsername: body.peerUsername,
        peerId: body.peerId,
        kind: body.kind,
      });
      return json({ invite }, 201);
    }

    if (method === "GET" && a === "calls" && b === "history") {
      const me = await resolveSession(bearer(request));
      const { listCallHistory } = await import("@/lib/messaging/calls");
      return json({ calls: await listCallHistory(me.id) });
    }

    if (method === "GET" && a === "calls" && b === "incoming") {
      const me = await resolveSession(bearer(request));
      const invites = await listIncomingCalls(me.id);
      return json({ invites });
    }

    if (method === "GET" && a === "calls" && b && c === "status") {
      const me = await resolveSession(bearer(request));
      const invite = await getOutgoingCallStatus(me.id, b);
      return json({ invite });
    }

    if (method === "POST" && a === "calls" && b && c === "answer") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ accept?: boolean }>(request);
      const invite = await answerCallInvite({
        meId: me.id,
        callId: b,
        accept: body.accept !== false,
      });
      return json({ invite });
    }

    if (method === "POST" && a === "calls" && b && c === "add") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ peerId?: string; peerUsername?: string }>(request);
      const { addToCallInvite } = await import("@/lib/messaging/calls");
      const invite = await addToCallInvite({ meId: me.id, callId: b, peerId: body.peerId, peerUsername: body.peerUsername });
      return json({ invite }, 201);
    }

    if (method === "POST" && a === "calls" && b && c === "hangup") {
      const me = await resolveSession(bearer(request));
      const invite = await hangupCallInvite({ meId: me.id, callId: b });
      return json({ invite });
    }

    if (method === "POST" && a === "calls" && b && !c) {
      // POST /calls/:id with { action: accept|reject|hangup }
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ action?: string; accept?: boolean }>(request);
      const action = body.action || (body.accept === false ? "reject" : body.accept ? "accept" : "hangup");
      if (action === "accept" || action === "reject") {
        const invite = await answerCallInvite({
          meId: me.id,
          callId: b,
          accept: action === "accept",
        });
        return json({ invite });
      }
      const invite = await hangupCallInvite({ meId: me.id, callId: b });
      return json({ invite });
    }

    // Sign-in code by Twilio Verify (Africa: WhatsApp first, SMS, voice). No session yet.
    if (a === "auth" && b === "otp") {
      const otp = await import("@/lib/auth/otp");
      if (method === "GET" && c === "config") return json(otp.otpConfig());
      if (method === "POST" && c === "send") {
        const body = await readBody<{ phone?: string; channel?: string }>(request);
        const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || null;
        return json(await otp.sendOtp({ phone: body.phone, channel: body.channel, ip }));
      }
      if (method === "POST" && c === "verify") {
        const body = await readBody<{ phone?: string; code?: string }>(request);
        return json(await otp.verifyOtp({ phone: body.phone, code: body.code }));
      }
    }

    // Password accounts are a local demo path. In production every account comes
    // from Firebase phone auth (auth/profile), so these two would skip the SMS.
    if (method === "POST" && (a === "register" || a === "login") && process.env.NODE_ENV === "production") {
      return json({ error: "password_auth_disabled", message: "Connecte-toi avec ton numéro de téléphone." }, 410);
    }

    if (method === "POST" && a === "register") {
      const body = await readBody<{ username?: string; password?: string; displayName?: string }>(request);
      const session = await registerProfile({
        username: body.username ?? "",
        password: body.password ?? "",
        displayName: body.displayName ?? "",
      });
      return json(session, 201);
    }

    if (method === "POST" && a === "login") {
      const body = await readBody<{ username?: string; phone?: string; password?: string }>(request);
      const session = await loginProfile({
        username: body.username,
        phone: body.phone,
        password: body.password ?? "",
      });
      return json(session);
    }

    if (method === "GET" && a === "auth" && b === "username") {
      const username = new URL(request.url).searchParams.get("u") ?? "";
      const available = await isUsernameAvailable(username);
      return json({ available });
    }

    if (method === "POST" && a === "auth" && b === "profile") {
      const token = bearer(request);
      if (!token) return json({ ok: false, error: "unauthorized", message: "Session requise." }, 401);
      const body = await readBody<{
        mode?: string;
        username?: string;
        firstName?: string;
        lastName?: string;
      }>(request);
      const linked = await linkFirebaseThirdPartyProfile(token, body);
      if (!linked.ok) return json(linked, 404);
      return json(linked);
    }

    if (method === "POST" && a === "logout") {
      await logoutSession(bearer(request));
      return json({ ok: true });
    }

    if (method === "POST" && a === "account" && b === "delete-self") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ confirm?: string }>(request);
      return json(await deleteOwnAccount(me.id, body.confirm ?? ""));
    }

    if (method === "POST" && a === "account" && b === "delete") {
      const body = await readBody<{ username?: string; password?: string }>(request);
      const result = await deleteAccount({
        username: body.username ?? "",
        password: body.password ?? "",
      });
      return json(result);
    }

    if (method === "GET" && a === "me") {
      const profile = await resolveSession(bearer(request));
      return json({ profile });
    }

    if (method === "PUT" && a === "me" && b === "e2e-key") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ publicJwk?: JsonWebKey }>(request);
      const profile = await publishE2ePublicKey(me.id, body.publicJwk);
      return json({ profile });
    }

    if (method === "PUT" && a === "me" && b === "admin-phone") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ phone?: string }>(request);
      const profile = await linkAdminPhone(me.id, body.phone ?? "");
      return json({ profile });
    }

    if (a === "staff") {
      // Admin panel (admin + moderators). Role checks happen inside each function.
      const me = await resolveSession(bearer(request));
      const adm = await import("./admin");
      const url = new URL(request.url);
      if (method === "GET" && b === "me") return json(await adm.adminMe(me.id));
      if (method === "GET" && b === "overview") return json(await adm.adminOverview(me.id));
      if (method === "GET" && b === "users") return json({ users: await adm.adminUsers(me.id, url.searchParams.get("q") ?? "") });
      if (method === "POST" && b === "users" && c && d === "role") {
        const body = await readBody<{ role?: string }>(request);
        return json(await adm.adminSetRole(me.id, c, body.role ?? ""));
      }
      if (method === "POST" && b === "users" && c && d === "suspend") {
        const body = await readBody<{ suspend?: boolean; reason?: string }>(request);
        return json(await adm.adminSuspend(me.id, c, body.suspend !== false, body.reason ?? ""));
      }
      if (method === "GET" && b === "suspended") return json({ users: await adm.adminSuspended(me.id) });
      if (method === "GET" && b === "reports" && !c) return json({ reports: await adm.adminReports(me.id, url.searchParams.get("status") ?? "open") });
      if (method === "POST" && b === "reports" && c && d === "resolve") {
        const body = await readBody<{ action?: string }>(request);
        return json(await adm.adminResolveReport(me.id, c, body.action ?? ""));
      }
      if (method === "POST" && b === "reports" && c && d === "open") return json(await adm.adminOpenReport(me.id, c));
      if (method === "GET" && b === "push" && c === "templates") return json({ templates: await adm.adminPushTemplates(me.id) });
      if (method === "PUT" && b === "push" && c === "templates" && d) {
        const body = await readBody<{ label?: string; title?: string; body?: string }>(request);
        return json(await adm.adminSavePushTemplate(me.id, d, body));
      }
      if (method === "POST" && b === "push" && c === "send") {
        const body = await readBody<{ title?: string; body?: string; target?: string; username?: string }>(request);
        return json(await adm.adminSendPush(me.id, body));
      }
      if (method === "GET" && b === "push" && c === "history") return json({ history: await adm.adminPushHistory(me.id) });
      if (method === "GET" && b === "audit") return json({ audit: await adm.adminAudit(me.id) });
      if (method === "GET" && b === "messages") return json({ messages: await adm.adminRecentMessages(me.id) });
      if (method === "GET" && b === "app-icon") return json(await adm.adminAppIcon(me.id));
      if (method === "PUT" && b === "app-icon") {
        const body = await readBody<{ icon?: string; until?: string | null }>(request);
        return json(await adm.adminSetAppIcon(me.id, body));
      }
      if (method === "GET" && b === "phone") return json(await adm.adminMyPhone(me.id));
      if (method === "PUT" && b === "phone") {
        const body = await readBody<{ phone?: string }>(request);
        return json(await adm.adminLinkPhone(me.id, body.phone ?? ""));
      }
    }

    if (method === "GET" && a === "admin" && b === "stats") {
      const me = await resolveSession(bearer(request));
      const stats = await adminStats(me.id);
      return json({ stats });
    }

    if (method === "GET" && a === "admin" && b === "users") {
      const me = await resolveSession(bearer(request));
      const users = await adminListUsers(me.id);
      return json({ users });
    }

    if (method === "GET" && a === "admin" && b === "messages") {
      const me = await resolveSession(bearer(request));
      const messages = await adminListRecentMessages(me.id);
      return json({ messages });
    }

    if (method === "GET" && a === "admin" && b === "flags") {
      const me = await resolveSession(bearer(request));
      const flags = await adminListFlags(me.id);
      return json({ flags });
    }

    if (method === "POST" && a === "admin" && b === "block") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ username?: string; reason?: string }>(request);
      const result = await adminBlockUser(me.id, body.username ?? "", body.reason ?? "");
      return json(result);
    }

    if (method === "POST" && a === "admin" && b === "unblock") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ username?: string }>(request);
      const result = await adminUnblockUser(me.id, body.username ?? "");
      return json(result);
    }

    if (method === "GET" && a === "users" && b === "search") {
      const me = await resolveSession(bearer(request));
      const q = new URL(request.url).searchParams.get("q") ?? "";
      const users = await searchProfiles(q, me.id);
      return json({ users });
    }

    if (method === "GET" && a === "chats" && !b) {
      const me = await resolveSession(bearer(request));
      const chats = await listChats(me.id);
      return json({ chats });
    }

    if (method === "GET" && a === "chats" && b && c === "messages") {
      const me = await resolveSession(bearer(request));
      const afterRaw = new URL(request.url).searchParams.get("after");
      const after = afterRaw ? Number(afterRaw) : undefined;
      const messages = await listMessages(me.id, b, Number.isFinite(after) ? after : undefined);
      return json({ messages });
    }

    if (method === "GET" && a === "stream") {
      const me = await resolveSession(bearer(request));
      const { subscribeLive } = await import("./message-live");
      const { getSql } = await import("@/lib/db");
      const sql = await getSql();
      const memberRows = await sql<{ chat_id: string }>`
        select chat_id from wipp_chat_members where profile_id = ${me.id}
      `;
      const memberChats = new Set(memberRows.map((r) => r.chat_id));
      const encoder = new TextEncoder();
      let unsub = () => {};
      const stream = new ReadableStream({
        start(controller) {
          unsub = subscribeLive((event) => {
            if (!memberChats.has(event.chatId)) return;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          });
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ kind: "ready" })}\n\n`));
        },
        cancel() {
          unsub();
        },
      });
      return withCors(
        new Response(stream, {
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
          },
        }),
      );
    }

    if (method === "POST" && a === "chats" && b && c === "messages" && !d) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ body?: string; clientId?: string; replyTo?: string; vault?: boolean }>(request);
      const message = await sendMessage(me.id, b, body.body ?? "", body.clientId, {
        replyTo: body.replyTo,
        vault: body.vault,
      });
      void import("./rewards").then(({ qualifyReferral }) => qualifyReferral(me.id));
      return json({ message }, 201);
    }

    if (method === "POST" && a === "chats" && b && c === "messages" && d && e) {
      const me = await resolveSession(bearer(request));
      const actions = await import("./message-actions");
      if (e === "edit") {
        const body = await readBody<{ body?: string }>(request);
        return json({ message: await actions.editMessage(me.id, b, d, body.body ?? "") });
      }
      if (e === "hide") return json(await actions.hideMessage(me.id, b, d));
      if (e === "tombstone") return json(await actions.tombstoneMessage(me.id, b, d));
      if (e === "reaction") {
        const body = await readBody<{ emoji?: string }>(request);
        return json({ message: await actions.setReaction(me.id, b, d, body.emoji ?? "") });
      }
      if (e === "pin") {
        const body = await readBody<{ pinned?: boolean }>(request);
        return json({ message: await actions.setPin(me.id, b, d, Boolean(body.pinned)) });
      }
    }

    if (method === "POST" && a === "me" && b === "delivery-key" && !c) {
      const me = await resolveSession(bearer(request));
      const { issueDeliveryKey } = await import("./message-actions");
      return json(await issueDeliveryKey(me.id));
    }

    // Called by the iPhone notification extension with the delivery key only (no session).
    if (method === "POST" && a === "receipts" && b === "delivered" && !c) {
      const body = await readBody<{ key?: string; chatId?: string; messageId?: string }>(request);
      const { deliveredByKey } = await import("./message-actions");
      return json(await deliveredByKey(String(body.key ?? ""), String(body.chatId ?? ""), String(body.messageId ?? "")));
    }

    if (method === "POST" && a === "chats" && b && c === "receipts") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ messageIds?: string[]; kind?: "delivered" | "read" }>(request);
      const { markReceipt } = await import("./message-actions");
      return json(await markReceipt(me.id, b, body.messageIds ?? [], body.kind === "read" ? "read" : "delivered"));
    }

    if (method === "POST" && a === "chats" && b && c === "prefs") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{
        pinned?: boolean;
        archived?: boolean;
        mute?: "off" | "1h" | "8h" | "1w" | "always";
        manuallyUnread?: boolean;
        genericNotify?: boolean;
      }>(request);
      const { setChatPrefs } = await import("./chat-prefs");
      return json(await setChatPrefs(me.id, b, body));
    }

    if (method === "POST" && a === "chats" && b && c === "focus") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ active?: boolean }>(request);
      const { setFocus } = await import("./message-actions");
      return json(await setFocus(me.id, b, Boolean(body.active)));
    }

    if (method === "POST" && a === "chats" && b && c === "typing") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ active?: boolean }>(request);
      const { setTyping } = await import("./message-actions");
      return json(await setTyping(me.id, b, body.active !== false));
    }

    if (method === "POST" && a === "chats" && !b) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ peerUsername?: string }>(request);
      const chat = await getOrCreateDm(me.id, body.peerUsername ?? "");
      return json({ chat }, 201);
    }

    if (method === "POST" && a === "link" && b === "create") {
      let origin =
        request.headers.get("origin") || new URL(request.url).origin;
      try {
        const body = await readBody<{ origin?: string }>(request);
        if (body.origin) origin = body.origin;
      } catch {
        /* empty body ok */
      }
      const link = await createLinkCode({
        userAgent: request.headers.get("user-agent") ?? undefined,
        origin,
      });
      return json(link, 201);
    }

    if (method === "GET" && a === "link" && b === "status") {
      const token = new URL(request.url).searchParams.get("token") ?? "";
      const status = await getLinkStatus(token);
      return json(status);
    }

    if (method === "POST" && a === "link" && b === "claim") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ code?: string }>(request);
      const result = await claimLinkCode(me.id, body.code ?? "");
      return json(result);
    }

    if (method === "GET" && a === "devices") {
      const me = await resolveSession(bearer(request));
      const devices = await listDevices(me.id);
      return json({ devices });
    }

    if (method === "GET" && a === "blocks" && !b) {
      const me = await resolveSession(bearer(request));
      return json(await listMyBlocks(me.id));
    }

    if (method === "DELETE" && a === "blocks" && b && !c) {
      const me = await resolveSession(bearer(request));
      return json(await unblockUser(me.id, { profileId: decodeURIComponent(b) }));
    }

    if (method === "POST" && a === "blocks" && !b) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ username?: string; profileId?: string }>(request);
      return json(await blockUser(me.id, body));
    }

    if (method === "POST" && a === "blocks" && b === "remove") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ username?: string; profileId?: string }>(request);
      return json(await unblockUser(me.id, body));
    }

    if (method === "POST" && a === "chats" && b && c === "disappear") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ ms?: number }>(request);
      return json(await setDisappear(me.id, b, Number(body.ms ?? 0)));
    }

    if (method === "POST" && a === "chats" && b && c === "attachments" && !d) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ chunkCount?: number; byteSize?: number; viewOnce?: boolean }>(request);
      const { createAttachment } = await import("./media-store");
      return json(
        await createAttachment(me.id, b, {
          chunkCount: Number(body.chunkCount ?? 0),
          byteSize: Number(body.byteSize ?? 0),
          viewOnce: Boolean(body.viewOnce),
        }),
        201,
      );
    }

    if (a === "attachments" && b && c === "chunks" && d) {
      const me = await resolveSession(bearer(request));
      const index = Number(d);
      const { putChunk, readChunk } = await import("./media-store");
      if (method === "PUT") {
        const body = await readBody<{ ciphertext?: string; sha256?: string }>(request);
        return json(await putChunk(me.id, b, index, body.ciphertext ?? "", body.sha256 ?? ""));
      }
      if (method === "GET") {
        return json(await readChunk(me.id, b, index));
      }
    }

    if (method === "POST" && a === "attachments" && b && c === "complete") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ messageId?: string }>(request);
      const { completeAttachment } = await import("./media-store");
      return json(await completeAttachment(me.id, b, body.messageId));
    }

    if (method === "POST" && a === "attachments" && b && c === "consume") {
      const me = await resolveSession(bearer(request));
      const { consumeAttachment } = await import("./media-store");
      return json(await consumeAttachment(me.id, b));
    }

    if (method === "GET" && a === "moderation" && b === "key") {
      await resolveSession(bearer(request));
      const { moderationPublicKey } = await import("./report-seal");
      const publicJwk = await moderationPublicKey();
      return json({ publicJwk });
    }

    if (method === "POST" && a === "reports") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ chatId?: string; messageId?: string; reason?: string; sealedPayload?: string }>(request);
      const { submitReport } = await import("./report-seal");
      return json(
        await submitReport(me.id, {
          chatId: body.chatId ?? "",
          messageId: body.messageId ?? "",
          reason: body.reason ?? "",
          sealedPayload: body.sealedPayload ?? "",
        }),
        201,
      );
    }

    if (method === "POST" && a === "admin" && b === "flags" && c && d === "open") {
      const me = await resolveSession(bearer(request));
      const { openSealedReport } = await import("./report-seal");
      return json(await openSealedReport(me.id, c));
    }

    if (method === "GET" && a === "connections" && b === "active" && !c) {
      const me = await resolveSession(bearer(request));
      const { listActiveConnections } = await import("./connection");
      return json({ connections: await listActiveConnections(me.id) });
    }

    if (a === "connections" && b === "with" && c) {
      // Connection with one person (by profile id): info, "Garder ce contact", answer to it.
      const me = await resolveSession(bearer(request));
      const conn = await import("./connection");
      if (method === "GET" && !d) return json({ connection: conn.connectionInfo(await conn.getConnection(me.id, c), me.id) });
      if (method === "POST" && d === "upgrade") return json(await conn.requestUpgrade(me.id, c));
      if (method === "POST" && d === "upgrade-respond") {
        const body = await readBody<{ accept?: boolean }>(request);
        return json(await conn.respondUpgrade(me.id, c, body.accept === true));
      }
    }

    if (method === "GET" && a === "connections" && b === "requests" && c === "sent" && !d) {
      const me = await resolveSession(bearer(request));
      const { listSentConnectionRequests } = await import("./social");
      return json({ requests: await listSentConnectionRequests(me.id) });
    }

    if (method === "GET" && a === "connections" && b === "requests" && !c) {
      const me = await resolveSession(bearer(request));
      return json({ requests: await listIncomingConnectionRequests(me.id) });
    }

    if (method === "POST" && a === "connections" && b === "requests" && !c) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ username?: string; via?: string }>(request);
      return json(await sendConnectionRequest(me.id, body.username ?? "", body.via ?? "request"));
    }

    if (method === "POST" && a === "connections" && b === "requests" && c && !d) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ action?: string; type?: string; minutes?: number }>(request);
      return json(await respondConnectionRequest(me.id, c, body.action ?? "", { type: body.type, minutes: body.minutes }));
    }

    if (method === "GET" && a === "business-cards" && b === "me") {
      const me = await resolveSession(bearer(request));
      return json(await getMyBusinessCard(me.id));
    }

    if (method === "PUT" && a === "business-cards" && b === "me") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{
        name?: string;
        category?: string;
        description?: string;
        country?: string;
        city?: string;
        address?: string | null;
        showAddress?: boolean;
        hours?: string | null;
        businessPhone?: string | null;
        website?: string | null;
        coverPath?: string | null;
        logoPath?: string | null;
        photoPaths?: string[];
        instagram?: string | null;
        tiktok?: string | null;
        facebook?: string | null;
        tags?: string[];
        weekHours?: unknown;
        services?: unknown;
      }>(request);
      return json(await saveMyBusinessCard(me.id, body));
    }

    if (method === "GET" && a === "business-cards" && b === "public" && !c) {
      return json(await listPublicBusinessCards(new URL(request.url).searchParams.get("q") ?? ""));
    }

    if (method === "GET" && a === "business-cards" && b === "owner" && c) {
      await resolveSession(bearer(request));
      return json({ card: await getBusinessCardByOwner(c) });
    }

    if (a === "business-cards" && b === "social" && c) {
      const { businessCardSocial, followBusinessCard } = await import("@/lib/messaging/social");
      if (method === "GET") {
        const token = bearer(request);
        const me = token ? await resolveSession(token).catch(() => null) : null;
        return json(await businessCardSocial(me?.id ?? null, c));
      }
      if (method === "POST") {
        const me = await resolveSession(bearer(request));
        const body = await readBody<{ on?: boolean }>(request);
        return json(await followBusinessCard(me.id, c, body.on !== false));
      }
    }

    if (method === "GET" && a === "business-cards" && b === "public" && c) {
      return json(await getPublicBusinessCard(c));
    }

    if (method === "POST" && a === "qr" && b === "temp" && !c) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ minutes?: number }>(request).catch(() => ({}) as { minutes?: number });
      return json(await issueTempQr(me.id, { type: "ephemeral", minutes: body.minutes }));
    }

    if (method === "POST" && a === "qr" && b === "temp" && c === "offer") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ token?: string; accept?: boolean }>(request);
      const { resolveTempQrOffer } = await import("./social");
      return json(await resolveTempQrOffer(me.id, body.token ?? "", body.accept === true));
    }

    if (method === "POST" && a === "qr" && b === "temp" && c === "redeem") {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ token?: string }>(request);
      return json(await redeemTempQr(me.id, body.token ?? ""));
    }

    if (method === "POST" && a === "chats" && b === "business" && !c) {
      const me = await resolveSession(bearer(request));
      const body = await readBody<{ publicId?: string }>(request);
      const publicId = (body.publicId ?? "").trim();
      if (!publicId) return json({ ok: false, error: "invalid", message: "Carte manquante." }, 400);
      return json(await openBusinessChat(me.id, publicId));
    }

    if (method === "GET" && a === "chats" && b === "business" && !c) {
      const me = await resolveSession(bearer(request));
      return json(await listBusinessChatContexts(me.id));
    }

    return json({ error: "not_found", message: "Route API inconnue." }, 404);
  } catch (err) {
    return errorResponse(err);
  }
}
