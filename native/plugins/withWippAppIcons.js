const fs = require("fs");
const path = require("path");
const { withDangerousMod, withXcodeProject, withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

/**
 * Event app icons (Noël, Saint-Valentin, …) shipped inside the build so that the admin panel can switch
 * the home-screen icon without a new store release. Sources: assets/icones-evenements/{iphone,android}.
 *
 *  - iPhone: one « WippIcon_<key> » app icon set per image in Images.xcassets, and the build setting that
 *    makes Xcode ship every icon set (it then writes CFBundleAlternateIcons itself).
 *  - Android: one « .WippIcon_<key> » activity-alias per image (disabled), plus « .WippIcon_default »
 *    (enabled) which carries the launcher entry instead of MainActivity — an activity cannot be hidden
 *    from the launcher without disabling it, an alias can.
 *
 * The switch itself is done by the WippTouchNative module (setAppIcon), driven by src/lib/app-icon.ts.
 */
const SRC = path.join(__dirname, "..", "assets", "icones-evenements");
const PREFIX = "WippIcon_";

function keys() {
  return fs
    .readdirSync(path.join(SRC, "iphone"))
    .filter((f) => f.endsWith(".png"))
    .map((f) => f.replace(/\.png$/, ""))
    .sort();
}

function installIosIcons(xcassets) {
  for (const k of keys()) {
    const dir = path.join(xcassets, `${PREFIX}${k}.appiconset`);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(SRC, "iphone", `${k}.png`), path.join(dir, "icon-1024.png"));
    fs.writeFileSync(
      path.join(dir, "Contents.json"),
      JSON.stringify(
        { images: [{ filename: "icon-1024.png", idiom: "universal", platform: "ios", size: "1024x1024" }], info: { version: 1, author: "wipp" } },
        null,
        2,
      ) + "\n",
    );
  }
}

function installAndroidRes(res) {
  const big = path.join(res, "mipmap-xxxhdpi");
  const adaptive = path.join(res, "mipmap-anydpi-v26");
  fs.mkdirSync(big, { recursive: true });
  fs.mkdirSync(adaptive, { recursive: true });
  for (const k of keys()) {
    fs.copyFileSync(path.join(SRC, "android", `${k}.png`), path.join(big, `ic_ev_${k}.png`));
    fs.copyFileSync(path.join(SRC, "android", `${k}_foreground.png`), path.join(big, `ic_ev_${k}_foreground.png`));
    fs.writeFileSync(
      path.join(adaptive, `ic_ev_${k}.xml`),
      `<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@color/iconBackground"/>\n    <foreground android:drawable="@mipmap/ic_ev_${k}_foreground"/>\n</adaptive-icon>\n`,
    );
  }
}

const LAUNCHER = "android.intent.category.LAUNCHER";
const launcherFilter = () => ({
  action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
  category: [{ $: { "android:name": LAUNCHER } }],
});

function alias(name, icon, enabled) {
  return {
    $: {
      "android:name": `.${PREFIX}${name}`,
      "android:targetActivity": ".MainActivity",
      "android:enabled": enabled ? "true" : "false",
      "android:exported": "true",
      "android:icon": icon,
      "android:roundIcon": icon === "@mipmap/ic_launcher" ? "@mipmap/ic_launcher_round" : icon,
      "android:label": "@string/app_name",
    },
    "intent-filter": [launcherFilter()],
  };
}

function withWippAppIcons(config) {
  config = withDangerousMod(config, [
    "ios",
    (cfg) => {
      installIosIcons(path.join(cfg.modRequest.platformProjectRoot, cfg.modRequest.projectName, "Images.xcassets"));
      return cfg;
    },
  ]);
  config = withXcodeProject(config, (cfg) => {
    const configs = cfg.modResults.pbxXCBuildConfigurationSection();
    for (const c of Object.values(configs)) {
      if (c && c.buildSettings && c.buildSettings.ASSETCATALOG_COMPILER_APPICON_NAME === "AppIcon") {
        c.buildSettings.ASSETCATALOG_COMPILER_INCLUDE_ALL_APPICON_ASSETS = "YES";
      }
    }
    return cfg;
  });
  config = withDangerousMod(config, [
    "android",
    (cfg) => {
      installAndroidRes(path.join(cfg.modRequest.platformProjectRoot, "app", "src", "main", "res"));
      return cfg;
    },
  ]);
  return withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    const main = (app.activity ?? []).find((a) => a.$?.["android:name"] === ".MainActivity");
    if (main) {
      // The launcher entry moves to the « default » alias; every other intent filter stays on the activity.
      main["intent-filter"] = (main["intent-filter"] ?? []).filter(
        (f) => !(f.category ?? []).some((c) => c.$?.["android:name"] === LAUNCHER),
      );
    }
    const mine = (a) => String(a.$?.["android:name"] ?? "").startsWith(`.${PREFIX}`);
    app["activity-alias"] = [
      ...(app["activity-alias"] ?? []).filter((a) => !mine(a)),
      alias("default", "@mipmap/ic_launcher", true),
      ...keys().map((k) => alias(k, `@mipmap/ic_ev_${k}`, false)),
    ];
    return cfg;
  });
}

module.exports = withWippAppIcons;
module.exports.installIosIcons = installIosIcons;
module.exports.installAndroidRes = installAndroidRes;
module.exports.keys = keys;
