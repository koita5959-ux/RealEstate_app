// IP アドレス → 地区ID（サンプルHP・広告ページで ?r= がないとき、見た人の地域で開く。12-02）
// 表は data/geoip/jp.json（作り直しは geoauto.js・geoupdate.mjs。材料は GeoLite2、12-03 に DB-IP から替えた）。外へは何も問い合わせない。
// 当たるのはおおむね都道府県まで。表がない・日本の外・引けないときは null（呼ぶ側の初期値にする）
import fs from "node:fs";
import net from "node:net";

const FILE = (process.env.GEO_DIR || "/data/geoip") + "/jp.json";
const DB = (process.env.GEO_DIR || "/data/geoip") + "/db.json"; // 2つ目の表（DB-IP、確かめ役）
const L = new Map();
function load(f) {
  const c = L.get(f) || { t: null, m: 0 };
  try { const m = fs.statSync(f).mtimeMs; if (!c.t || m !== c.m) { c.t = JSON.parse(fs.readFileSync(f, "utf8")); c.m = m; } } // 作り直したら読み直す
  catch { c.t = null; }
  L.set(f, c); return c.t;
}
export const table = () => load(FILE);
export const tables = () => ({ g: load(FILE), d: load(DB) });

export function hexOf(ip) {
  ip = String(ip || "").trim().replace(/^::ffff:(?=\d+\.)/, "");
  if (net.isIPv4(ip)) return { v: "v4", h: ip.split(".").map(n => (+n).toString(16).padStart(2, "0")).join("") };
  if (net.isIPv6(ip)) {
    const [a, b = ""] = ip.split("::"), pa = a ? a.split(":") : [], pb = b ? b.split(":") : [];
    const all = ip.includes("::") ? [...pa, ...Array(8 - pa.length - pb.length).fill("0"), ...pb] : pa;
    return { v: "v6", h: all.map(x => x.padStart(4, "0")).join("").toLowerCase() };
  }
  return null;
}

export function lookup(t, ip) {
  const k = hexOf(ip);
  if (!t || !k) return null;
  const a = t[k.v]; let lo = 0, hi = a.length - 1, hit = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m][0] <= k.h) { hit = m; lo = m + 1; } else hi = m - 1; } // 始まりが k 以下の最後の範囲
  return hit >= 0 && k.h <= a[hit][1] ? t.ids[a[hit][2]] : null;
}

// 家の中（このサーバーと同じ回線）から見た人は、ルーターで折り返すので家の中の IP しか見えない。
// そのときは家の外向きの IP（taskboard.asuscomm.com の IP）で推定する（12-02）。10分使い回す
import dns from "node:dns";
const HOME_HOST = process.env.HOME_HOST || "taskboard.asuscomm.com";
let home = { ip: null, at: 0 };
const isPrivate = (ip) => /^(::ffff:)?(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|^(::1|f[cd][0-9a-f]{2}:)/i.test(String(ip || ""));
export async function clientIp(ip) { // 判定に使う IP
  if (!isPrivate(ip)) return ip;
  if (!home.ip || Date.now() - home.at > 600_000) {
    try { home = { ip: (await dns.promises.lookup(HOME_HOST, { family: 4 })).address, at: Date.now() }; } catch { /* 引けなければ推定なし */ }
  }
  return home.ip;
}
