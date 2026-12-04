# Note pour Mac — « Code expiré » à l'inscription (3 décembre)

Code commun : **à compiler aussi pour l'iPhone**. Android : `versionCode` 16 (la 15 est déjà sur la Play Console).

## Le problème signalé

Des utilisateurs (dont un au Canada) reçoivent le code par texto, le tapent, et WIPP répond « Code expiré ».

## Ce que montrent les journaux

- **Twilio Verify** (console, 30 derniers jours) : le numéro canadien a reçu 5 codes le 3 décembre entre 16 h 04 et 16 h 57, **tous « Approved » du premier coup** (1/1). Même schéma pour un numéro espagnol le 23 novembre. Le code tapé était donc bon.
- **Serveur** : `verifyOtp` renvoie « Code expiré. Demande un nouveau code. » quand Twilio répond 404, c'est-à-dire quand il n'a plus de code en attente. Twilio n'accepte un code qu'une seule fois.
- **Vercel** (forfait gratuit, environ 1 h de journaux) : les essais de cet utilisateur étaient déjà effacés. Test de la propriétaire à 21 h 28, sur un Samsung : `otp/send` 200 → `otp/verify` 200 → `auth/profile` 404 (pas de compte) → `auth/username` → `auth/profile` 200. Inscription correcte.

## Cause : un code déjà accepté était revérifié

Après l'acceptation, tout ce qui ramenait la personne à « Continuer » renvoyait le même code à Twilio, qui répondait « expiré » :

1. **« Se connecter » avec un numéro sans compte** (le plus probable ici). `signinOtp` → `noAccount`. On affichait un petit texte rouge et un lien « Créer un compte » faciles à manquer. Un nouvel appui sur « Continuer » renvoyait le code → « Code expiré ». La personne redemandait un code, et ainsi de suite.
2. **WIPP redémarré avant la fin du profil.** `verifiedSignup` et le store ne survivent pas au redémarrage. `restorePendingCode` rouvrait l'écran du code avec un code déjà consommé. Le profil, lui, affichait « Code SMS expiré. Recommence la vérification. »
3. **Double appui rapide sur « Continuer »** (`busy` n'était pas encore affiché).

## Correction

`src/lib/auth-flow.ts`
- `alreadyVerified(phone)` : si Firebase est déjà connecté avec ce numéro, `verifyPhoneCode` réussit sans redemander à Twilio.
- `approved` : le jeton renvoyé par le serveur après l'acceptation est gardé 50 min. Si la connexion Firebase échoue, « Continuer » réessaie avec ce jeton au lieu de revérifier le code.
- `getVerifiedSignup()` : si la valeur en mémoire est perdue, la connexion Firebase avec ce numéro sert de preuve. Le serveur vérifie de toute façon le jeton Firebase.
- `restorePendingCode()` renvoie maintenant `{ screen: "code" | "profile", phone, country }`. Si le code a déjà été accepté (moins de 24 h), c'est l'écran du profil qui s'ouvre, pas celui du code.
- `continueAsSignup(phone)` : passe en inscription après un « Se connecter » sans compte.
- `startPhoneCode(phone, mode, channel?, country?)` : retient le pays pour le restaurer.

`src/screens/auth.tsx`
- Écran du code, « Se connecter » sans compte : on ouvre directement « profile-reference » avec l'alerte « Bienvenue sur WIPP — Ce numéro n'a pas encore de compte. Crée ton profil pour commencer. »
- `validate()` est protégé par une ref (`validating`) contre le double appui.
- Les écrans numéro et connexion passent `country.id` à `startPhoneCode`.

`src/screens/AppShell.tsx`
- Au redémarrage, on remet `pendingSignup` (téléphone, pays, mode) puis on ouvre `profile-reference` ou `sms-reference` selon `restorePendingCode`.

Traductions : 3 textes ajoutés (`scripts/i18n-fr-list.json` 2351-2353, `scripts/i18n-en/2351.txt`, `src/generated/tr-en.ts`).

⚠️ Sous Windows, `node scripts/i18n-apply-en.mjs` ajoute un `\r` à toutes les traductions (fichiers `.txt` en CRLF), donc je ne l'ai pas utilisé : les 3 lignes ont été ajoutées à la main dans `tr-en.ts`. Sur Mac, le script doit redonner le même résultat. Ce serait bien de le rendre insensible aux CRLF (`split(/\r?\n/)`).

## À tester sur iPhone

1. « J'ai déjà un compte » avec un numéro neuf : après le code, l'alerte s'affiche et l'écran du profil s'ouvre directement.
2. Inscription : code accepté, puis fermer WIPP depuis le sélecteur d'apps et le rouvrir. L'écran du profil doit s'ouvrir, sans redemander de code, et l'inscription doit aboutir.
3. Double appui rapide sur « Continuer » : pas de « Code expiré ».

Suggestion côté serveur (pas fait) : un message plus clair pour le 404 Twilio, par exemple « Ce code n'est plus valide (déjà utilisé, trop d'essais ou plus de 10 minutes). Demande un nouveau code. »

## Autre correction : build Android cassé par `f7dd16c` (WebP)

Le build Android échouait sur `mergeReleaseResources` avec « Duplicate resources » (960 erreurs). La régénération de `src/generated/raster.ts` faite dans `f7dd16c` avait ajouté des alias `.png` qui pointent vers la version `.webp`, alors qu'un `.jpg` du même nom existe et qu'il est déjà dans la liste. Exemples : `"avatars/adama.png": require(".../avatars/adama.webp")` à côté de `adama.jpg`, ou `media/apt`, `onboarding/01-tap`, `brand/wipp-boot`. Sur Android, `adama.jpg` et `adama.webp` deviennent la même ressource `assets_wipp_avatars_adama`, ce qui fait échouer le build. C'est le même problème que `d05412e` du 5 octobre, sur 42 images.

Corrigé : ces 42 alias pointent maintenant vers le `.jpg` déjà utilisé (même image, aucun changement visible). **Si tu régénères `raster.ts`, garde une seule image par nom**, comme le fait `gen-assets.mjs` depuis `d05412e`.
