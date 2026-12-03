// 地区ID ⇔ 都道府県（core/regions の一覧から）
import fs from "node:fs";
import path from "node:path";
const REG = process.env.GEO_REGIONS || "/regions";
let M = null;
export function prefMap() {
  if (!M) { M = new Map(); try { for (const l of fs.readFileSync(path.join(REG, "地区一覧.csv"), "utf8").replace(/^﻿/, "").split(/\r?\n/).slice(1)) { const c = l.split(","); if (c[1]) M.set(c[1], c[0]); } } catch { /* なし */ } }
  return M;
}
export const prefOfRegion = (id) => prefMap().get(id) || null;
let F = null;
export function firstRegionOfPref(pref) { // 県庁所在地のある地区（団体コードがいちばん若い市区町村の地区）
  if (!F) {
    F = new Map(); const best = new Map();
    try { for (const l of fs.readFileSync(path.join(REG, "逆引き.csv"), "utf8").replace(/^﻿/, "").split(/\r?\n/).slice(1)) { const c = l.split(","); if (c[0] && c[3] && (!best.has(c[1]) || c[0].padStart(5, "0") < best.get(c[1]))) { best.set(c[1], c[0].padStart(5, "0")); F.set(c[1], c[3]); } } } catch { /* なし */ }
  }
  return F.get(pref) || null;
}
