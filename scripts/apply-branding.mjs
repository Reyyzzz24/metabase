#!/usr/bin/env node
// Applies brand/branding.yaml to the source tree. Idempotent — re-running with
// updated YAML values corrects previously-applied values via the manifest.
//
// No js-yaml dependency: this repo doesn't have it installed, and adding one
// would touch the lockfile for a single flat config file. The parser below
// only supports the subset of YAML that brand/branding.yaml actually uses
// (2-space nested maps, quoted/bare scalars, booleans, empty maps `{}`).

import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CONFIG_PATH = join(ROOT, "brand/branding.yaml");
const MANIFEST_PATH = join(ROOT, "brand/.branding-manifest.json");
const BACKUP_DIR = join(ROOT, "brand/.backups");

function parseScalar(raw) {
  let v = raw.trim();
  if (v === "") {
    return "";
  }
  if (v === "{}") {
    return {};
  }
  if (v === "true") {
    return true;
  }
  if (v === "false") {
    return false;
  }
  if (v.startsWith('"')) {
    const closeIdx = v.indexOf('"', 1);
    if (closeIdx !== -1) {
      return v.slice(1, closeIdx);
    }
    return v.slice(1);
  }
  const commentIdx = v.search(/\s+#/);
  if (commentIdx !== -1) {
    v = v.slice(0, commentIdx).trim();
  }
  if (v === "true") {
    return true;
  }
  if (v === "false") {
    return false;
  }
  return v;
}

function parseYaml(text) {
  const lines = text
    .split("\n")
    .filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
  const root = {};
  const stack = [{ indent: -1, obj: root }];
  for (const line of lines) {
    const indent = line.match(/^ */)[0].length;
    const content = line.trim();
    const colonIdx = content.indexOf(":");
    if (colonIdx === -1) {
      continue;
    }
    const key = content.slice(0, colonIdx).trim();
    const rawValue = content.slice(colonIdx + 1);

    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].obj;

    const valuePart = rawValue.replace(/\s+#.*$/, "").trim();
    if (valuePart === "") {
      parent[key] = {};
      stack.push({ indent, obj: parent[key] });
    } else {
      parent[key] = parseScalar(rawValue);
    }
  }
  return root;
}

function loadConfig() {
  const text = readFileSync(CONFIG_PATH, "utf8");
  const cfg = parseYaml(text);
  const productName = cfg.brand?.product_name;
  const brandColor = cfg.colors?.brand;
  const logoPath = cfg.assets?.logo;
  if (!productName || !brandColor || !logoPath) {
    throw new Error(
      "brand/branding.yaml is missing a required field: brand.product_name, colors.brand, or assets.logo",
    );
  }
  return cfg;
}

function loadManifest() {
  if (existsSync(MANIFEST_PATH)) {
    return JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  }
  return { last_applied: {}, changed_files: [], needs_manual_review: [] };
}

function backupOnce(relPath) {
  const backupPath = join(BACKUP_DIR, relPath);
  if (!existsSync(backupPath)) {
    mkdirSync(dirname(backupPath), { recursive: true });
    copyFileSync(join(ROOT, relPath), backupPath);
  }
}

function readFile(relPath) {
  return readFileSync(join(ROOT, relPath), "utf8");
}

function copyBinaryFile(srcRelPath, destRelPath, changedFiles) {
  backupOnce(destRelPath);
  copyFileSync(join(ROOT, srcRelPath), join(ROOT, destRelPath));
  if (!changedFiles.includes(destRelPath)) {
    changedFiles.push(destRelPath);
  }
}

function writeFile(relPath, content, changedFiles) {
  backupOnce(relPath);
  writeFileSync(join(ROOT, relPath), content, "utf8");
  if (!changedFiles.includes(relPath)) {
    changedFiles.push(relPath);
  }
}

function applyLogo(cfg, manifest, changedFiles) {
  const relPath = "frontend/src/metabase/common/components/LogoIcon/LogoIcon.tsx";
  const svgSource = readFile(cfg.assets.logo).trim();
  const svgMatch = svgSource.match(/<svg[^>]*viewBox="([^"]+)"[^>]*>([\s\S]*)<\/svg>/);
  if (!svgMatch) {
    manifest.needs_manual_review.push({
      file: relPath,
      reason: "assets.logo is not a recognizable <svg>...</svg> document; swap it by hand.",
    });
    return;
  }
  const [, viewBox, inner] = svgMatch;

  let src = readFile(relPath);
  const startMarker = "{/* EPRISI-BRANDING:LOGO:START (generated dari brand/branding.yaml — jangan edit manual) */}";
  const endMarker = "{/* EPRISI-BRANDING:LOGO:END */}";

  const generatedBlock = `viewBox="${viewBox}"
      width={width}
      height={height}
      fill={fill}
      data-testid="main-logo"
    >
      ${startMarker}
      ${inner.trim()}
      ${endMarker}`;

  const sentinelBlockRe = new RegExp(
    `${escapeRegExp(startMarker)}[\\s\\S]*?${escapeRegExp(endMarker)}`,
  );
  if (sentinelBlockRe.test(src)) {
    src = src.replace(sentinelBlockRe, `${startMarker}\n      ${inner.trim()}\n      ${endMarker}`);
  } else {
    const openTagMatch = src.match(/<svg\b[\s\S]*?>/);
    const closeTagIdx = src.indexOf("</svg>");
    if (!openTagMatch || closeTagIdx === -1) {
      manifest.needs_manual_review.push({
        file: relPath,
        reason: "Could not locate <svg>...</svg> block in DefaultLogoIcon to swap automatically.",
      });
      return;
    }
    const before = src.slice(0, src.indexOf(openTagMatch[0]));
    const after = src.slice(closeTagIdx + "</svg>".length);
    src = `${before}<svg\n      className={cx(\n        "Icon",\n        { [CS.textMetabaseBrand]: !dark },\n        { [CS.textWhite]: dark },\n      )}\n      ${generatedBlock}\n    </svg>${after}`;
  }

  writeFile(relPath, src, changedFiles);

  manifest.needs_manual_review.push({
    file: relPath,
    reason:
      `The logo glyph is a ~${Math.round(svgSource.length / 1024)}KB base64-encoded raster embedded inline in the component source (assets.logo is a PNG wrapped in <svg><image>, not a vector). This works but bloats the diff and the JS bundle; consider extracting it to a static asset file with a normal import (e.g. an .svg/.png under assets) instead of inlining, if bundle size matters.`,
  });
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceHexInFile(relPath, fromHex, toHex, changedFiles) {
  if (!toHex || fromHex.toLowerCase() === toHex.toLowerCase()) {
    return 0;
  }
  const src = readFile(relPath);
  const re = new RegExp(escapeRegExp(fromHex), "gi");
  const matches = src.match(re);
  if (!matches) {
    return 0;
  }
  writeFile(relPath, src.replace(re, toHex), changedFiles);
  return matches.length;
}

function applyColors(cfg, manifest, changedFiles) {
  const METABASE_BRAND = "#509EE3";
  const brandColorFiles = [
    "frontend/src/metabase/ui/colors/constants/accent-colors.ts",
    "src/metabase/appearance/settings.clj",
  ];

  const previousBrand = manifest.last_applied.brand_color;
  let replacedCount = 0;
  for (const relPath of brandColorFiles) {
    replacedCount += replaceHexInFile(relPath, METABASE_BRAND, cfg.colors.brand, changedFiles);
    if (previousBrand && previousBrand !== cfg.colors.brand) {
      replacedCount += replaceHexInFile(relPath, previousBrand, cfg.colors.brand, changedFiles);
    }
  }

  if (cfg.colors.brand_dark) {
    manifest.needs_manual_review.push({
      file: "brand/branding.yaml",
      reason:
        "colors.brand_dark was set, but #12436E (the Metabase secondary brand hex) does not appear anywhere in this fork — nothing to replace. Review manually if a secondary brand color is needed.",
    });
  }

  for (const [fromHex, toHex] of Object.entries(cfg.colors.extra_map ?? {})) {
    for (const relPath of brandColorFiles) {
      replaceHexInFile(relPath, fromHex, toHex, changedFiles);
    }
  }

  manifest.needs_manual_review.push({
    file: "src/metabase/xrays/automagic_dashboards/populate.clj, src/metabase/slackbot/config.clj, src/metabase/notification/payload/impl/system_event.clj, src/metabase/channel/email/new_user_invite.hbs",
    reason:
      `These also contain literal ${METABASE_BRAND} but are secondary usages (x-ray charts, Slack bot config, notification color, email template), not the canonical brand color definition. Left untouched — review and update by hand if desired.`,
  });

  return replacedCount;
}

const FAVICON_TARGETS = [
  "resources/frontend_client/favicon.ico",
  "resources/frontend_client/app/assets/img/favicon.ico",
];

function applyFavicon(cfg, manifest, changedFiles) {
  const faviconSrc = cfg.assets?.favicon_ico;
  if (!faviconSrc) {
    manifest.needs_manual_review.push({
      file: FAVICON_TARGETS.join(", "),
      reason:
        "assets.favicon_ico is empty, so favicon generation was skipped. Generate one (e.g. `magick <png> -define icon:auto-resize=16,32,48 brand/favicon.ico`), set assets.favicon_ico, and re-run.",
    });
    return;
  }
  if (!existsSync(join(ROOT, faviconSrc))) {
    manifest.needs_manual_review.push({
      file: faviconSrc,
      reason: "assets.favicon_ico points to a file that doesn't exist. Skipped.",
    });
    return;
  }
  for (const target of FAVICON_TARGETS) {
    copyBinaryFile(faviconSrc, target, changedFiles);
  }
}

function applyClojureSettingDefault(relPath, settingName, productName, changedFiles) {
  const src = readFile(relPath);
  const startRe = new RegExp(`\\(defsetting ${escapeRegExp(settingName)}\\b`);
  const startMatch = src.match(startRe);
  if (!startMatch) {
    return false;
  }
  const blockStart = startMatch.index;
  const nextDefsettingIdx = src.indexOf("(defsetting ", blockStart + startMatch[0].length);
  const blockEnd = nextDefsettingIdx === -1 ? src.length : nextDefsettingIdx;
  const block = src.slice(blockStart, blockEnd);

  const defaultRe = /:default\s+"[^"]*"/;
  if (!defaultRe.test(block)) {
    return false;
  }
  const updatedBlock = block.replace(defaultRe, `:default    "${productName}"`);
  const updated = src.slice(0, blockStart) + updatedBlock + src.slice(blockEnd);
  writeFile(relPath, updated, changedFiles);
  return true;
}

function applyAppName(cfg, manifest, changedFiles) {
  const relPath = "src/metabase/appearance/settings.clj";
  const productName = cfg.brand.product_name;
  const okAppName = applyClojureSettingDefault(relPath, "application-name", productName, changedFiles);
  const okSiteName = applyClojureSettingDefault(relPath, "site-name", productName, changedFiles);
  if (!okAppName || !okSiteName) {
    manifest.needs_manual_review.push({
      file: relPath,
      reason: "Could not locate application-name and/or site-name defsetting defaults to update automatically.",
    });
  }
}

function applyStrings(cfg, manifest, changedFiles) {
  if (!cfg.strings?.replace_user_facing) {
    return;
  }
  // Deliberately conservative allowlist: only literal, unambiguous UI copy.
  // Everything else (import paths, "metabase-*", MB_* env vars, driver names,
  // i18n keys, docs/telemetry URLs, file names, LICENSE*) is left untouched.
  manifest.needs_manual_review.push({
    file: "(repo-wide)",
    reason:
      'strings.replace_user_facing is true, but no additional literal "Metabase" UI-copy strings outside of application-name/site-name were found in an allowlisted, unambiguous location during exploration. Re-run a targeted grep for literal "Metabase" copy (excluding imports, metabase-*, MB_*, driver names, i18n keys, docs/telemetry URLs) if further strings need replacing.',
  });
}

const EMBEDDING_FOOTER_PATH =
  "frontend/src/metabase/embedding/components/EmbeddingFooter/EmbeddingFooter.tsx";
const HIDE_POWERED_BY_START = "{/* EPRISI-BRANDING:HIDE-POWERED-BY:START */}";
const HIDE_POWERED_BY_END = "{/* EPRISI-BRANDING:HIDE-POWERED-BY:END */}";
const ORIGINAL_BADGE_LINE = "{hasEmbedBranding && <LogoBadge dark={!!isDarkMode} />}";

function applyHidePoweredBy(cfg, manifest, changedFiles) {
  const relPath = EMBEDDING_FOOTER_PATH;
  const src = readFile(relPath);
  const wantHidden = Boolean(cfg.whitelabel?.hide_powered_by_metabase);
  const sentinelRe = new RegExp(
    `${escapeRegExp(HIDE_POWERED_BY_START)}[\\s\\S]*?${escapeRegExp(HIDE_POWERED_BY_END)}`,
  );
  const alreadyHidden = sentinelRe.test(src);

  if (wantHidden) {
    if (alreadyHidden) {
      return; // idempotent — sentinel block already in place, nothing to do
    }
    if (!src.includes(ORIGINAL_BADGE_LINE)) {
      manifest.needs_manual_review.push({
        file: relPath,
        reason:
          "whitelabel.hide_powered_by_metabase is true, but the expected `{hasEmbedBranding && <LogoBadge .../>}` line was not found (component may have changed shape). Hide the LogoBadge render by hand.",
      });
      return;
    }
    // Opsi A: comment out the <LogoBadge> render. `hasEmbedBranding` is kept
    // referenced (evaluated against `null`) so it stays a used variable —
    // avoids an unused-prop lint warning without touching the premium
    // `hide-embed-branding?` setting/gate this prop is derived from.
    const replacement = `${HIDE_POWERED_BY_START}\n      {hasEmbedBranding && null}\n      ${HIDE_POWERED_BY_END}`;
    let updated = src.replace(ORIGINAL_BADGE_LINE, replacement);
    // The LogoBadge import and isDarkMode destructure become unused once the
    // render is gone; eslint's no-unused-vars is `error` here (argsIgnorePattern
    // "^_.+$"), so drop the import and underscore-prefix isDarkMode to stay clean.
    updated = updated.replace(
      'import { LogoBadge } from "metabase/embedding/components/LogoBadge";\n',
      "",
    );
    updated = updated.replace(/(\n\s*)isDarkMode,(\n)/, "$1isDarkMode: _isDarkMode,$2");
    writeFile(relPath, updated, changedFiles);
    manifest.needs_manual_review.push({
      file: relPath,
      reason:
        'hide_powered_by_metabase applied via Opsi A (commented-out <LogoBadge> render inside EmbeddingFooter — the single component used by both the public/embed footer and the SDK iframe footer). Reversible: set whitelabel.hide_powered_by_metabase: false and re-run to restore.',
    });
  } else if (alreadyHidden) {
    // Reversal: restore from the one-time backup taken before the sentinel was inserted.
    const backupPath = join(BACKUP_DIR, relPath);
    if (existsSync(backupPath)) {
      copyFileSync(backupPath, join(ROOT, relPath));
      if (!changedFiles.includes(relPath)) {
        changedFiles.push(relPath);
      }
    } else {
      writeFile(relPath, src.replace(sentinelRe, ORIGINAL_BADGE_LINE), changedFiles);
    }
  }
}

function main() {
  const cfg = loadConfig();
  const manifest = loadManifest();
  manifest.needs_manual_review = [];
  const changedFiles = [];

  applyLogo(cfg, manifest, changedFiles);
  const colorReplacements = applyColors(cfg, manifest, changedFiles);
  applyAppName(cfg, manifest, changedFiles);
  applyStrings(cfg, manifest, changedFiles);
  applyFavicon(cfg, manifest, changedFiles);
  applyHidePoweredBy(cfg, manifest, changedFiles);

  manifest.last_applied = {
    product_name: cfg.brand.product_name,
    brand_color: cfg.colors.brand,
    brand_dark: cfg.colors.brand_dark || null,
    preserve_colors: cfg.assets.preserve_colors,
    hide_powered_by_metabase: Boolean(cfg.whitelabel?.hide_powered_by_metabase),
    applied_at: new Date().toISOString(),
  };
  manifest.changed_files = Array.from(new Set([...(manifest.changed_files ?? []), ...changedFiles]));
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  console.log("Eprisi branding applied.");
  console.log(`  product_name: ${cfg.brand.product_name}`);
  console.log(`  brand color:  ${cfg.colors.brand} (${colorReplacements} literal hex replacements)`);
  console.log(`  files touched this run: ${changedFiles.length ? changedFiles.join(", ") : "(none)"}`);
  console.log(`  needs manual review: ${manifest.needs_manual_review.length}`);
  for (const item of manifest.needs_manual_review) {
    console.log(`    - ${item.file}: ${item.reason}`);
  }
}

main();
