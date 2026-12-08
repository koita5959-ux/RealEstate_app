// IP → 地区の判定（12-06 に決め方を改めた。ユーザーと合意）。
// 材料は2種類：
//   IP判定（3種）＝GeoLite2（週1回の表）・IPinfo・IP2Location（開いた時にそのIPを照会）。それぞれ「都道府県＋市区町村」を100地区に当てはめる
//   IP以外の判定 ＝ホスト名（プロバイダーが付けた名前に県名があれば、その県。県までが基本）
// 決め方（上で決まれば終わり）：
//   1. ホスト名で県が分かれば、その県。地区は IP判定のうちその県を答えたものの多数（同数なら GeoLite2→IP2Location→IPinfo の順）、なければ県庁所在地の地区
//   2. IP判定3種で、同じ地区が2票以上ならその地区
//   3. 同じ県が2票以上ならその県（地区は1と同じ選び方）
//   4. 決められないときは東京中部（13-2）
// 全部を同時に出し、LIMIT_MS で打ち切る（間に合わない答えは使わない）。DB-IP の表は採点用（decideWith）にだけ残す。
// 下の decideWith は、週1回の表の良し悪しを測る採点（geoauto.js）用。訪問者の判定には使わない。
import dns from "node:dns";
import net from "node:net";
import { lookup, tables } from "./geoip.js";
import { prefOfRegion, firstRegionOfPref } from "./geopref.js";
import fs from "node:fs";
import path from "node:path";

export const PREFS = "北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県 東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県 滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 鳥取県 島根県 岡山県 広島県 山口県 徳島県 香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県".split(" ");
export const ROMA = "hokkaido aomori iwate miyagi akita yamagata fukushima ibaraki tochigi gunma saitama chiba tokyo kanagawa niigata toyama ishikawa fukui yamanashi nagano gifu shizuoka aichi mie shiga kyoto osaka hyogo nara wakayama tottori shimane okayama hiroshima yamaguchi tokushima kagawa ehime kochi fukuoka saga nagasaki kumamoto oita miyazaki kagoshima okinawa".split(" ");
// プロバイダーごとの県の略号（北海道から県番号の順。/ は同じ県の別の書き方、- は見つかっていない）
const table = (s) => { const m = new Map(); s.split(" ").forEach((c, i) => c.split("/").forEach((x) => x !== "-" && m.set(x, PREFS[i]))); return m; };
const OCN = table(ROMA.join(" "));
const INFOWEB = table("hkid aomr iwte mygi akta ymgt fksm ibrk tcgi gnma sitm chba tkyo kngw nigt tyma iskw fkui ymns ngno gifu szok aich miex shga kyto oska hygo nara wkym ttri smne okym hrsm ymgc tksm kagw ehme koch fkok saga ngsk kmmt ooit myzk kgsm oknw");
const MESH = table("hkd aom iwa myg aki ygt fks iba tcg gnm stm chb tky kng nig tym isk fki ymn ngn gif szo aic mie sig kyt osk hyg nra wky ttr smn oky hrs ygc tks kgw ehm koc fko sag ngs kmm oit myz kgs okn");
const SONET = table("hkid/hkdm aomr iwat miyg akit ymgt - ibrk/ibra tcga/tocg gnma/gunm sitm/stmb chib/chbd toky/tkyc/tkye kngw/knge nigt - iskw - ymns ngno gifu/gifg szok/szoh aici/aicf - siga/sigj kyot/kytj osak/oski hyog/hygk nara/narj wkym totr simn okym/okyn hrsm/hrsn ymgc - kagw ehim koci fkok/fkol - - kmmt oita myzk kgsm -");
const RULES = [
  [/\.([a-z]+)\.ocn\.ne\.jp$/, (x) => OCN.get(x)],
  [/\.a0(\d\d)\.ap\.plala\.or\.jp$/, (x) => PREFS[+x - 1]],
  [/^nt([a-z]{4})\d.*\.infoweb\.ne\.jp$/, (x) => INFOWEB.get(x)],
  [/\.([a-z]{3})\.mesh\.ad\.jp$/, (x) => MESH.get(x)],
  [/\.([a-z]{4})[a-z]*\d*\.ap\.(?:so-net\.ne|nuro)\.jp$/, (x) => SONET.get(x)],
];
export function prefOfHost(h) {
  h = String(h || "").toLowerCase();
  for (const [re, f] of RULES) { const m = re.exec(h); if (m) return f(m[1]) || null; }
  return null;
}

const HOST_MS = 600, cache = new Map(); // ip → { host, at }（1時間）。同じ人の2回目は待たせない
const rs = new dns.promises.Resolver({ timeout: HOST_MS, tries: 1 });
export async function hostOf(ip) {
  const c = cache.get(ip); if (c && Date.now() - c.at < 3_600_000) return c.host;
  const p = rs.reverse(ip).then((a) => a[0] || "", (e) => (e.code === "ENOTFOUND" || e.code === "ENODATA" ? "" : null))
    .then((host) => { if (host !== null) { if (cache.size > 2000) cache.clear(); cache.set(ip, { host, at: Date.now() }); } return host; });
  return Promise.race([p, new Promise((ok) => setTimeout(() => ok(null), HOST_MS))]); // 間に合わなければ null（あとで届いた分は次の回に使う）
}

// 表2つと、分かっていればホスト名から決める。host：undefined＝まだ引いていない
export function decideWith(T, ip, host) {
  const g = lookup(T.g, ip), d = lookup(T.d, ip), gp = prefOfRegion(g), dp = prefOfRegion(d);
  if (gp && gp === dp && gp !== "東京都") return { id: g, how: "2つの表が一致" };
  if (host === undefined) return null; // 1段目で決まらない
  const hp = prefOfHost(host);
  if (hp) return { id: gp === hp ? g : dp === hp ? d : firstRegionOfPref(hp), how: "ホスト名" };
  if (gp && gp === dp) return { id: g, how: "2つの表が一致" };
  if (gp) return { id: g, how: "GeoLite2のみ" };
  if (dp && dp !== "東京都") return { id: d, how: "DB-IPのみ" };
  return { id: null, how: "決まらず" };
}
export const FALLBACK = "13-2"; // 決められないとき（東京中部。12-06 ユーザー）
const LIMIT_MS = 800; // 判定全体の締め切り（見る人から見て1秒以内に収めるため）
const ORDER = ["GeoLite2", "IP2Location", "IPinfo"]; // 同数のときの順（12-06 の実測で当たりの多かった順）
const strip = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s*(prefecture|-ken|-fu|-to)$/, "").replace(/[^a-z]/g, "");
export const prefOfRoma = (x) => { const i = ROMA.indexOf(strip(x)); return i < 0 ? null : PREFS[i]; };

// 緯度経度 → 市区町村 → 地区。週1回の表を作るときに国土地理院で引いた地点（data/geoip/points.json）の、同じ県の中で一番近いもの
const GEO_DIR = process.env.GEO_DIR || "/data/geoip", REG_DIR = process.env.GEO_REGIONS || "/regions";
let PTS = { m: 0, list: [] }, REV = null;
function points() {
  try {
    const f = path.join(GEO_DIR, "points.json"), m = fs.statSync(f).mtimeMs;
    if (m !== PTS.m) PTS = { m, list: Object.entries(JSON.parse(fs.readFileSync(f, "utf8"))).filter(([, v]) => v).map(([k, v]) => { const [la, lo] = k.split(",").map(Number); return [la, lo, String(v).padStart(5, "0")]; }) };
  } catch { /* なし */ }
  return PTS.list;
}
function regionOfCode(code) {
  if (!REV) { REV = new Map(); try { for (const l of fs.readFileSync(path.join(REG_DIR, "逆引き.csv"), "utf8").replace(/^﻿/, "").split(/\r?\n/).slice(1)) { const c = l.split(","); if (c[0] && c[3]) REV.set(c[0].padStart(5, "0"), c[3]); } } catch { /* なし */ } }
  return REV.get(code) || REV.get(code.slice(0, 3) + "00") || null;
}
const PREF_CODE = (p) => String(PREFS.indexOf(p) + 1).padStart(2, "0");
export function regionOfPoint(pref, la, lo) { // 県と緯度経度 → 地区。県の中に35km以内の地点がなければ null（県と市の組がおかしい答え＝県だけの票）
  if (!pref || !Number.isFinite(la) || !Number.isFinite(lo)) return null;
  const pc = PREF_CODE(pref); let best = null, bd = 1e9;
  for (const p of points()) { if (p[2].slice(0, 2) !== pc) continue; const d = (p[0] - la) ** 2 + ((p[1] - lo) * Math.cos(la * Math.PI / 180)) ** 2; if (d < bd) { bd = d; best = p[2]; } }
  return best && bd <= 0.32 ** 2 ? regionOfCode(best) : null;
}

// 外の照会（鍵があれば使う：secrets の ipinfo_token・ip2location_key。なければ鍵なしの窓口）。同じIPの答えは24時間覚える
const readKey = (n) => { try { return fs.readFileSync("/run/secrets/" + n, "utf8").trim(); } catch { return ""; } };
const ASK = {
  IPinfo: async (ip) => {
    const t = readKey("ipinfo_token"), j = await (await fetch(`https://ipinfo.io/${ip}/json` + (t ? `?token=${encodeURIComponent(t)}` : ""), { signal: AbortSignal.timeout(LIMIT_MS) })).json();
    const who = { org: String(j.org || ""), cc: String(j.country || "") }; // IPの持ち主（AS番号＋組織名）と国：開いた通知の判定に使う（12-08）
    if (j.country !== "JP") return { pref: null, ...who };
    const [la, lo] = String(j.loc || "").split(",").map(Number), pref = prefOfRoma(j.region);
    return { pref, id: regionOfPoint(pref, la, lo), ...who };
  },
  IP2Location: async (ip) => {
    const k = readKey("ip2location_key"), j = await (await fetch(`https://api.ip2location.io/?ip=${ip}` + (k ? `&key=${encodeURIComponent(k)}` : ""), { signal: AbortSignal.timeout(LIMIT_MS) })).json();
    const who = { org: j.asn ? `AS${j.asn} ${j.as || ""}`.trim() : "", cc: String(j.country_code || "") };
    if (j.country_code !== "JP") return { pref: null, ...who };
    const pref = prefOfRoma(j.region_name);
    return { pref, id: regionOfPoint(pref, Number(j.latitude), Number(j.longitude)), ...who };
  },
};
const askCache = new Map(); // "名前|ip" → { at, v }
async function ask(name, ip) {
  const key = name + "|" + ip, c = askCache.get(key);
  if (c && Date.now() - c.at < 86_400_000) return c.v;
  const v = await ASK[name](ip); // 失敗（時間切れ・回数の上限・つながらない）は覚えない
  if (askCache.size > 5000) askCache.clear();
  askCache.set(key, { at: Date.now(), v });
  return v;
}
const within = (p) => Promise.race([Promise.resolve(p).catch(() => undefined), new Promise((ok) => setTimeout(() => ok(undefined), LIMIT_MS))]);

// 票から決める（votes＝[{ s: 名前, pref, id }]、hp＝ホスト名の県）
export function decideVotes(votes, hp) {
  const pickIn = (pref) => { // その県を答えた票の中で一番多い地区（同数は ORDER の順）
    const m = new Map();
    for (const v of votes) if (v.pref === pref && v.id && prefOfRegion(v.id) === pref) m.set(v.id, [...(m.get(v.id) || []), ORDER.indexOf(v.s)]);
    return [...m].sort((a, b) => b[1].length - a[1].length || Math.min(...a[1]) - Math.min(...b[1]))[0]?.[0] || null;
  };
  const tokyo = (r) => (prefOfRegion(r.id) === "東京都" ? { ...r, how: r.how + "（東京の票）" } : r);
  if (hp) { const id = pickIn(hp); return id ? { id, how: "ホスト名の県＋IPの地区" } : { id: firstRegionOfPref(hp), how: "ホスト名の県（県庁所在地）" }; }
  const ids = new Map(), prefs = new Map();
  for (const v of votes) { if (v.id) ids.set(v.id, (ids.get(v.id) || 0) + 1); if (v.pref) prefs.set(v.pref, (prefs.get(v.pref) || 0) + 1); }
  const topId = [...ids].sort((a, b) => b[1] - a[1])[0];
  if (topId && topId[1] >= 2) return tokyo({ id: topId[0], how: `地区で${topId[1]}票` });
  const topP = [...prefs].sort((a, b) => b[1] - a[1])[0];
  if (topP && topP[1] >= 2) return tokyo({ id: pickIn(topP[0]) || firstRegionOfPref(topP[0]), how: `県で${topP[1]}票` });
  return { id: FALLBACK, how: "決まらず→東京中部" };
}

export async function decide(ip) {
  const t0 = performance.now(), T = tables();
  let r = { id: FALLBACK, how: "決まらず→東京中部" }, votes = [], org = "", cc = "";
  if (net.isIP(String(ip || ""))) {
    const i = String(ip).replace(/^::ffff:(?=\d+\.)/, ""), g = lookup(T.g, i);
    const [host, a2, a3] = await Promise.all([within(hostOf(i)), within(ask("IP2Location", i)), within(ask("IPinfo", i))]);
    votes = [{ s: "GeoLite2", pref: prefOfRegion(g), id: g }, { s: "IP2Location", ...(a2 || {}), late: !a2 }, { s: "IPinfo", ...(a3 || {}), late: !a3 }];
    r = decideVotes(votes.filter((v) => v.pref), prefOfHost(host || ""));
    votes.push({ s: "ホスト名", pref: prefOfHost(host || "") });
    org = a3?.org || a2?.org || ""; cc = a3?.cc || a2?.cc || ""; // IPinfo を先に（組織名が詳しい）
  }
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  const detail = votes.map((v) => `${v.s}:${v.late ? "時間切れ" : v.id || v.pref || "なし"}`).join(" ");
  return { ...r, ms, votes: detail, org, cc };
}
