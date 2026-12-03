// 地区の表（IP → 地区ID）を作り直す一時的な処理（12-03）。geoauto.js が起こし、終われば消える。
// 取得 → 照合 → 仮の表 → 採点（今の表と比べる）→ 合格なら入れ替え → 記録。途中で止まっても今の表は変わらない。
// 材料：GeoLite2 City（MaxMind、https://www.maxmind.com）。出典の表示と、新しい版が出たら30日以内に古い版を捨てる決まりがある
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import readline from "node:readline";
import dns from "node:dns";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { hexOf, lookup } from "./geoip.js";
import { patchState, readState, judge, readVpn, prefOfRegion, prefOfIp } from "./geoauto.js";

const DIR = process.env.GEO_DIR || "/data/geoip", REG = process.env.GEO_REGIONS || "/regions";
const BASE = "https://github.com/sapics/ip-location-db/releases/download";
const OUT = path.join(DIR, "jp.json"), TMP = path.join(DIR, "jp.new.json"), PTS = path.join(DIR, "points.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (step) => { console.log("geoupdate:", step); patchState({ step, stepAt: Date.now() }); };

// ホスト名に県名が入っているか（データとは別の手がかり。例 …gifu.ocn.ne.jp）
const ROMA = { 北海道: "hokkaido", 青森県: "aomori", 岩手県: "iwate", 宮城県: "miyagi", 秋田県: "akita", 山形県: "yamagata", 福島県: "fukushima", 茨城県: "ibaraki", 栃木県: "tochigi", 群馬県: "gunma", 埼玉県: "saitama", 千葉県: "chiba", 東京都: "tokyo", 神奈川県: "kanagawa", 新潟県: "niigata", 富山県: "toyama", 石川県: "ishikawa", 福井県: "fukui", 山梨県: "yamanashi", 長野県: "nagano", 岐阜県: "gifu", 静岡県: "shizuoka", 愛知県: "aichi", 三重県: "mie", 滋賀県: "shiga", 京都府: "kyoto", 大阪府: "osaka", 兵庫県: "hyogo", 奈良県: "nara", 和歌山県: "wakayama", 鳥取県: "tottori", 島根県: "shimane", 岡山県: "okayama", 広島県: "hiroshima", 山口県: "yamaguchi", 徳島県: "tokushima", 香川県: "kagawa", 愛媛県: "ehime", 高知県: "kochi", 福岡県: "fukuoka", 佐賀県: "saga", 長崎県: "nagasaki", 熊本県: "kumamoto", 大分県: "oita", 宮崎県: "miyazaki", 鹿児島県: "kagoshima", 沖縄県: "okinawa" };
const PCODE = new Map(Object.values(ROMA).map((r, i) => [r, String(i + 1).padStart(2, "0")])); // 県名（ローマ字）→ 県番号（ROMA は県番号の順）
const prefCode = (n) => PCODE.get(n.normalize("NFD").replace(/[^A-Za-z]/g, "").toLowerCase().replace(/prefecture$/, "")) || "";

function parseCsv(line) { // 引用符つきの欄（市区町村名に , が入る）にも対応
  if (!line.includes('"')) return line.split(",");
  const o = []; let c = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { o.push(c); c = ""; } else c += ch;
  }
  o.push(c); return o;
}

async function download(v) {
  const name = `geolite2-city-ipv${v}.csv.gz`, file = path.join(DIR, name + ".part");
  const want = (await (await fetch(`${BASE}/checksum/${name}.sha256`, { signal: AbortSignal.timeout(30_000) })).text()).trim().split(/\s+/)[0];
  if (!/^[0-9a-f]{64}$/.test(want)) throw new Error("照合値を取れませんでした");
  return { name, file, want };
}
async function get(d) {
  const r = await fetch(`${BASE}/latest/${d.name}`, { signal: AbortSignal.timeout(300_000) });
  if (!r.ok) throw new Error(`取得できませんでした（${d.name} ${r.status}）`);
  const h = crypto.createHash("sha256"); let n = 0;
  await pipeline(Readable.fromWeb(r.body), new Transform({ transform(c, _, cb) { n += c.length; if (n > 200e6) return cb(new Error("大きすぎます")); h.update(c); cb(null, c); } }), fs.createWriteStream(d.file));
  if (h.digest("hex") !== d.want) throw new Error(`照合値が合いません（${d.name}）`);
}

function loadRev() {
  const rev = new Map(), first = new Map();
  for (const l of fs.readFileSync(path.join(REG, "逆引き.csv"), "utf8").replace(/^﻿/, "").split(/\r?\n/).slice(1)) {
    const c = l.split(","); if (c[0] && c[3]) rev.set(c[0].padStart(5, "0"), c[3]);
  }
  for (const [code, id] of [...rev].sort()) if (!first.has(code.slice(0, 2))) first.set(code.slice(0, 2), id);
  return (code) => { code = String(code).padStart(5, "0"); return rev.get(code) || rev.get(code.slice(0, 3) + "00") || first.get(code.slice(0, 2)); };
}

async function build(files) {
  const rows = { v4: [], v6: [] }; let total4 = 0, unknown4 = 0;
  for (const f of files) {
    const v = f.name.includes("ipv4") ? "v4" : "v6";
    for await (const line of readline.createInterface({ input: fs.createReadStream(f.file).pipe(zlib.createGunzip()), crlfDelay: Infinity })) {
      if (!line.includes(",JP,")) continue;
      const c = parseCsv(line); if (c[2] !== "JP") continue;
      const a = hexOf(c[0]), b = hexOf(c[1]); if (!a || !b) continue;
      const n = v === "v4" ? parseInt(b.h, 16) - parseInt(a.h, 16) + 1 : 0;
      total4 += n;
      if (!c[3]) { unknown4 += n; continue; } // 県が空＝不明（座標は東京の仮の点）なので入れない。呼ぶ側の初期値になる
      rows[v].push([a.h, b.h, c[7] + "," + c[8], prefCode(c[3])]);
    }
  }
  if (rows.v4.length < 10_000) throw new Error("日本の行が少なすぎます（" + rows.v4.length + "）");
  // 緯度経度 → 市区町村（国土地理院）。前に聞いた地点は使い回す
  let pts = {}; try { pts = JSON.parse(fs.readFileSync(PTS, "utf8")); } catch { /* 初回 */ }
  const all = new Set([...rows.v4, ...rows.v6].map((r) => r[2])), todo = [...all].filter((k) => pts[k] === undefined || pts[k] === null);
  const save = () => { fs.writeFileSync(PTS + ".tmp", JSON.stringify(pts)); fs.renameSync(PTS + ".tmp", PTS); };
  let failed = 0;
  for (let i = 0; i < todo.length; i++) {
    const [la, lo] = todo[i].split(",");
    try {
      const j = await (await fetch(`https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${la}&lon=${lo}`, { signal: AbortSignal.timeout(10_000) })).json();
      pts[todo[i]] = j.results?.muniCd || "";
    } catch { failed++; if (failed > 100 && failed > i / 2) throw new Error("国土地理院の住所変換につながりません"); }
    if (i % 100 === 0) { save(); say(`地点を市区町村に直しています（${i}／${todo.length}）`); }
    await sleep(400);
  }
  if (todo.length) save();
  const ok = Object.entries(pts).filter(([, v]) => v).map(([k, v]) => [...k.split(",").map(Number), v]);
  const near = (k, pc2) => { const [la, lo] = k.split(",").map(Number); let b = null, bd = 1e9; for (const p of ok) { if (pc2 && p[2].padStart(5, "0").slice(0, 2) !== pc2) continue; const d = (p[0] - la) ** 2 + (p[1] - lo) ** 2; if (d < bd) { bd = d; b = p[2]; } } return b; };
  const region = loadRev(), memo = new Map(), ids = [], idx = new Map();
  const conv = (list) => list.map(([a, b, k, pc2]) => {
    const mk = k + "|" + pc2;
    if (!memo.has(mk)) { // 海の上、または県境で別の県に落ちた地点は、元データの県の中で一番近い地点の市区町村にする
      let cd = pts[k]; if (!cd || (pc2 && cd.padStart(5, "0").slice(0, 2) !== pc2)) cd = near(k, pc2) || cd || near(k);
      memo.set(mk, region(cd) || null);
    }
    const id = memo.get(mk); if (!id) return null;
    if (!idx.has(id)) { idx.set(id, ids.length); ids.push(id); }
    return [a, b, idx.get(id)];
  }).filter(Boolean).sort((x, y) => (x[0] < y[0] ? -1 : 1));
  return { src: "GeoLite2 City (MaxMind, https://www.maxmind.com)", builtAt: new Date().toISOString(), total4, unknown4, newPoints: todo.length, ids, v4: conv(rows.v4), v6: conv(rows.v6) };
}

async function hostPrefs(list) {
  const out = {}, rs = new dns.promises.Resolver({ timeout: 2000, tries: 1 });
  for (let i = 0; i < list.length; i += 10) await Promise.all(list.slice(i, i + 10).map(async (x) => {
    try {
      const h = (await rs.reverse(x.ip))[0] || "";
      const hit = Object.entries(ROMA).filter(([, r]) => new RegExp("(^|[^a-z])" + r + "([^a-z]|$)", "i").test(h) || new RegExp("[0-9]" + r + "\\.", "i").test(h));
      out[x.ip] = { host: h, pref: hit.length === 1 ? hit[0][0] : null };
    } catch { out[x.ip] = { host: "", pref: null }; }
  }));
  return out;
}

async function main() {
  const st = readState(); let files = [];
  try {
    say("新しい版があるか確かめています");
    files = [await download(4), await download(6)];
    const sha = files.map((f) => f.want).join("-");
    if (st.sha === sha && fs.existsSync(OUT) && !process.argv.includes("--force")) {
      patchState({ lastOk: Date.now(), lastResult: "新しい版なし（今の表のまま）" }, { result: "新しい版なし" }); return;
    }
    say("データを取っています");
    for (const f of files) await get(f);
    say("仮の表を作っています");
    const fresh = await build(files);
    let old = null; try { old = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch { /* 初めて */ }
    say("採点しています");
    const vpn = readVpn(), hosts = await hostPrefs(vpn);
    let home = null; try { home = (await dns.promises.lookup(process.env.HOME_HOST || "taskboard.asuscomm.com", { family: 4 })).address; } catch { /* 引けない */ }
    const A = old && judge(old, vpn, hosts, home), B = judge(fresh, vpn, hosts, home), bad = [];
    if (B.home && B.home !== (process.env.HOME_PREF || "岐阜県")) bad.push("家の回線が" + B.home + "になった");
    if (A) {
      if (vpn.length && B.hit < A.hit - 0.03) bad.push(`VPN一覧との一致が下がった（${pc(A.hit)}→${pc(B.hit)}）`);
      if (vpn.length && B.hitLocal < A.hitLocal - 0.05) bad.push(`東京以外の一致が下がった（${pc(A.hitLocal)}→${pc(B.hitLocal)}）`);
      if (A.unknown != null && B.unknown > A.unknown + 0.1) bad.push(`県が不明の割合が増えた（${pc(A.unknown)}→${pc(B.unknown)}）`);
      if (B.top[0].share > A.top[0].share + 0.1) bad.push(`${B.top[0].pref}への偏りが増えた（${pc(A.top[0].share)}→${pc(B.top[0].share)}）`);
      if (old.v4.length && fresh.v4.length < old.v4.length * 0.3) bad.push("行が大きく減った");
    }
    const rep = { before: A, after: B, newPoints: fresh.newPoints };
    if (bad.length) { patchState({ lastResult: "不合格：" + bad.join("／"), report: rep }, { result: "不合格（今の表のまま）", why: bad.join("／"), rep: brief(B) }); return; }
    fs.writeFileSync(TMP, JSON.stringify(fresh)); JSON.parse(fs.readFileSync(TMP, "utf8"));
    fs.renameSync(TMP, OUT); // 一瞬で入れ替わる。api は次の推定のときに読み直す
    patchState({ sha, lastOk: Date.now(), swappedAt: Date.now(), lastResult: "合格・入れ替えた", report: rep, hosts }, { result: "合格・入れ替えた", rep: brief(B) });
  } catch (e) {
    patchState({ lastResult: "失敗：" + e.message }, { result: "失敗（今の表のまま）", why: e.message });
  } finally {
    for (const f of [...files.map((x) => x.file), TMP]) try { fs.unlinkSync(f); } catch { /* ない */ } // 元のデータは残さない（古い版を持たない）
    patchState({ running: 0, step: "", maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024) });
  }
}
const pc = (v) => (v * 100).toFixed(1) + "%";
const brief = (b) => ({ hit: b.hit, hitLocal: b.hitLocal, unknown: b.unknown, top: b.top[0] });
await main();
