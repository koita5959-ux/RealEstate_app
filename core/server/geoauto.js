// 地区の表の自動更新（12-03）：ページが開かれたこと（/api/region・/api/sample）を合図に、7日たっていれば裏で geoupdate.mjs を起こす。
// 訪問者への答えは今の表ですぐ返す（待たせない）。常駐の見張りは作らない。結果は data/geoip/update.json、画面は開発利用状況の「地区の推定」
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { lookup } from "./geoip.js";
import { prefOfRegion, prefMap } from "./geopref.js";
import { decideWith, prefOfHost } from "./geodecide.js";
export { prefOfRegion };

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
export function readBench() { try { return JSON.parse(fs.readFileSync(path.join(DIR, "bench.json"), "utf8")).list || []; } catch { return []; } } // ホスト名に県が書いてある回線（1段目の採点用）
export function readVpn() { try { return JSON.parse(fs.readFileSync(VPN, "utf8")).list || []; } catch { return []; } }
export function saveVpn(list) {
  const prefs = new Set(prefMap().values());
  const ok = (Array.isArray(list) ? list : []).filter((x) => x && /^\d{1,3}(\.\d{1,3}){3}$/.test(x.ip) && prefs.has(x.pref)).slice(0, 1000).map((x) => ({ ip: x.ip, pref: x.pref, city: String(x.city || "").slice(0, 40), name: String(x.name || "").slice(0, 60) }));
  if (!ok.length) return 0;
  fs.writeFileSync(VPN, JSON.stringify({ at: Date.now(), list: ok }), { mode: 0o600 }); return ok.length;
}
export function judge(T, vpn, hosts, home, bench) { // T = { g, d }
  const pref = (ip, host) => { const r = decideWith(T, ip) || decideWith(T, ip, host || ""); return { p: prefOfRegion(r.id), how: r.how }; };
  let hit = 0, loc = 0, locHit = 0, unk = 0; const how = {};
  for (const x of vpn) {
    const r = pref(x.ip, hosts?.[x.ip]?.host); how[r.how] = (how[r.how] || 0) + 1;
    if (!r.p) unk++; if (r.p === x.pref) hit++;
    if (x.pref !== "東京都") { loc++; if (r.p === x.pref) locHit++; }
  }
  const b = { n: 0, agree: 0, agreeOk: 0, ok: 0, none: 0 }; // 採点用の回線：ホスト名は使わずに（使うと答えそのものなので）表だけでどこまで当たるか
  for (const x of bench || []) { b.n++; const a = decideWith(T, x.ip), r = a || decideWith(T, x.ip, ""), p = prefOfRegion(r.id); if (a) { b.agree++; if (p === x.pref) b.agreeOk++; } if (!p) b.none++; else if (p === x.pref) b.ok++; }
  const cnt = new Map(); let known = 0;
  for (const a of T.g.v4) { const n = parseInt(a[1], 16) - parseInt(a[0], 16) + 1, p = prefOfRegion(T.g.ids[a[2]]) || "？"; cnt.set(p, (cnt.get(p) || 0) + n); known += n; }
  const top = [...cnt].sort((x, y) => y[1] - x[1]).map(([p, n]) => ({ pref: p, share: n / known }));
  return { src: T.g.src, n: vpn.length, hit: vpn.length ? hit / vpn.length : 0, hitN: hit, local: loc, hitLocal: loc ? locHit / loc : 0, hitLocalN: locHit, vpnUnknown: unk, how, bench: b, home: home ? pref(home).p : null, unknown: T.g.total4 ? T.g.unknown4 / T.g.total4 : null, top, rows: T.g.v4.length, rowsD: T.d ? T.d.v4.length : 0 };
}

// ---- 開発利用状況の「地区の推定」に出す報告 ----
export function report(dataDir, T) {
  const s = readState(), vpn = readVpn(), rows = [];
  let files = []; try { files = fs.readdirSync(dataDir).filter((f) => /^sample-\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort().slice(-31); } catch { /* なし */ }
  for (const f of files) for (const l of fs.readFileSync(path.join(dataDir, f), "utf8").split("\n")) if (l) try { rows.push(JSON.parse(l)); } catch { /* 壊れた行 */ }
  const opened = new Map(); // IP の印 → 最後に開いた記録（r なし＝推定で開いたもの）
  for (const r of rows) if (!r.known) opened.set(r.who, r);
  const list = vpn.map((x) => {
    const host = s.hosts?.[x.ip]?.host || "", r = T.g ? decideWith(T, x.ip) || decideWith(T, x.ip, host) : { id: null, how: "" }, p = prefOfRegion(r.id), o = opened.get(crypto.createHash("sha256").update(x.ip).digest("hex").slice(0, 12));
    return { ...x, id: r.id, how: r.how, shown: p || "地域（県を出さない）", ok: p === x.pref, none: !p, host, openedAt: o?.ts || null, openedPref: o ? (o.geo ? prefOfRegion(o.geo) : "地域") : null };
  });
  const hows = rows.filter((r) => r.by === "visitor" && r.how && !r.known), msv = rows.filter((r) => r.how && typeof r.ms === "number").map((r) => r.ms).sort((a, b) => a - b);
  const visitors = rows.filter((r) => r.by === "visitor"), by = (f) => { const m = new Map(); for (const r of visitors) { const k = f(r); m.set(k, (m.get(k) || 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]); };
  const sent = rows.filter((r) => r.known && r.k && r.by === "visitor" && "guess" in r); // 送ったURLで開いた人：指定の県と、IP から推定した県
  const { hosts, ...state } = s;
  return {
    state: { ...state, isRunning: isRunning(s) }, cycle: CYCLE_DAYS, warn: WARN_DAYS, now: Date.now(), tableSrc: T.g ? T.g.src + "／" + (T.d?.src || "2つ目の表なし") : null, vpnAt: (() => { try { return JSON.parse(fs.readFileSync(VPN, "utf8")).at; } catch { return null; } })(), vpn: list, current: T.g ? judge(T, vpn, s.hosts, null, readBench()) : null,
    stage: { n: hows.length, how: Object.entries(hows.reduce((m, r) => ((m[r.how] = (m[r.how] || 0) + 1), m), {})), msN: msv.length, ms50: msv[Math.floor(msv.length * 0.5)] ?? null, ms90: msv[Math.floor(msv.length * 0.9)] ?? null, msMax: msv.at(-1) ?? null },
    opens: { days: files.length, total: visitors.length, withR: visitors.filter((r) => r.known).length, withK: visitors.filter((r) => r.k).length, guessed: visitors.filter((r) => !r.known && r.geo).length, none: visitors.filter((r) => !r.known && !r.geo).length, pages: by((r) => r.page || "開発・サンプルHP"), prefs: by((r) => (r.known ? "指定 " + (prefOfRegion(r.r) || r.r) : r.geo ? "推定 " + (prefOfRegion(r.geo) || r.geo) : "推定できず")).slice(0, 30) },
    sent: { n: sent.length, unknown: sent.filter((r) => !r.guess).length, ok: sent.filter((r) => r.guess && prefOfRegion(r.guess) === prefOfRegion(r.r)).length },
  };
}
