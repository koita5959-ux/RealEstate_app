// IP → 地区の判定（2段構え、12-03）。費用も外部サービスへの送信もなし（ホスト名は DNS の逆引きだけ）。
// 1段目：2つの表（GeoLite2＝jp.json、DB-IP＝db.json）の県が一致したら、その地区（東京の一致だけは、DB-IP が分からないIPを東京にするので、2段目も見てから）。
// 2段目：ホスト名に県が書いてあるプロバイダーなら、その県。0.6秒で打ち切る。
// それでも決まらないとき：GeoLite2 が県を答えていればそれ（DB-IP は分からないIPを東京にしがちなので）／DB-IP だけが東京以外を答えていればそれ。
// どれもなければ null（画面は地区名を出さず「地域」。東京と決めつけない）
import dns from "node:dns";
import net from "node:net";
import { lookup, tables } from "./geoip.js";
import { prefOfRegion, firstRegionOfPref } from "./geopref.js";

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
export async function decide(ip) {
  const t0 = performance.now(), T = tables();
  let r = { id: null, how: "決まらず" };
  if (net.isIP(String(ip || ""))) { const i = String(ip).replace(/^::ffff:(?=\d+\.)/, ""); r = decideWith(T, i) || decideWith(T, i, (await hostOf(i)) || ""); }
  return { ...r, ms: Math.round((performance.now() - t0) * 10) / 10 };
}
