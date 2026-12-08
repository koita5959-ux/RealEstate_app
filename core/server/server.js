// RealEstate_app の小さな API サーバー。
// 役割: 利用者画面からの相談を Claude に渡し、返事と「1往復ごとの記録」を残す。
// 守り: 停止スイッチ / 1日の費用上限 / 利用回数の制限 / 入力の長さ制限 / キーはファイルから読む。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { adminHandler, publicStats, summarize, masterNames, masterChecked } from "./admin.js";
import { landSetup } from "./land.js";
import { aroundSetup } from "./around.js";
import { read as readSite, readMore, menu as readMenu } from "./shop/read.js";
import { understand, understandMore, filled } from "./shop/understand.js";
import { listings, areasText } from "./shop/listings.js";
import { detectTriggers } from "./trigger.js";
import { altlandSetup, altlandText } from "./altland.js"; // 代替え地の「例えば」（試験用） // きっかけの察知（試験用・リリースでは外す）

const env = process.env;
const PORT = Number(env.PORT || 3000);
const MODEL = env.MODEL || "claude-opus-5-5";
const MAX_TOKENS = Number(env.MAX_TOKENS || 2000); // Opus 5.5 は考える処理を止められず、その分もここに入る。600では考えるだけで使い切り、返事が空になったことがある（2026-11-07）
const EFFORT = env.EFFORT || "low"; // 雑談は浅くてよい。深くすると費用と時間が増える
const DAILY_USD_CAP = Number(env.DAILY_USD_CAP || 2); // 1日の推定費用の上限（超えたら止まる）。初期値。開発利用状況の「設定」で変えると data/limits.json が優先
const RATE_PER_MIN = Number(env.RATE_PER_MIN || 12); // 同じ人の1分あたりの上限
const MAX_INFLIGHT = Number(env.MAX_INFLIGHT || 4); // 同時に処理する数。初期値。data/limits.json が優先
const QUEUE_WAIT_MS = Number(env.QUEUE_WAIT_MS || 25_000); // 混んでいるとき、空くまで待つ長さ（画面は60秒で諦めるので、その内側）
const QUEUE_MAX = 50; // 待てる人数。これを超えたら「混み合っています」
const KEY_FILE = env.KEY_FILE || "/run/secrets/anthropic_api_key";
const DATA_DIR = env.DATA_DIR || "/data";
const ADMIN_PASSWORD_FILE = env.ADMIN_PASSWORD_FILE || "/run/secrets/admin_password";
const LAND_KEY_FILE = env.LAND_KEY_FILE || "/run/secrets/reinfolib_api_key"; // 不動産情報ライブラリ。なければ見本の値
const MAP_KEY_FILE = env.MAP_KEY_FILE || "/run/secrets/google_maps_embed_key"; // Google の Maps Embed API（ストリートビュー）。画面に渡す種類のキーで、使えるサイトを Google 側で限定してある
// AIへの指示は版ごと（dev・sales・clients/店）に持つ。compose が各版の prompts/ を /prompts/<版>/ に渡す。
// どの版かは画面の場所（Referer の /RealEstate_app/<版>/…）で決める。直したら再起動なしで次の往復から効く（更新日時で読み直す）。
const CORS_ORIGINS = (env.CORS_ORIGINS || "https://media-house.jp,https://www.media-house.jp").split(",").map((s) => s.trim()).filter(Boolean);
const PROMPTS_DIR = env.PROMPTS_DIR || "/prompts";
const promptCache = new Map();
function verOf(req) {
  const hv = String(req.headers["x-re-ver"] || ""); if (/^(pr-fudosan|pr-kantei)$/.test(hv)) return hv; // 本番（さくらの画面）は別のサイトから呼ぶので Referer に場所が載らない。web の /v/<版>/api/ が付ける印で決める（12-02）
  const m = /^https?:\/\/[^/]+(?:\/RealEstate_app)?\/(clients\/[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)\//.exec(req.headers.referer || ""); // 公開（/RealEstate_app/…）でも、中の試験（頭なし）でも
  const v = m ? m[1] : "pr-fudosan";
  return v === "sample" ? "pr-fudosan" : v === "sample-kantei" ? "pr-kantei" : v; // サンプルHPのページそのものは、その版
}
function prompt(ver, name) {
  for (const v of [ver, "pr-fudosan"]) {
    const f = path.join(PROMPTS_DIR, v, name);
    try {
      const t = fs.statSync(f).mtimeMs, c = promptCache.get(f);
      if (c && c.t === t) return c.text;
      const text = fs.readFileSync(f, "utf8").trim();
      promptCache.set(f, { t, text });
      return text;
    } catch { /* この版になければ不動産PR版の指示 */ }
  }
  throw new Error("prompt missing: " + name);
}
for (const n of ["system.txt", "system_talk.txt", "system_talk_staff.txt"]) prompt("pr-fudosan", n); // 起動時に不動産PR版の指示があるか確かめる

// 価格（USD / 100万トークン）。推定用。Console の請求額が正。
const PRICES = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-opus-5-5": { in: 4, out: 20 },
  "claude-fable-5-1": { in: 10, out: 50 },
};
const price = PRICES[MODEL] || { in: 0, out: 0 };
const estimateUsd = (u) => // キャッシュの書き込みは入力の1.25倍、読み込みは0.1倍
  ((u.input_tokens || 0) * price.in + (u.cache_creation_input_tokens || 0) * price.in * 1.25
    + (u.cache_read_input_tokens || 0) * price.in * 0.1 + (u.output_tokens || 0) * price.out) / 1e6;

// 返事の後ろに付けさせる「引き継ぐメモ」。画面には出さず、次の往復と店への記録に使う（2026-11-11）
const MEMO_RULE = `

【返事のあとに付けるメモ（画面には出ません）】
返事を書き終えたら（【方向】【勧める】の印があればその後に）、行を分けて【メモ】と書き、続けて次の形のJSONを1行で書きます。各欄は短く（1欄40字まで）、分からない欄は空文字にします。前のメモがあれば、それを引き継いで直します。
{"分かったこと":"利用者の事情・気持ち・時期","まだ決まっていないこと":"担当が確かめるとよい点（返事で答えを先送りする理由には使わない）","重ねて求められていること":"利用者が言い方を変えて繰り返し聞いていること（あれば次の返事で真っ先に、前と違う形で答える）","引き出せたこと":"住む人から見た良さ・周りの変化など、利用者だけが知っていること","次に聞くとよいこと":"","店へのひとこと":"担当者が最初に知っておくとよいこと"}`;
// 返事とメモを分ける。メモが読めなければ null（返事はそのまま出す）
function splitMemo(text) {
  const i = text.lastIndexOf("【メモ】");
  if (i < 0) return { text, memo: null };
  const m = text.slice(i + 4).match(/\{[\s\S]*\}/);
  let memo = null;
  try { memo = m ? JSON.parse(m[0]) : null; } catch { memo = null; }
  return { text: text.slice(0, i).trimEnd(), memo };
}

// ---- キー（ファイルから。中身はログにも画面にも出さない）----
let apiKey = "";
try {
  apiKey = fs.readFileSync(KEY_FILE, "utf8").trim();
} catch {
  /* なければ空のまま */
}
const client = apiKey ? new Anthropic({ apiKey, timeout: 60_000, maxRetries: 1 }) : null;

// AI側の一時的な不調（混雑・5xx・つながらない）と、まともでない返事（空・形が崩れた）は、
// 70秒に収まる範囲で間をあけて繰り返す。70秒を超えて初めて失敗として画面に出す
const RETRY_BUDGET_MS = 70_000;
const retryable = (e) => !e.status || e.status === 429 || e.status >= 500;
const textOf = (r) => (r.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
async function createWithRetry(params, rec, good = (r) => textOf(r).trim() !== "") {
  const start = Date.now();
  for (let i = 0; ; i++) {
    const left = RETRY_BUDGET_MS - (Date.now() - start);
    const wait = Math.min(2000 * (i + 1), 8000);
    let r;
    try {
      r = await client.messages.create(params, { maxRetries: 0, timeout: Math.max(15_000, Math.min(60_000, left + 5_000)) });
    } catch (e) {
      if (!retryable(e) || Date.now() - start + wait > RETRY_BUDGET_MS) throw e;
      rec.retries = i + 1; rec.retryStatus = e.status || 0;
      await new Promise((ok) => setTimeout(ok, wait));
      continue;
    }
    if (good(r) || Date.now() - start + wait > RETRY_BUDGET_MS) return r; // 時間切れなら崩れた返事のまま返し、呼び元が扱う
    const lost = estimateUsd(r.usage || {}); spentUsd += lost; // 捨てた返事の費用も数える
    rec.retries = i + 1; rec.retryStatus = "bad_reply"; rec.retryLostUsd = (rec.retryLostUsd || 0) + lost;
    await new Promise((ok) => setTimeout(ok, wait));
  }
}
function goodJson(r) { // 店の読み取り：JSONとして読めること
  const m = textOf(r).match(/\{[\s\S]*\}/);
  try { return !!(m && JSON.parse(m[0])); } catch { return false; }
}
function jaError(e, retries) {
  const n = retries ? `（${retries}回やり直しても応答なし）` : "";
  if (e.status === 529 || e.status === 503) return `AI側が混み合っていて応答しませんでした${n}［${e.status}］`;
  if (e.status >= 500) return `AI側の一時的な不調で応答しませんでした${n}［${e.status}］`;
  if (e.status === 429) return `AIへの呼び出しが多すぎて断られました${n}［429］`;
  if (!e.status) return `AIにつながりませんでした（時間切れ・通信）${n}`;
  return `AIが受け付けませんでした［${e.status}］：${clip(e.message, 200)}`;
}

// ---- 記録（1往復ごと 1行の JSON）----
fs.mkdirSync(DATA_DIR, { recursive: true });
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const logPath = (d = today()) => path.join(DATA_DIR, `log-${d}.jsonl`);
// ---- 集計の保存：動き（記録の書き込み）があるたびに作り直し、開発の利用状況は保存した集計を返すだけ（開くときに計算しない） ----
let snap = null, snapTimer = null, snapDay = "", changeSeq = 0; // changeSeq：記録が書かれるたびに増える数（開発利用状況が「変わったか」を聞く）
function rebuild() {
  try { snap = summarize(adminCtx); snapDay = today(); } catch (e) { console.error("summarize failed:", e.message); }
}
function touchSnap() { // 連続した動きは1秒にまとめて、1回だけ作り直す
  changeSeq++;
  if (snapTimer) return;
  snapTimer = setTimeout(() => { snapTimer = null; rebuild(); }, 1000);
}
function writeLog(rec) {
  try {
    fs.appendFileSync(logPath(), JSON.stringify(rec) + "\n", { mode: 0o600 });
  } catch (e) {
    console.error("log write failed:", e.message);
  }
  touchSnap();
}

// 今日の費用を、起動時に記録から復元する
let spentDate = today();
let spentUsd = 0;
function loadSpent() {
  spentDate = today();
  spentUsd = 0;
  try {
    for (const line of fs.readFileSync(logPath(), "utf8").split("\n")) {
      if (!line) continue;
      try {
        spentUsd += JSON.parse(line).costUsd || 0;
      } catch {
        /* 壊れた行は飛ばす */
      }
    }
  } catch {
    /* ファイルなし */
  }
}
loadSpent();

// ---- 停止スイッチ: DISABLED=1、または data/DISABLED というファイルがあれば止まる ----
const disabled = () => env.DISABLED === "1" || fs.existsSync(path.join(DATA_DIR, "DISABLED"));

// ---- 利用回数の制限（メモリ内）----
const hits = new Map();
function rateLimited(who) {
  const now = Date.now();
  const arr = (hits.get(who) || []).filter((t) => now - t < 60_000);
  arr.push(now);
  hits.set(who, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > RATE_PER_MIN;
}

let inflight = 0;
// 上限（1日の費用・同時件数）：開発利用状況から変えられる。再起動なしで、次の問い合わせから効く
const LIMITS_FILE = () => path.join(DATA_DIR, "limits.json");
let limitsCache = null, limitsAt = 0;
function limits() {
  if (limitsCache && Date.now() - limitsAt < 2000) return limitsCache;
  let j = {};
  try { j = JSON.parse(fs.readFileSync(LIMITS_FILE(), "utf8")); } catch { /* まだ変えていない */ }
  limitsCache = { dailyCap: j.dailyCap > 0 ? j.dailyCap : DAILY_USD_CAP, maxInflight: j.maxInflight >= 1 ? j.maxInflight : MAX_INFLIGHT,
    maxUsers: j.maxUsers >= 1 ? j.maxUsers : 10, dailySessions: j.dailySessions >= 1 ? j.dailySessions : 50, history: Array.isArray(j.history) ? j.history : [] };
  limitsAt = Date.now();
  return limitsCache;
}
function setLimits(v) {
  const cur = limits(), keys = ["dailyCap", "maxInflight", "maxUsers", "dailySessions"];
  const now = Object.fromEntries(keys.map((k) => [k, v[k]])), before = Object.fromEntries(keys.map((k) => [k, cur[k]]));
  const history = [{ ts: new Date().toISOString(), ...now, before }, ...cur.history].slice(0, 30);
  fs.writeFileSync(LIMITS_FILE(), JSON.stringify({ ...now, history }, null, 1), { mode: 0o600 });
  limitsCache = null;
  drainQueue();
}
// 入口の人数制限（「地図を開く」）：使用中＝最後の動きから ACTIVE_MS 以内のセッション。1日＝その日に入ったセッション
const ACTIVE_MS = 15 * 60_000;
const lastSeen = new Map(); // sid → 最後の動き
let admitDay = today(), admitted = new Set(), deniedToday = { users: 0, daily: 0 };
function seen(sid) { if (sid && sid !== "no-sid") { lastSeen.set(sid, Date.now()); if (lastSeen.size > 20000) pruneSeen(); } }
function pruneSeen() { const n = Date.now(); for (const [k, t] of lastSeen) if (n - t > ACTIVE_MS) lastSeen.delete(k); }
function rollAdmitDay() { if (today() !== admitDay) { admitDay = today(); admitted = new Set(); deniedToday = { users: 0, daily: 0 }; } }
function activeCount(except) { const n = Date.now(); let c = 0; for (const [k, t] of lastSeen) if (k !== except && n - t <= ACTIVE_MS) c++; return c; }
function admitStatus() { rollAdmitDay(); return { active: activeCount(), today: admitted.size, denied: deniedToday }; }
// 起動したとき：今日の記録から、入ったセッションと最後の動きを戻す（再起動で数え直しにならないように）
function loadAdmits() {
  try {
    for (const line of fs.readFileSync(path.join(DATA_DIR, `events-${today()}.jsonl`), "utf8").split("\n")) {
      if (!line) continue;
      try { const e = JSON.parse(line); const t = Date.parse(e.ts); if (e.sid && Date.now() - t <= ACTIVE_MS) lastSeen.set(e.sid, Math.max(lastSeen.get(e.sid) || 0, t)); if (e.type === "map" && e.sid) admitted.add(e.sid); } catch { /* 壊れた行 */ }
    }
  } catch { /* 今日の記録なし */ }
}
loadAdmits();
async function handleAdmit(req, res) {
  let b;
  try { b = await readBody(req, 2048); } catch { return send(res, 400, { error: "bad_request" }); }
  const sid = clip(b.sid, 64);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(sid)) return send(res, 400, { error: "bad_sid" });
  rollAdmitDay();
  const L = limits();
  if (!admitted.has(sid)) {
    if (activeCount(sid) >= L.maxUsers) { deniedToday.users++; touchSnap(); return send(res, 429, { error: "busy_users" }); }
    if (admitted.size >= L.dailySessions) { deniedToday.daily++; touchSnap(); return send(res, 429, { error: "daily_sessions" }); }
    admitted.add(sid);
  }
  seen(sid);
  return send(res, 200, { ok: true });
}

// 混んでいるときは断らずに順番を待たせる（最大 QUEUE_WAIT_MS）。空いたら来た順に通す
const waiters = [];
function acquire() {
  if (inflight < limits().maxInflight && !waiters.length) { inflight++; return Promise.resolve(true); }
  if (waiters.length >= QUEUE_MAX) return Promise.resolve(false);
  return new Promise((resolve) => {
    const w = { resolve, t: setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); resolve(false); }, QUEUE_WAIT_MS) };
    waiters.push(w);
  });
}
function drainQueue() {
  while (waiters.length && inflight < limits().maxInflight) { const w = waiters.shift(); clearTimeout(w.t); inflight++; w.resolve(true); }
}
function release() { inflight--; drainQueue(); }

// ---- 入力の検査 ----
const clip = (s, n) => String(s ?? "").slice(0, n);
function parseBody(body) {
  const all = Array.isArray(body.messages) ? body.messages : [];
  const messages = all.slice(-20);
  const clean = messages
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: clip(m.content, 2000) }))
    .filter((m) => m.content.trim());
  if (!clean.length || clean[clean.length - 1].role !== "user") return null;
  const m = body.meta && typeof body.meta === "object" ? body.meta : {};
  const meta = {}; // 画面から添えられる「何を押したか」。分析用（信頼はしない）
  for (const k of ["q", "press", "typed", "branch", "branchBy", "place", "near", "road", "intent", "kind"]) {
    if (m[k] !== undefined) meta[k] = typeof m[k] === "number" || typeof m[k] === "boolean" ? m[k] : clip(m[k], 80);
  }
  const ctxLen = String(body.context ?? "").length;
  const cut = { // 切り捨て：試験用の表示で「あふれ」を見えるようにする
    context: ctxLen > 6000 ? { from: ctxLen, to: 6000 } : null,
    dropped: Math.max(0, all.length - 20),
    longMsgs: messages.filter((m) => m && typeof m.content === "string" && m.content.length > 2000).length,
  };
  return {
    meta, cut,
    type: body.type === "talk" ? "talk" : "ai", // 画面のタイプ（2 対話型／3 AI型）
    mode: body.mode === "staff" ? "staff" : "out", // 2 対話型の目線（out＝外野目線、staff＝社員目線）
    sid: clip(body.sid, 64) || "no-sid",
    by: clip(body.by, 32) || "visitor",
    contextFixed: clip(body.contextFixed, 6000), // 1セッションの中で変わらない説明（店のこと）。キャッシュに載せる
    context: clip(body.context, 6000), // 公開データの表（19行）＋書いた言葉＋指示。2000では末尾の指示が切れることがあった
    messages: clean,
    pin: body.pin && isFinite(body.pin.lat) && isFinite(body.pin.lng) ? { lat: +body.pin.lat, lng: +body.pin.lng, area: Math.max(0, Math.min(1e6, +body.pin.area || 0)) } : null, // 代替え地の「例えば」用（試験用）
    said: Array.isArray(body.said) ? body.said.filter((s) => typeof s === "string").slice(-60).map((s) => s.slice(0, 2000)) : null, // きっかけの察知用（試験用）。客の発言の全部
  };
}

// 送り先の印 k（RealEstate_Master の「送る」がつくる）。あれば記録に足す
const kOf = (b) => { const k = String(b?.k ?? "").replace(/[^\w-]/g, "").slice(0, 32); return k ? { k } : {}; };
function send(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(s);
}

async function readBody(req, limit = 32_768) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("too large"), { code: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

// 拒否の記録は、同じ人からの連打で記録が溢れないよう、1分に1回までにする
const rejLogged = new Map();
async function handleChat(req, res) {
  const t0 = Date.now();
  const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "");
  const who = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 12); // IP そのものは残さない
  const base = { ts: new Date().toISOString(), who, model: MODEL };

  let input;
  try {
    input = parseBody(await readBody(req, 262_144)); // 会話20往復＋公開データの表。32KBでは長い会話であふれることがある
  } catch (e) {
    return send(res, e.code === 413 ? 413 : 400, { error: "bad_request" });
  }
  if (!input) return send(res, 400, { error: "bad_request" });

  seen(input.sid);
  const userText = input.messages[input.messages.length - 1].content;
  const turn = input.said ? input.said.length : input.messages.filter((m) => m.role === "user").length; // AIへは直近だけ送るので、said があればそちらで数える
  const reject = (code, reason) => {
    const k = who + reason;
    if (Date.now() - (rejLogged.get(k) || 0) > 60_000) {
      rejLogged.set(k, Date.now());
      if (rejLogged.size > 2000) rejLogged.clear();
      writeLog({ ...base, sid: input.sid, by: input.by, turn, userText: clip(userText, 200), meta: input.meta, status: "rejected", reason, costUsd: 0 });
    }
    return send(res, code, { error: reason });
  };
  if (disabled()) return reject(503, "disabled");
  if (!client) return reject(503, "no_key");
  if (today() !== spentDate) loadSpent();
  if (spentUsd >= limits().dailyCap) return reject(429, "daily_cap");
  if (rateLimited(who)) return reject(429, "rate_limited");

  const ver = verOf(req);
  const sp = prompt(ver, input.type === "talk" ? (input.mode === "staff" ? "system_talk_staff.txt" : "system_talk.txt") : "system.txt"); // 2 対話型は外野目線（初期）／社員目線（店が選ぶ）
  // 変わらないもの（決まり＋メモの決まり、店のこと）を前に置いてキャッシュし、往復ごとに変わる状況を後ろに置く
  const system = [{ type: "text", text: sp + MEMO_RULE, ...(input.contextFixed ? {} : { cache_control: { type: "ephemeral" } }) }];
  if (input.contextFixed) system.push({ type: "text", text: `【店のこと】\n${input.contextFixed}`, cache_control: { type: "ephemeral" } });
  if (input.context) system.push({ type: "text", text: `【画面から渡された状況】\n${input.context}` });
  const rec = { ...base, ver, type: input.type, mode: input.type === "talk" ? input.mode : undefined, sid: input.sid, by: input.by, turn, context: input.context, contextFixed: input.contextFixed || undefined, userText, meta: input.meta };
  const unwrap = (t) => typeof t === "string" ? t.replace(/【利用者の言葉】\n?/g, "") : t; // タイプ2の囲いを判定に混ぜない
  rec.triggers = detectTriggers(input.said ? input.said.map((content) => ({ role: "user", content: unwrap(content) })) : input.messages.map((m) => ({ ...m, content: unwrap(m.content) }))); // 会話の途中が省かれていても、最初からの発言で判定する // AIには渡さない。発動したかを見るだけ
  // 発動したら、AIへの説明に一行足す（試験用・2026-11-14）。こちらから言い出さないため、保留・不発では何も足さない
  const fired = rec.triggers.find((g) => g.name === "代替え地" && g.decision === "発動");
  if (fired) {
    const want = { "農地": "畑・農地", "住宅地_庭": "庭", "住宅地_二世帯": "二世帯で住める広さ", "住宅地_広さ": "広さ", "事業用": "作業場・置き場" };
    const w = fired.purposes.map((p) => want[p] || p).join("・") || "広さ・郊外";
    system.push({ type: "text", text: `【きっかけ：代替え地】
利用者は自分から、今の住まいを手放して移ることと、移り先の望み（${w}）を話しました。今の家は土地（古家付き）として扱い、建物の評価ではなく土地の評価を軸に話します（築年数や修繕歴を聞き返して話を止めない）。今の土地の評価と移り先の土地を並べる形で、代替え地の話を具体的に一つ示してかまいません。値段は約束せず、渡されたデータにない数字は作りません。この返事が最後の返事でも、締めや店を勧める話より先に、代替え地の具体を一つ示します。「今はお答えできません」だけで終えません。` });
    // 代替え地の「例えば」：20km圏の標準地から（初回はタイル取得で時間がかかるので25秒まで待ち、間に合わなければ次の往復で使う）
    if (input.pin && input.pin.area > 0) {
      const r = await Promise.race([altland.forSid(input.sid, input.pin.lat, input.pin.lng, input.pin.area, input.said, input.pin), new Promise((ok) => setTimeout(() => ok(null), 25_000))]);
      fired.alt = r || { none: "探し中（次の往復で使います）" };
      system.push({ type: "text", text: altlandText(r) });
    }
  }
  // 保留でも表は用意する（2026-11-14 ユーザーのテスト：「売る」と言わずに「土地代金で100坪」「価格差で広さ」と聞く客がいた）
  // こちらから言い出さないため、利用者が自分から聞いたときだけ使わせる
  const held = !fired && rec.triggers.find((g) => g.name === "代替え地" && g.decision === "保留");
  if (held && input.pin && input.pin.area > 0) {
    const r = await Promise.race([altland.forSid(input.sid, input.pin.lat, input.pin.lng, input.pin.area, input.said, input.pin), new Promise((ok) => setTimeout(() => ok(null), 25_000))]);
    held.alt = r || { none: "探し中（次の往復で使います）" };
    system.push({ type: "text", text: altlandText(r) + "\n※この表は、利用者が自分から、移り先の場所・広さ・今の土地との値段の差を聞いたときだけ使います。聞かれていなければ、こちらから持ち出しません。聞かれたら、地域名を挙げて具体的に答えます。" });
  }

  const waitFrom = Date.now();
  if (!(await acquire())) return reject(429, "busy");
  rec.queuedMs = Date.now() - waitFrom; // 順番待ちした長さ（混み具合の記録）
  try {
    const r = await createWithRetry({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system,
      output_config: { effort: EFFORT },
      messages: input.messages,
    }, rec);
    const raw = r.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    const { text, memo } = splitMemo(raw);
    const usage = r.usage || {};
    const costUsd = estimateUsd(usage);
    spentUsd += costUsd;
    writeLog({
      ...rec,
      status: "ok",
      stopReason: r.stop_reason,
      inputTokens: usage.input_tokens || 0,
      outputTokens: usage.output_tokens || 0,
      cacheRead: usage.cache_read_input_tokens || 0,
      cacheCreate: usage.cache_creation_input_tokens || 0,
      costUsd: costUsd + (rec.retryLostUsd || 0), // 捨てた返事の分も含める
      ms: Date.now() - t0,
      reply: text,
      memo: memo || undefined,
      shopAreas: areasUsed(input.contextFixed, text),
    });
    return send(res, 200, {
      text, memo, raw, triggers: rec.triggers, shopAreas: areasUsed(input.contextFixed, text),
      trace: { system: system.map((b) => b.text).join("\n\n"), messages: input.messages, cut: input.cut, maxTokens: MAX_TOKENS, queuedMs: rec.queuedMs }, // 試験用：送ったものをそのまま返す（原文は text）
      stopReason: r.stop_reason,
      usage: { input: usage.input_tokens || 0, output: usage.output_tokens || 0, cacheRead: usage.cache_read_input_tokens || 0, cacheCreate: usage.cache_creation_input_tokens || 0 },
      costUsdEstimate: costUsd,
      ms: Date.now() - t0,
    });
  } catch (e) {
    writeLog({ ...rec, status: "error", httpStatus: e.status || 0, error: clip(e.message, 300), costUsd: rec.retryLostUsd || 0, ms: Date.now() - t0 });
    return send(res, 502, { error: "upstream", triggers: rec.triggers, httpStatus: e.status || 0, detail: jaError(e, rec.retries), retries: rec.retries || 0, trace: { system: system.map((b) => b.text).join("\n\n"), messages: input.messages, cut: input.cut, maxTokens: MAX_TOKENS } });
  } finally {
    release();
  }
}

// ---- 管理画面の「読み取る」：URLのHPを読み（プログラム）、店の姿を根拠つきで作る（API 1回）。押したときだけ走る ----
const readCache = new Map(); // URL → その日の読み取り結果
// タイプ1の③：HPのトップから業務内容の見出しを拾う（AIなし・費用0）
async function handleShopMenu(req, res) {
  const t0 = Date.now();
  const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "");
  const who = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 12);
  let b;
  try { b = await readBody(req, 4096); } catch { return send(res, 400, { error: "bad_request" }); }
  const target = clip(b && b.url, 500);
  if (!/^https?:\/\//i.test(target)) return send(res, 400, { error: "bad_url" });
  if (rateLimited(who)) return send(res, 429, { error: "rate_limited" });
  const [r, li] = await Promise.all([readMenu(target).catch((e) => ({ url: target, error: String(e.message || e), items: [] })),
    listings(target, { lookup: (la, ln) => around.lookupArea(la, ln), dataDir: DATA_DIR, limitMs: 35000 }).catch(() => ({ areas: [] }))]); // HPの物件の地区＝借りる側の「地域重視」の⑤
  r.areas = li.areas || [];
  const ts = new Date().toISOString();
  writeLog({ ts, who, type: "shopmenu", url: target, by: clip(b.by, 32) || "visitor", ...kOf(b), sid: "menu-" + ts.replace(/\D/g, "").slice(0, 17),
    status: r.error ? "unreadable" : "ok", items: r.items.length, costUsd: 0, ms: Date.now() - t0 });
  return send(res, 200, { ...r, ms: Date.now() - t0 });
}

async function handleShopRead(req, res) {
  const t0 = Date.now();
  const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "");
  const who = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 12);
  let b;
  try { b = await readBody(req, 4096); } catch { return send(res, 400, { error: "bad_request" }); }
  const target = clip(b && b.url, 500);
  if (!/^https?:\/\//i.test(target)) return send(res, 400, { error: "bad_url" });
  const ts = new Date().toISOString(), by = clip(b.by, 32) || "visitor";
  const base = { ts, who, model: MODEL, type: "shopread", url: target, by, ...kOf(b), sid: "read-" + ts.replace(/\D/g, "").slice(0, 17) }; // 1回ずつ別の行（開発利用状況）
  const hit = readCache.get(target); // 同じURLは、その日のうちなら前の結果を使う（費用0）。force で読み直す
  if (hit && !b.force && hit.day === today()) {
    writeLog({ ...base, status: "cached", costUsd: 0, ms: Date.now() - t0 });
    return send(res, 200, { ...hit.body, cached: hit.ts, costUsdEstimate: 0, ms: Date.now() - t0 });
  }
  if (disabled()) return send(res, 503, { error: "disabled" });
  if (!client) return send(res, 503, { error: "no_key" });
  if (today() !== spentDate) loadSpent();
  if (spentUsd >= limits().dailyCap) return send(res, 429, { error: "daily_cap" });
  if (rateLimited(who)) return send(res, 429, { error: "rate_limited" });
  const [r, li] = await Promise.all([readSite(target), listings(target, { lookup: (la, ln) => around.lookupArea(la, ln), dataDir: DATA_DIR }).catch((e) => ({ error: e.message, areas: [] }))]);
  const site = { final: r.final, title: r.title, js_only: !!r.js_only, picked: r.picked, error: r.error,
    listings: { text: areasText(li), areas: li.areas, pages: (li.found || []).length, external: li.external, error: li.error },
    pages: r.pages.map(p => ({ url: p.url, kind: p.kind, label: p.label, chars: (p.text || "").length, imgs: p.imgs, imgHeavy: p.imgHeavy, error: p.error })) };
  const heavy = r.pages.filter(p => p.imgHeavy).map(p => ({ top: "トップ", profile: "会社概要", case: "事例" }[p.kind] || p.kind));
  if (r.error || r.js_only) { // 読めないHPには API を使わない。読めないこと自体を店に見せる
    writeLog({ ...base, status: "unreadable", error: r.error || "js_only", costUsd: 0, ms: Date.now() - t0 });
    return send(res, 200, { site, shop: null, costUsdEstimate: 0, ms: Date.now() - t0 });
  }
  if (!(await acquire())) return send(res, 429, { error: "busy" });
  try {
    const u = await understand((p) => createWithRetry(p, base, goodJson), { model: MODEL, maxTokens: 4000, effort: EFFORT }, r);
    let costUsd = estimateUsd(u.usage); spentUsd += costUsd;
    // 読み直し：中身の欄が4つ以下で、まだ読んでいない「店が何をするか」のページが残っていれば、空欄だけ埋める（1回目は確保）
    let reread;
    if (u.shop && filled(u.shop) <= 4 && (r.rest || []).length) {
      const more = await readMore(r, 3);
      if (more.length) {
        const before = filled(u.shop);
        const m = await understandMore((p) => createWithRetry(p, base, goodJson), { model: MODEL, maxTokens: 4000, effort: EFFORT }, u.shop, more);
        const c2 = estimateUsd(m.usage); spentUsd += c2; costUsd += c2;
        u.usage = { input_tokens: (u.usage.input_tokens || 0) + (m.usage.input_tokens || 0), output_tokens: (u.usage.output_tokens || 0) + (m.usage.output_tokens || 0) };
        u.shop = m.shop;
        reread = { before, after: filled(u.shop), added: m.added, pages: more.map((p) => p.label || p.url), costUsd: c2 };
        site.pages.push(...more.map(p => ({ url: p.url, kind: p.kind, label: p.label, chars: (p.text || "").length, imgs: p.imgs, imgHeavy: p.imgHeavy, reread: true })));
      }
    }
    if (u.shop && heavy.length) u.shop.unread = [...(Array.isArray(u.shop.unread) ? u.shop.unread : []),
      `画像の中の文字（${heavy.join("・")}のページ。本文より画像が多く、売り文句が画像の中にあると、AIにも検索にも読まれていない可能性があります）`];
    writeLog({ ...base, status: u.shop ? "ok" : "bad_json", inputTokens: u.usage.input_tokens || 0, outputTokens: u.usage.output_tokens || 0, costUsd: costUsd + (base.retryLostUsd || 0), ms: Date.now() - t0, reply: clip(u.text, 4000), ...(reread ? { reread } : {}) });
    const body = { site, shop: u.shop, reread, raw: u.shop ? undefined : clip(u.text, 2000) };
    if (u.shop) readCache.set(target, { day: today(), ts, body });
    return send(res, 200, { ...body, costUsdEstimate: costUsd, ms: Date.now() - t0 });
  } catch (e) {
    writeLog({ ...base, status: "error", httpStatus: e.status || 0, error: clip(e.message, 300), costUsd: base.retryLostUsd || 0, ms: Date.now() - t0 });
    return send(res, 502, { error: "upstream", detail: jaError(e, base.retries), site });
  } finally { release(); }
}


// 店のこと「扱う地区と物件」を、AIが返事で使ったか（ログ検証用）。渡した地区のうち、返事に名前が出たもの
function areasUsed(fixed, reply) {
  const m = String(fixed || "").match(/(?:扱う地区と物件（売買の物件から）|物件が出ている地区と種類（[^）]*）)：(.+?)。/);
  if (!m) return undefined;
  const given = m[1].split("／").map((x) => x.split("：")[0].trim()).filter(Boolean);
  const core = (a) => a.replace(/(学区|駅徒歩圏|駅周辺|周辺)$/, "");
  return { given, used: given.filter((a) => core(a).length >= 2 && String(reply || "").includes(core(a))) };
}

// ---- 画面の動き（開いた・地図・ピン・押したボタン・閉じた）。AI を呼ばない①〜③も含め、どこまで進んだかを残す ----
const EVENT_TYPES = new Set(["open", "map", "pin", "evaluate", "choice", "inquiry_open", "inquiry_send", "rewind", "view", "end"]);
const evHits = new Map();
async function handleEvent(req, res) {
  const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "");
  const who = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 12);
  const now = Date.now();
  const arr = (evHits.get(who) || []).filter((t) => now - t < 60_000);
  arr.push(now); evHits.set(who, arr); if (evHits.size > 5000) evHits.clear();
  if (arr.length > 120) return send(res, 429, { error: "rate_limited" });
  let b;
  try { b = await readBody(req, 4096); } catch { return send(res, 400, { error: "bad_request" }); }
  if (!EVENT_TYPES.has(b.type)) return send(res, 400, { error: "bad_type" });
  seen(clip(b.sid, 64));
  if (b.type === "map") { rollAdmitDay(); admitted.add(clip(b.sid, 64)); } // 古い画面（入口の確認を知らない窓）からの入りも、1日の数に入れる
  const data = {};
  if (b.data && typeof b.data === "object") for (const [k, v] of Object.entries(b.data).slice(0, 8)) data[clip(k, 20)] = typeof v === "number" || typeof v === "boolean" ? v : clip(v, 80);
  try {
    fs.appendFileSync(path.join(DATA_DIR, `events-${today()}.jsonl`), JSON.stringify({ ts: new Date().toISOString(), who, sid: clip(b.sid, 64) || "no-sid", by: clip(b.by, 32) || "visitor", ...kOf(b), type: b.type, ...(b.screen === "talk" || b.screen === "select" ? { screen: b.screen } : {}), data }) + "\n", { mode: 0o600 });
  } catch (e) { console.error("event write failed:", e.message); }
  touchSnap();
  return send(res, 204, {});
}

// ---- セッションの記録（再表示用）：画面が送る「構造化した状態」だけを、無害な形に整えて保存する（HTMLは受け取らない） ----
const SESSIONS_DIR = path.join(DATA_DIR, "sessions");
try { fs.mkdirSync(SESSIONS_DIR, { recursive: true }); } catch { /* 後で書くときに失敗として記録 */ }
const num = (v) => (Number.isFinite(+v) ? +v : 0);
function cleanState(s) {
  s = s && typeof s === "object" ? s : {};
  const sheet = {};
  for (const [k, v] of Object.entries(s.sheet && typeof s.sheet === "object" ? s.sheet : {}).slice(0, 40)) sheet[clip(k, 24)] = v == null ? null : clip(v, 400);
  const p = s.pub && typeof s.pub === "object" ? s.pub : {};
  return {
    updated: num(s.updated), stage: clip(s.stage, 40), place: clip(s.place, 80), near: clip(s.near, 40), localKnowledge: clip(s.localKnowledge, 300), revised: clip(s.revised, 200),
    path: (Array.isArray(s.path) ? s.path : []).slice(0, 40).map((x) => ({ press: clip(x?.press, 80), q: num(x?.q) | 0, opt: num(x?.opt) | 0, type: clip(x?.type, 300), ...(x?.br === 0 || x?.br === 1 ? { br: x.br } : {}) })),
    sheet, signals: (Array.isArray(s.signals) ? s.signals : []).slice(0, 20).map((x) => clip(x, 200)),
    usage: { n: num(s.usage?.n), tin: num(s.usage?.tin), tout: num(s.usage?.tout), costUsd: num(s.usage?.costUsd) },
    ...(s.type === "talk" || s.type === "select" ? { type: s.type } : {}), // 画面の種類（再表示でどの画面が戻すかを決める。なければ MultiSession）
    ...(s.settings && typeof s.settings === "object" ? { settings: Object.fromEntries(["reAdmin", "reTalk", "reType1", "reShopKnow", "reShopHP", "reSatei"].filter((k) => typeof s.settings[k] === "string").map((k) => [k, clip(s.settings[k], 60000)])) } : {}), // 管理画面の設定（再表示で書き戻す。survey.js の SET_KEYS と同じ）
    pub: p.ready ? { ready: true, avgUsd: num(p.avgUsd), p90Usd: num(p.p90Usd), sessions: num(p.sessions), usdJpy: num(p.usdJpy) || 150 } : { ready: false, usdJpy: num(p.usdJpy) || 150 },
  };
}
// スナップショット（その時の会話欄の中身を、データとして）：種類・件数・文字数を絞って保存する。HTMLの要素は受け取らず、戻すときに画面側が決まった要素だけを作り直す
function cleanSnapshot(x) {
  if (!x || typeof x !== "object") return null;
  const talk = (Array.isArray(x.talk) ? x.talk : []).slice(0, 80).map((it) => {
    if (it?.t === "ai") return { t: "ai", html: clip(it.html, 4000), will: clip(it.will, 800) };
    if (it?.t === "me") return { t: "me", text: clip(it.text, 600) };
    if (it?.t === "inq") return { t: "inq", q: num(it.q) | 0, sent: !!it.sent, way: clip(it.way, 20) }; // お問い合わせは「送ったか」と連絡の希望だけ（お名前・連絡先は受け取らない）
    if (it?.t === "row") return { t: "row", q: num(it.q) | 0, step: it.step == null ? null : num(it.step) | 0, done: !!it.done, hasText: !!it.hasText, buttons: (Array.isArray(it.buttons) ? it.buttons : []).slice(0, 14).map((b) => ({ c: clip(b?.c, 80), opt: num(b?.opt) | 0, chosen: !!b?.chosen })) };
    return null;
  }).filter(Boolean);
  return { v: 1, talk, pin: { lat: num(x.pin?.lat), lng: num(x.pin?.lng) }, area: num(x.area) | 0, place: clip(x.place, 80), near: clip(x.near, 40) };
}
const sessHits = new Map();
async function handleSession(req, res) {
  const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "");
  const who = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 12);
  const now = Date.now();
  const arr = (sessHits.get(who) || []).filter((t) => now - t < 60_000);
  arr.push(now); sessHits.set(who, arr); if (sessHits.size > 5000) sessHits.clear();
  if (arr.length > 60) return send(res, 429, { error: "rate_limited" });
  let b;
  try { b = await readBody(req, 262_144); } catch { return send(res, 400, { error: "bad_request" }); }
  const sid = String(b.sid || "");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(sid)) return send(res, 400, { error: "bad_sid" });
  if (!b.reconstructed) seen(sid);
  // 復元したもの（reconstructed）は、元のセッションの時刻を残せる
  const savedAt = b.reconstructed && /^\d{4}-\d\d-\d\dT[\d:.]{8,12}Z$/.test(String(b.savedAt || "")) ? String(b.savedAt) : new Date().toISOString();
  const rec = { sid, by: clip(b.by, 32) || "visitor", ver: verOf(req), savedAt, state: cleanState(b.state), snapshot: cleanSnapshot(b.snapshot), reconstructed: !!b.reconstructed };
  try {
    const f = path.join(SESSIONS_DIR, sid + ".json");
    fs.writeFileSync(f + ".tmp", JSON.stringify(rec), { mode: 0o600 });
    fs.renameSync(f + ".tmp", f);
  } catch (e) { console.error("session write failed:", e.message); return send(res, 500, { error: "server" }); }
  touchSnap();
  return send(res, 204, {});
}

// ---- 管理画面の用意 ----
const adminHits = [];
const adminCtx = {
  DATA_DIR, MODEL, PRICES, ADMIN_PASSWORD_FILE, readBody, disabled, limits, setLimits, admitStatus,
  getSpent: () => (today() === spentDate ? spentUsd : 0),
  // 読むとき：反映待ちの動き（1秒のまとめ待ち）があれば先に作り直す。リロードすれば、それまでの動きが必ず入った集計になる
  getSnapshot: () => { if (snapTimer) { clearTimeout(snapTimer); snapTimer = null; rebuild(); } else if (!snap) rebuild(); return snap; },
  refresh: () => { changeSeq++; rebuild(); },
  getSeq: () => changeSeq,
  adminRate: () => { const n = Date.now(); while (adminHits.length && n - adminHits[0] > 60_000) adminHits.shift(); adminHits.push(n); return adminHits.length <= 120; },
};

rebuild(); // 起動時に1回
setInterval(() => { if (today() !== snapDay) rebuild(); }, 5 * 60_000); // 日が替わったときだけ、日付の集計を作り直す

// ---- 公開データ（不動産情報ライブラリ）：GET /api/land?lat=..&lng=.. ----
const land = landSetup({ keyFile: LAND_KEY_FILE, dataDir: DATA_DIR });
const altland = altlandSetup(land);
const around = aroundSetup({ tile: land.tile, dataDir: DATA_DIR });
// 周り（作業用データ）：GET /api/around?lat=..&lng=..。画面の表には出さず、AIへの説明に入れる。キーがなければ空
async function handleAround(req, res, url) {
  const lat = Number(url.searchParams.get("lat")), lng = Number(url.searchParams.get("lng"));
  if (!(lat > 20 && lat < 46 && lng > 122 && lng < 154)) return send(res, 400, { error: "bad_point" });
  if (!land.hasKey) return send(res, 200, { none: true });
  try { return send(res, 200, await around.lookup(lat, lng)); }
  catch (e) { console.error("around:", e.message); return send(res, 502, { error: "around" }); }
}
const landHits = new Map();
async function handleLand(req, res, url) {
  const lat = Number(url.searchParams.get("lat")), lng = Number(url.searchParams.get("lng"));
  if (!(lat > 20 && lat < 46 && lng > 122 && lng < 154)) return send(res, 400, { error: "bad_position" }); // 日本の範囲だけ
  const who = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || req.socket.remoteAddress || "?");
  const n = Date.now(), h = (landHits.get(who) || []).filter(t => n - t < 60_000); h.push(n); landHits.set(who, h);
  if (h.length > 20) return send(res, 429, { error: "rate_limited" });
  try { return send(res, 200, await land.lookup(lat, lng)); }
  catch (e) { console.error("land:", e.message); return send(res, 502, { error: "land" }); }
}

import { renderSample, logSample, regionKnown, regionName } from "./sample.js";
import { clientIp } from "./geoip.js";
import { decide } from "./geodecide.js";
const geoOf = async (req) => decide(await clientIp(req.headers["x-real-ip"] || req.socket.remoteAddress)); // IP → 地区（ホスト名の県＋IP判定3種の多数決、12-06）
import * as geoauto from "./geoauto.js";
import { sendMail, MAIL_TO } from "./mail.js";
// 問い合わせをメールで送る（ボットの3タイプ・サンプルHPのフォーム）。店へ1通＋メールがあれば控えを客へ1通。
// 記録には送ったこと・種類・成否だけ残す（お名前・連絡先・本文は残さない。中身は届いたメールで見る）
const inqHits = new Map();
const DATA_DIR_INQ = process.env.DATA_DIR || "/data";
async function handleInquiry(req, res) {
  const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "");
  const now = Date.now(), h = (inqHits.get(ip) || []).filter((t) => now - t < 600_000);
  if (h.length >= 5) return send(res, 429, { error: "rate_limited" });
  h.push(now); inqHits.set(ip, h);
  const b = await readBody(req, 65_536), t = (v, n) => String(v || "").trim().slice(0, n);
  const f = { kind: b.kind === "site" ? "site" : "bot", type: t(b.type, 4), sid: t(b.sid, 64), by: t(b.by, 40), name: t(b.name, 100), company: t(b.company, 100),
    email: t(b.email, 200), tel: t(b.tel, 40), way: t(b.way, 40), when: t(b.when, 200), msg: t(b.msg, 4000), talk: t(b.talk, 20000), sheet: t(b.sheet, 6000), area: t(b.area, 200), page: t(b.page, 300), shopTo: t(b.shopTo, 200).toLowerCase() };
  if (!f.name || !f.email || (f.kind === "site" && !f.msg)) return send(res, 400, { error: "missing" });
  if (!/^[^\s@<>,"]+@[^\s@<>,"]+\.[^\s@<>,"]+$/.test(f.email)) return send(res, 400, { error: "bad_email" });
  if (f.way === "電話がよい" && f.tel.replace(/[^\d０-９]/g, "").length < 10) return send(res, 400, { error: "need_tel" }); // 電話を希望なら番号が要る（ユーザー 11-19） // メールは必須・形を確かめる（ユーザー 11-19）
  // お試し設定で店が入れた届け先（ユーザー 11-27）。そこへ送り、メディアハウス（MAIL_TO）にも必ず同じものを送る。件名に【お試し】
  const shopTo = f.kind === "bot" && /^[^\s@<>,"]+@[^\s@<>,"]+\.[^\s@<>,"]+$/.test(f.shopTo) && f.shopTo !== MAIL_TO.toLowerCase() ? f.shopTo : "";
  const what = f.kind === "site" ? "サンプルHPのお問い合わせフォーム" : `AIボット（TYPE${f.type}）の問い合わせ`;
  const lines = [`${what}から届きました。`, "", `お名前：${f.name}`, ...(f.company ? [`会社名・屋号：${f.company}`] : []), `メール：${f.email || "（なし）"}`, `電話：${f.tel || "（なし）"}`,
    ...(f.way ? [`連絡の希望：${f.way}`] : []), ...(f.when ? [`連絡してよい時間帯：${f.when}`] : []), ...(f.area ? [`地域：${f.area}`] : []), "",
    "■ 伝えたいこと", f.msg || "（なし）", ...(f.sheet ? ["", "■ データシート", f.sheet] : []), ...(f.talk ? ["", "■ ここまでの相談", f.talk] : []), "",
    "――", `送信元：${f.page || "-"}`, ...(shopTo ? [`お試しの届け先：${shopTo}（メディアハウスにも同じものが届きます）`] : []), ...(f.sid ? [`セッション：${f.sid}`] : []), `日時：${new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}`];
  const bot = /kantei/.test(f.page + " " + (req.headers.referer || "") + " " + verOf(req)) ? "AIボット鑑定" : "AIボット不動産"; // 差出人の表示名は版で分ける（ユーザー 11-27）
  const row = { at: new Date().toISOString(), kind: f.kind, type: f.type, sid: f.sid, by: f.by, mail: !!f.email, tel: !!f.tel, trial: !!shopTo };
  try {
    await sendMail({ ...(shopTo ? { to: [shopTo, MAIL_TO] } : {}), subject: `${shopTo ? "【お試し】" : ""}【問い合わせ】${f.name} 様（${what}）`, text: lines.join("\n"), replyTo: f.email, fromName: bot });
    if (f.email) await sendMail({ to: [f.email], subject: `お問い合わせを受け付けました（${bot}）`, fromName: bot,
      text: [`${f.name} 様`, "", "お問い合わせありがとうございます。次の内容でお預かりしました。", "担当者から改めてご連絡します。", "", "■ 伝えたいこと", f.msg || "（なし）",
        ...(f.talk ? ["", "■ ここまでの相談", f.talk] : []), "", "――", `${bot}（このメールは送信専用です）`].join("\n") }).catch((e) => { row.copyErr = e.message; });
    row.ok = true;
  } catch (e) { row.ok = false; row.err = e.message; }
  try { fs.appendFileSync(path.join(DATA_DIR_INQ, `inquiry-${row.at.slice(0, 10)}.jsonl`), JSON.stringify(row) + "\n", { mode: 0o600 }); } catch { /* 記録できなくても返事は返す */ }
  return row.ok ? send(res, 200, { ok: true }) : send(res, 502, { error: "mail_failed", detail: row.err });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  // 本番の画面（さくら media-house.jp）からの呼び出しを許す。開発利用状況（/api/admin/）は許さない（12-02）
  const origin = String(req.headers.origin || "");
  if (CORS_ORIGINS.includes(origin) && !url.pathname.startsWith("/api/admin")) {
    res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin");
    if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" }); return res.end(); }
  }
  try {
    if (req.method === "GET" && url.pathname === "/api/health") {
      return send(res, 200, { ok: true, enabled: !disabled(), keyConfigured: !!client, model: MODEL });
    }
    if (req.method === "POST" && url.pathname === "/api/chat") return await handleChat(req, res);
    if (req.method === "POST" && url.pathname === "/api/shopread") return await handleShopRead(req, res);
    if (req.method === "POST" && url.pathname === "/api/shopmenu") return await handleShopMenu(req, res);
    if (req.method === "POST" && url.pathname === "/api/inquiry") return await handleInquiry(req, res);
    if (req.method === "POST" && url.pathname === "/api/event") return await handleEvent(req, res);
    if (req.method === "POST" && url.pathname === "/api/session") return await handleSession(req, res);
    if (req.method === "POST" && url.pathname === "/api/admit") return await handleAdmit(req, res);
    if (req.method === "GET" && url.pathname === "/api/sample") {
      const clip2 = (v) => String(v ?? "").slice(0, 32).replace(/[^\w.-]/g, "");
      const r = clip2(url.searchParams.get("r")), k = clip2(url.searchParams.get("k")), by = clip2(url.searchParams.get("by")), page = ["pr", "kantei", "kantei-pr"].includes(url.searchParams.get("page")) ? url.searchParams.get("page") : "";
      const gd = regionKnown(r) ? null : await geoOf(req), geo = gd && gd.id; // ?r= がないときは見た人の地域（IP から推定、12-02）。広告ページの「サンプルで試す」にも引き継ぐ
      let html; try { html = renderSample(geo || r, page, k, by); } catch { return send(res, 500, { error: "sample_missing" }); }
      logSample(DATA_DIR, req, r, k, by, regionKnown(r), page, geo, undefined, gd);
      res.on("finish", () => geoauto.onOpen(page)); // 地区の表の更新の合図（開発のページも同じ）
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
      return res.end(html);
    }
    if (req.method === "GET" && url.pathname === "/api/region") { // 本番（さくら）のサンプルHP・広告ページが開いたときに聞く：?r= の地区名。なければ IP から推定した地区（12-02）。開いた記録も残す
      const clip2 = (v) => String(v ?? "").slice(0, 32).replace(/[^\w.-]/g, "");
      const r = clip2(url.searchParams.get("r")), k = clip2(url.searchParams.get("k")), by = clip2(url.searchParams.get("by")), page = clip2(url.searchParams.get("page"));
      const gd = regionKnown(r) ? null : await geoOf(req), geo = gd && gd.id;
      if (gd) logSample(DATA_DIR, req, r, k, by, false, page, geo, undefined, gd);
      else geoOf(req).then((g) => logSample(DATA_DIR, req, r, k, by, true, page, null, g.id, g)); // ?r= があるときは待たせず、裏で推定して答え合わせに残す
      res.on("finish", () => geoauto.onOpen(page)); // 答えた後に、地区の表の更新が要るか見る（開かれたことが合図。12-03）
      const rr = regionKnown(r) ? r : geo; // 決まらないときは東京中部（13-2）。判定は geodecide.js（12-06 に決め方を改めた）
      return send(res, 200, { r: rr || null, name: rr ? regionName(rr) : null, guessed: !!geo });
    }
    if (req.method === "GET" && url.pathname === "/api/visit-info") { // サイトを開いた通知（さくらの visit.php）だけが聞く：会社名と地区。合言葉（data/visit_key.txt）がなければ答えない（12-03）
      let key = ""; try { key = fs.readFileSync(path.join(DATA_DIR, "visit_key.txt"), "utf8").trim(); } catch { /* なければ誰にも答えない */ }
      const got = String(req.headers["x-visit-key"] || "");
      if (key.length < 32 || got.length !== key.length || !crypto.timingSafeEqual(Buffer.from(got.padEnd(key.length)).subarray(0, key.length), Buffer.from(key))) return send(res, 404, { error: "not_found" });
      const clip2 = (v) => String(v ?? "").slice(0, 32).replace(/[^\w.-]/g, "");
      const r = clip2(url.searchParams.get("r")), k = clip2(url.searchParams.get("k")), gd = await decide(await clientIp(String(url.searchParams.get("ip") || "").slice(0, 45))), geo = gd.id;
      return send(res, 200, { rName: regionName(r), geo, geoName: geo ? regionName(geo) : null, geoHow: gd.how, geoVotes: gd.votes || "", org: gd.org || "", cc: gd.cc || "", company: k ? (await masterNames([k])).get(k) || "" : "", companyChecked: k ? masterChecked(k) : false }); // companyChecked＝マスターに照会できた（false なら会社名が空でも「k不明」とは言えない。12-06）
    }
    if (req.method === "GET" && url.pathname === "/api/land") return await handleLand(req, res, url);
    if (req.method === "GET" && url.pathname === "/api/around") return await handleAround(req, res, url);
    if (req.method === "GET" && url.pathname === "/api/svmeta") { // 道から見る：ピンに一番近い撮影地点（Street View のメタデータ。無料・回数の制限なし）。景色をピンへ向けるのに使う
      const lat = +url.searchParams.get("lat"), lng = +url.searchParams.get("lng");
      if (!isFinite(lat) || !isFinite(lng)) return send(res, 400, { error: "bad_location" });
      try {
        const key = fs.readFileSync(MAP_KEY_FILE, "utf8").trim();
        const r = await fetch(`https://maps.googleapis.com/maps/api/streetview/metadata?location=${lat.toFixed(6)},${lng.toFixed(6)}&radius=80&source=outdoor&key=${encodeURIComponent(key)}`, { headers: { Referer: "https://taskboard.asuscomm.com/RealEstate_app/docs/" }, signal: AbortSignal.timeout(5000) });
        const j = await r.json();
        return send(res, 200, j.status === "OK" ? { pano: j.pano_id, lat: j.location.lat, lng: j.location.lng } : { none: j.status || "?" });
      } catch (e) { return send(res, 200, { none: "error" }); }
    }
    if (req.method === "GET" && url.pathname === "/api/mapkey") { let key = ""; try { key = fs.readFileSync(MAP_KEY_FILE, "utf8").trim(); } catch { /* なければ「道から見る」を出さない */ } return send(res, 200, { key }); }
    if (req.method === "GET" && url.pathname === "/api/public-stats") return send(res, 200, publicStats(adminCtx));
    if (await adminHandler(req, res, url, adminCtx)) return;
    return send(res, 404, { error: "not_found" });
  } catch (e) {
    console.error("unhandled:", e.message);
    return send(res, 500, { error: "server" });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`api listening :${PORT} model=${MODEL} key=${client ? "set" : "missing"} cap=$${limits().dailyCap}/day inflight=${limits().maxInflight} users=${limits().maxUsers} daily=${limits().dailySessions} land=${land.hasKey ? "api" : "sample"}`);
});
