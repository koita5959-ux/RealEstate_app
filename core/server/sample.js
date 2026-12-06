// サンプルHP（RealEstate_Site）を ?r=地区ID で地区名を差し込んで返す。開いた記録は sample-日付.jsonl へ（r・k だけ）。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const SITE = "/site/index.html";
const SITE_KANTEI = "/site-kantei/index.html"; // 鑑定士版のサンプルHP「AIボット鑑定」（11-24）
const PR_KANTEI = "/site-kantei/pr/index.html"; // 鑑定士版の広告ページ
const PR = "/site/pr/index.html"; // 広告ページ（不動産向けチャットボットのセールス概要）
const CONF = "/site/site.json";   // 開発元の表記など（一か所で直す）
const REGIONS = "/regions/地区一覧.csv";
let regions = null;

function loadRegions() {
  if (regions) return regions;
  regions = new Map();
  try {
    const lines = fs.readFileSync(REGIONS, "utf8").replace(/^﻿/, "").split(/\r?\n/).slice(1);
    for (const l of lines) { const c = l.split(","); if (c[1] && c[3]) regions.set(c[1], c[3]); } // 地区ID → 代表の市
  } catch (e) { console.error("regions load failed:", e.message); }
  return regions;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]));

function conf() { try { return JSON.parse(fs.readFileSync(CONF, "utf8")); } catch { return {}; } }

// メールアドレスを文字でなく SVG の画像にする（ページの文字として拾われないように）。押すと href へ
function mailImg(mail, href, color = "#ffffff", weight = 700) {
  const fs_ = 16, w = Math.ceil(mail.length * fs_ * 0.6);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${fs_ + 6}" viewBox="0 0 ${w} ${fs_ + 6}"><text x="0" y="${(fs_ + 6) / 2}" dominant-baseline="central" font-family="Noto Sans JP,Hiragino Sans,Yu Gothic,Meiryo,sans-serif" font-size="${fs_}" font-weight="${weight}" fill="${color}" textLength="${w}" lengthAdjust="spacingAndGlyphs">${esc(mail)}</text></svg>`;
  return `<a class="mail-img" href="${esc(href)}" title="お問い合わせへ"><img alt="お問い合わせ用メールアドレス" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"></a>`;
}

// page：空＝サンプルHP、"pr"＝広告ページ、"kantei"＝鑑定士版のサンプルHP、"kantei-pr"＝その広告ページ。どちらも ?r= と送り先の印 k・by を引き継いで行き来する（k・by は呼ぶ側で文字を絞ってある）
export function renderSample(r, page, k, by) {
  const c = conf(), dev = esc(c.developer || "開発元（準備中）");
  const info = [c.tel && esc("Tel." + c.tel), c.address && esc(c.address), c.mail && `<span class="mail-line">Mail: ${mailImg(c.mail, "#contact", page === "kantei" ? "#d9e4dd" : "#dce7ec", 400)}</span>`].filter(Boolean).join("　"); // 発行元の連絡先（サンプルHPのフッター。色はフッターの文字と同じ）
  const qs = [["r", loadRegions().has(r) && r], ["k", k], ["by", by]].filter(([, v]) => v).map(([n, v]) => n + "=" + encodeURIComponent(v)).join("&");
  const rq = qs && "?" + qs; // HTML に入れるときに esc（mailImg は中で esc する）
  if (page === "pr" || page === "kantei-pr") {
    const top = "../" + rq;
    const infoPr = [c.tel && esc("Tel." + c.tel), c.address && esc(c.address), c.mail && `<span class="mail-line">Mail: ${mailImg(c.mail, top + "#contact")}</span>`].filter(Boolean).join("<br>"); // 1行ずつ（横にあふれないように） // 広告ページのメールは画像にして「問い合わせる」と同じ行き先へ（12-02）
    return fs.readFileSync(page === "pr" ? PR : PR_KANTEI, "utf8").replaceAll("{{DEVELOPER}}", dev).replaceAll("{{DEVELOPER_INFO}}", infoPr).replaceAll("{{SAMPLE_URL}}", esc(top + "#bot")).replaceAll("{{CONTACT_URL}}", esc(top + "#contact"));
  }
  let html = fs.readFileSync(page === "kantei" ? SITE_KANTEI : SITE, "utf8").replaceAll("{{DEVELOPER}}", dev).replaceAll("{{DEVELOPER_INFO}}", info).replaceAll("{{PR_URL}}", esc("pr/" + rq));
  const name = loadRegions().get(r);
  if (name) return html.replaceAll("{{REGION}}", esc(name));
  // 地区の指定がない・一覧にないとき（監修書 2-1）
  html = html.replace(/<span class="region" data-region-line>[^<]*<\/span>/, "");
  html = html.replace(/<td>\{\{REGION\}\}内（サンプルのため架空）<\/td>/, "<td>（サンプルのため架空）</td>");
  return html.replaceAll("{{REGION}}", "地域");
}

export function logSample(dataDir, req, r, k, by, known, page, geo, guess, gd) {
  const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "");
  const who = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 12);
  const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const row = { ts: new Date().toISOString(), who, by: by || "visitor", r: r || null, known, k: k || null, ...(page ? { page } : {}), ...(geo ? { geo } : {}), ...(guess !== undefined ? { guess } : {}), ...(gd ? { how: gd.how, ms: gd.ms, votes: gd.votes } : {}) }; // votes＝各判定の答え（見直し用。12-06） // how・ms＝どの段で決まったか・かかった時間。 // guess＝?r= があるときの IP からの推定（採点用。画面には使わない）。 // geo＝?r= がなく IP から決めた地区
  try { fs.appendFileSync(path.join(dataDir, `sample-${day}.jsonl`), JSON.stringify(row) + "\n", { mode: 0o600 }); }
  catch (e) { console.error("sample log failed:", e.message); }
}

export const regionKnown = (r) => loadRegions().has(r);
export const regionName = (r) => loadRegions().get(r) || null;
