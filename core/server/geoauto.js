// 地区の表の自動更新（12-03）：ページが開かれたこと（/api/region・/api/sample）を合図に、7日たっていれば裏で geoupdate.mjs を起こす。
// 訪問者への答えは今の表ですぐ返す（待たせない）。常駐の見張りは作らない。結果は data/geoip/update.json、画面は開発利用状況の「地区の推定」
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { lookup } from "./geoip.js";

const DIR = process.env.GEO_DIR || "/data/geoip", REG = process.env.GEO_REGIONS || "/regions";
const STATE = path.join(DIR, "update.json"), VPN = path.join(DIR, "vpn_list.json");
const DAY = 86_400_000, STALE = 90 * 60_000; // 90分たっても終わらない印は、落ちたとみなす
export const CYCLE_DAYS = 7, WARN_DAYS = 14;

export function readState() { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return {}; } }
export function patchState(o, hist) {
  const s = { ...readState(), ...o };
  if (hist) s.history = [{ at: Date.now(), by: s.startedBy || "", ...hist }, ...(s.history || [])].slice(0, 60);
  fs.writeFileSync(STATE + ".tmp", JSON.stringify(s), { mode: 0o600 }); fs.renameSync(STATE + ".tmp", STATE);
  return s;
}
export const isRunning = (s = readState()) => !!s.running && Date.now() - Math.max(s.running, s.stepAt || 0) < STALE;

export function start(by, force) {
  if (isRunning()) return false;
  const n = Date.now();
  patchState({ running: n, stepAt: n, lastTry: n, startedBy: by, step: "始めています" });
  const c = spawn(process.execPath, ["--max-old-space-size=110", new URL("./geoupdate.mjs", import.meta.url).pathname, ...(force ? ["--force"] : [])], { stdio: ["ignore", "inherit", "inherit"] });
  c.on("error", (e) => patchState({ running: 0, step: "", lastResult: "起こせませんでした：" + e.message }, { result: "失敗（今の表のまま）", why: e.message }));
  c.on("exit", (code, sig) => { const s = readState(); if (s.running === n) patchState({ running: 0, step: "", lastResult: "失敗：途中で止まりました（" + (sig || code) + "）" }, { result: "失敗（今の表のまま）", why: "途中で止まった " + (sig || code) }); });
  return true;
}

let seen = 0;
export function onOpen(page) { // ページが開かれた合図。答えを返した後に呼ぶ
  const n = Date.now(); if (n - seen < 60_000) return; seen = n; // 確かめるのは1分に1回まで
  try {
    const s = readState();
    if (isRunning(s) || n - (s.lastOk || 0) < CYCLE_DAYS * DAY || n - (s.lastTry || 0) < 20 * 3_600_000) return; // 失敗しても翌日まで試さない
    start("ページが開かれた（" + (page || "開発") + "）");
  } catch (e) { console.error("geoauto:", e.message); }
}

// ---- 採点の材料 ----
let prefMap = null;
export function prefOfRegion(id) { // 地区ID → 都道府県
  if (!prefMap) { prefMap = new Map(); try { for (const l of fs.readFileSync(path.join(REG, "地区一覧.csv"), "utf8").replace(/^﻿/, "").split(/\r?\n/).slice(1)) { const c = l.split(","); if (c[1]) prefMap.set(c[1], c[0]); } } catch { /* なし */ } }
  return prefMap.get(id) || null;
}
export const prefOfIp = (t, ip) => prefOfRegion(lookup(t, ip));
export function readVpn() { try { return JSON.parse(fs.readFileSync(VPN, "utf8")).list || []; } catch { return []; } }
export function saveVpn(list) {
  const prefs = new Set(); prefOfRegion(""); for (const p of prefMap.values()) prefs.add(p);
  const ok = (Array.isArray(list) ? list : []).filter((x) => x && /^\d{1,3}(\.\d{1,3}){3}$/.test(x.ip) && prefs.has(x.pref)).slice(0, 1000).map((x) => ({ ip: x.ip, pref: x.pref, city: String(x.city || "").slice(0, 40), name: String(x.name || "").slice(0, 60) }));
  if (!ok.length) return 0;
  fs.writeFileSync(VPN, JSON.stringify({ at: Date.now(), list: ok }), { mode: 0o600 }); return ok.length;
}
const FALLBACK = () => prefOfRegion(process.env.DEFAULT_REGION || "13-2"); // 推定できないときに画面に出る県
export function judge(t, vpn, hosts, home) {
  let hit = 0, loc = 0, locHit = 0, unk = 0, hn = 0, hh = 0;
  for (const x of vpn) {
    const p = prefOfIp(t, x.ip); if (!p) unk++;
    if ((p || FALLBACK()) === x.pref) hit++; // 実際に画面に出る県で比べる
    if (x.pref !== "東京都") { loc++; if (p === x.pref) locHit++; }
    const h = hosts?.[x.ip]?.pref; if (h && p) { hn++; if (h === p) hh++; }
  }
  const cnt = new Map(); let known = 0;
  for (const a of t.v4) { const n = parseInt(a[1], 16) - parseInt(a[0], 16) + 1, p = prefOfRegion(t.ids[a[2]]) || "？"; cnt.set(p, (cnt.get(p) || 0) + n); known += n; }
  const top = [...cnt].sort((a, b) => b[1] - a[1]).map(([pref, n]) => ({ pref, share: n / known }));
  return { src: t.src, n: vpn.length, hit: vpn.length ? hit / vpn.length : 0, hitN: hit, local: loc, hitLocal: loc ? locHit / loc : 0, hitLocalN: locHit, vpnUnknown: unk, hostN: hn, hostHit: hh, home: home ? prefOfIp(t, home) : null, unknown: t.total4 ? t.unknown4 / t.total4 : null, top, rows: t.v4.length };
}

// ---- 開発利用状況の「地区の推定」に出す報告 ----
export function report(dataDir, table) {
  const s = readState(), vpn = readVpn(), rows = [];
  let files = []; try { files = fs.readdirSync(dataDir).filter((f) => /^sample-\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort().slice(-31); } catch { /* なし */ }
  for (const f of files) for (const l of fs.readFileSync(path.join(dataDir, f), "utf8").split("\n")) if (l) try { rows.push(JSON.parse(l)); } catch { /* 壊れた行 */ }
  const opened = new Map(); // IP の印 → 最後に開いた記録（r なし＝推定で開いたもの）
  for (const r of rows) if (!r.known) opened.set(r.who, r);
  const list = vpn.map((x) => {
    const id = table ? lookup(table, x.ip) : null, p = prefOfRegion(id), o = opened.get(crypto.createHash("sha256").update(x.ip).digest("hex").slice(0, 12));
    return { ...x, id, got: p, shown: p || FALLBACK(), ok: (p || FALLBACK()) === x.pref, host: s.hosts?.[x.ip]?.host || "", openedAt: o?.ts || null, openedRegion: o ? o.geo || "推定できず" : null, openedPref: o ? (o.geo ? prefOfRegion(o.geo) : FALLBACK()) : null };
  });
  const visitors = rows.filter((r) => r.by === "visitor"), by = (f) => { const m = new Map(); for (const r of visitors) { const k = f(r); m.set(k, (m.get(k) || 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]); };
  const sent = rows.filter((r) => r.known && r.k && r.by === "visitor" && "guess" in r); // 送ったURLで開いた人：指定の県と、IP から推定した県
  const { hosts, ...state } = s;
  return {
    state: { ...state, isRunning: isRunning(s) }, cycle: CYCLE_DAYS, warn: WARN_DAYS, now: Date.now(), tableSrc: table?.src || null, vpnAt: (() => { try { return JSON.parse(fs.readFileSync(VPN, "utf8")).at; } catch { return null; } })(), vpn: list, current: table ? judge(table, vpn, s.hosts, null) : null,
    opens: { days: files.length, total: visitors.length, withR: visitors.filter((r) => r.known).length, withK: visitors.filter((r) => r.k).length, guessed: visitors.filter((r) => !r.known && r.geo).length, none: visitors.filter((r) => !r.known && !r.geo).length, pages: by((r) => r.page || "開発・サンプルHP"), prefs: by((r) => (r.known ? "指定 " + (prefOfRegion(r.r) || r.r) : r.geo ? "推定 " + (prefOfRegion(r.geo) || r.geo) : "推定できず")).slice(0, 30) },
    sent: { n: sent.length, unknown: sent.filter((r) => !r.guess).length, ok: sent.filter((r) => r.guess && prefOfRegion(r.guess) === prefOfRegion(r.r)).length },
  };
}
