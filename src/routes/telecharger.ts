import { createFileRoute } from "@tanstack/react-router";

/**
 * https://wippapp.com/telecharger — the one link to put in an ad, a bio or a QR code.
 * iPhone / iPad → App Store, Android → Google Play, anything else (computer) → a small page with both.
 * Decided on the server from the User-Agent, so the visitor lands in the store without seeing a page.
 */
const APP_STORE = "https://apps.apple.com/app/wipp-messenger/id6815072465";
const PLAY_STORE = "https://play.google.com/store/apps/details?id=com.wipp.app";

function redirect(to: string) {
  return new Response(null, { status: 302, headers: { Location: to, "Cache-Control": "no-store", Vary: "User-Agent" } });
}

const PAGE = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Télécharger WIPP</title>
<meta name="description" content="Télécharge WIPP Messenger sur iPhone et Android.">
<style>
  body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;box-sizing:border-box;background:#020a22;color:#f7f9fc;font-family:system-ui,-apple-system,sans-serif;text-align:center}
  img{width:180px;height:auto}
  h1{margin:8px 0 0;font-size:28px}
  p{margin:0;color:#8b93a7;max-width:340px;line-height:1.5}
  .row{display:flex;flex-wrap:wrap;gap:12px;justify-content:center;margin-top:12px}
  a{display:inline-block;min-width:200px;padding:14px 22px;border-radius:14px;font-weight:700;text-decoration:none;background:#ffd84d;color:#0b1220}
  a.alt{background:transparent;color:#ffd84d;border:1px solid #ffd84d}
</style>
</head>
<body>
<img src="/wipp-logo.png" alt="WIPP" onerror="this.remove()">
<h1>Télécharger WIPP</h1>
<p>Messages, appels et directs, sans donner ton numéro. Ouvre cette page sur ton téléphone, ou choisis ton magasin.</p>
<div class="row">
  <a href="${APP_STORE}">App Store (iPhone)</a>
  <a class="alt" href="${PLAY_STORE}">Google Play (Android)</a>
</div>
</body>
</html>`;

export const Route = createFileRoute("/telecharger")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const ua = request.headers.get("user-agent") ?? "";
        if (/iPhone|iPad|iPod/i.test(ua)) return redirect(APP_STORE);
        if (/Android/i.test(ua)) {
          // Campaign tags (utm_…) of the ad are handed to Google Play as the install referrer.
          const query = new URL(request.url).search.replace(/^\?/, "");
          return redirect(query ? `${PLAY_STORE}&referrer=${encodeURIComponent(query)}` : PLAY_STORE);
        }
        return new Response(PAGE, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Vary: "User-Agent" } });
      },
    },
  },
});
