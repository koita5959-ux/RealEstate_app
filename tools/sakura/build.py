# さくら（media-house.jp）へ送る画面一式を組み立てる（12-02）
# 出力：dist/sakura/realestate/{prfudosan,prkantei}/ と dist/sakura/htaccess_追記分.txt（dist/ は Git 外）
#   prfudosan/      ← pr-fudosan/site（サンプルHP）   prfudosan/pr/  ← 広告ページ
#   prfudosan/bot/  ← pr-fudosan/web（ボットの画面・お試し設定）
#   prkantei/ も同じ形（pr-kantei/site・pr-kantei/web）
# 開発（taskboard）では api がページに地区名などを差し込むが、さくらはファイルを出すだけなので、
# 発行元の表記はここで埋め、地区名はページの JS が api（/api/region）に聞いて入れる。
# api は Linux サーバーのまま。画面の "../api/" を、版ごとの絶対 URL（/v/<版>/api/）に書き換える。
# 使い方：python3 tools/sakura/build.py   → 中身を確かめてから dist/sakura/realestate/ をさくらへ送る
import base64, html, json, os, re, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "dist", "sakura")
API = "https://taskboard.asuscomm.com/RealEstate_app/v/{ver}/api/"
PROD = "https://media-house.jp/{dir}/"
SKIP_WEB = {"replay.html", "1_select_category.html", "README.md"}  # 開発用（公開しない）
TEXT = (".html", ".js", ".css", ".json", ".csv", ".txt", ".svg")

VERS = [
    # 版, さくらのフォルダ, サンプルHPの開発URL（パス）, 鑑定か
    ("pr-fudosan", "prfudosan", "sample", False),
    ("pr-kantei", "prkantei", "sample-kantei", True),
]

import csv
with open(os.path.join(ROOT, "core", "regions", "地区一覧.csv"), encoding="utf-8-sig") as f:
    REGIONS_JSON = json.dumps({r["地区ID"]: r["代表の市"] for r in csv.DictReader(f)}, ensure_ascii=False)
conf = json.load(open(os.path.join(ROOT, "pr-fudosan", "site", "site.json"), encoding="utf-8"))
esc = lambda s: html.escape(str(s), quote=True)


def mail_img(mail, href, color="#ffffff", weight=700):  # core/server/sample.js の mailImg と同じ（メールを画像にして問い合わせへ）
    fs = 16
    w = -(-len(mail) * fs * 6 // 10)
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{fs + 6}" viewBox="0 0 {w} {fs + 6}">'
           f'<text x="0" y="{(fs + 6) / 2:g}" dominant-baseline="central" font-family="Noto Sans JP,Hiragino Sans,Yu Gothic,Meiryo,sans-serif" '
           f'font-size="{fs}" font-weight="{weight}" fill="{color}" textLength="{w}" lengthAdjust="spacingAndGlyphs">{esc(mail)}</text></svg>')
    b = base64.b64encode(svg.encode("utf-8")).decode()
    return f'<a class="mail-img" href="{esc(href)}" title="お問い合わせへ"><img alt="お問い合わせ用メールアドレス" src="data:image/svg+xml;base64,{b}"></a>'


DEV = esc(conf.get("developer") or "開発元（準備中）")


def info_top(kantei):  # サンプルHPのフッター（色はフッターの文字と同じ）
    color = "#d9e4dd" if kantei else "#dce7ec"
    return "　".join(x for x in [conf.get("tel") and esc("Tel." + conf["tel"]), conf.get("address") and esc(conf["address"]),
                                conf.get("mail") and f'<span class="mail-line">Mail: {mail_img(conf["mail"], "#contact", color, 400)}</span>'] if x)


INFO_PR = "<br>".join(x for x in [conf.get("tel") and esc("Tel." + conf["tel"]), conf.get("address") and esc(conf["address"]),
                                  conf.get("mail") and f'<span class="mail-line">Mail: {mail_img(conf["mail"], "../#contact")}</span>'] if x)


def region_script(api, page):  # 地区名を入れ、リンクに ?r= を付ける。終わるまで枠づくりを待たせる（RE_REGION_READY）
    return """<script>
// 本番（さくら）：?r= の地区名を api に聞いて入れる。?r= がなければ見た人の地域（IP から推定）。api が止まっていても4秒で先へ進む
window.RE_REGION_READY = new Promise(function (ok) {
  var q = new URLSearchParams(location.search), done = false;
  var fin = function (j) {
    if (done) return; done = true;
    var r = j && j.r, name = j && j.name;
    var apply = function () {
      if (name) {
        document.querySelectorAll("[data-re-region]").forEach(function (e) { e.textContent = name; });
        document.querySelectorAll("[data-region-line],[data-re-region-in]").forEach(function (e) { e.hidden = false; });
        document.title = document.title.replace(/^地域/, name);
      }
      if (r) {
        if (!q.get("r")) { q.set("r", r); try { history.replaceState(null, "", location.pathname + "?" + q.toString() + location.hash); } catch (e) {} }
        document.querySelectorAll("a[href]").forEach(function (a) {
          var m = /^(pr\\/|\\.\\.\\/)(#.*)?$/.exec(a.getAttribute("href"));
          if (!m) return;
          var p = new URLSearchParams({ r: r });  // 送り先の印 k・by も次のページへ引き継ぐ（記録に残すため）
          ["k", "by"].forEach(function (n) { if (q.get(n)) p.set(n, q.get(n)); });
          a.setAttribute("href", m[1] + "?" + p.toString() + (m[2] || ""));
        });
      }
      ok();
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply); else apply();
  };
  var REG = %s; // 地区ID → 地区名（core/regions/地区一覧.csv）。?r= があれば api を待たずに入れる（api は開いた記録だけ）
  if (REG[q.get("r")]) fin({ r: q.get("r"), name: REG[q.get("r")] });
  fetch("%s" + "region?" + new URLSearchParams({ r: q.get("r") || "", k: q.get("k") || "", by: q.get("by") || "", page: "%s" }), { cache: "no-store" })
    .then(function (x) { return x.json(); }).then(fin, function () { fin(null); });
  setTimeout(function () { fin(null); }, 4000);
});
</script>
""" % (REGIONS_JSON, api, page)


# サイトを開いた通知（12-03）：開くたびに visit.php へ。トップページだけ。失敗しても画面には影響しない。wd＝自動操作中のブラウザか（12-06）
VISIT_JS = """<script>
(function () {
  var url = location.href, ref = document.referrer;
  function send() {
    try {
      var n = (performance.getEntriesByType("navigation")[0] || {}), c = navigator.connection || {};
      fetch("visit.php", { method: "POST", keepalive: true, body: JSON.stringify({
        url: url, ref: ref, nav: n.type || "", screen: screen.width + "x" + screen.height, win: innerWidth + "x" + innerHeight,
        dpr: String(devicePixelRatio || ""), orient: (screen.orientation && screen.orientation.type) || "",
        touch: navigator.maxTouchPoints > 0 ? "あり" : "なし", wd: String(!!navigator.webdriver), tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
        net: c.effectiveType ? c.effectiveType + (c.downlink ? "（約" + c.downlink + "Mbps）" : "") : "" }) }).catch(function () {});
    } catch (e) {}
  }
  if (document.prerendering) document.addEventListener("prerenderingchange", send, { once: true }); else send();
})();
</script>
"""


def site_page(src, api, page, pr):
    s = open(src, encoding="utf-8").read()
    s = s.replace("{{DEVELOPER}}", DEV).replace("{{DEVELOPER_INFO}}", INFO_PR if pr else info_top("kantei" in page))
    s = s.replace("{{PR_URL}}", "pr/").replace("{{SAMPLE_URL}}", "../#bot").replace("{{CONTACT_URL}}", "../#contact")
    # 地区名：見出しの行は地区が分かるまで隠す。会社概要の「地域内」も同じ。<title>・<meta> は「地域」で置き、JS が直す
    s = re.sub(r'(<[a-z]+ class="[^"]*" data-region-line)>\{\{REGION\}\}', r'\1 hidden><span data-re-region>地域</span>', s)
    s = s.replace("<td>{{REGION}}内（サンプルのため架空）</td>", '<td><span data-re-region-in hidden><span data-re-region>地域</span>内</span>（サンプルのため架空）</td>')
    s = re.sub(r"(<title>[^<]*|<meta [^>]*)\{\{REGION\}\}", r"\1地域", s)
    s = s.replace("{{REGION}}", "<span data-re-region>地域</span>")
    s = s.replace("</head>", "<style>[data-region-line][hidden],[data-re-region-in][hidden]{display:none!important}</style>\n</head>", 1)  # 地区が決まらないときに見出しの「地域ほか」を出さない
    s = s.replace("</head>", ("" if pr else VISIT_JS) + region_script(api, page) + "</head>", 1)  # 通知は地区の ?r= が付く前の URL を控えるので先に置く
    return s


def rewrite(s, ver, d, sample, kantei):
    api = API.format(ver=ver)
    s = s.replace('"../api/', '"' + api).replace("`../api/", "`" + api).replace("'../api/", "'" + api)
    s = s.replace('{ type:"application/json" })', '{ type:"text/plain" })')  # sendBeacon は別のサイトへ JSON 型で送れない（ブラウザが止める）。中身は同じ JSON、api は型を見ない
    s = s.replace("../" + ver + "/", "bot/")  # サンプルHP → ボットの画面
    s = s.replace('new URL("../%s/"' % sample, 'new URL("../"')  # ボットの画面 → サンプルHP
    if kantei: s = s.replace('new URL("../sample/"', 'new URL("../"')
    for dev_s, prod_d in (("sample-kantei", "prkantei"), ("sample", "prfudosan")):  # サンプルHPの URL（読み取り済みの中身を使う判定）
        s = s.replace("https://taskboard.asuscomm.com/RealEstate_app/%s/" % dev_s, PROD.format(dir=prod_d))
        s = s.replace(r"RealEstate_app\/%s\/" % dev_s, r"media-house\.jp\/%s\/" % prod_d)
    return s


if os.path.exists(OUT): shutil.rmtree(OUT)
for ver, d, sample, kantei in VERS:
    base = os.path.join(OUT, "realestate", d)
    shutil.copytree(os.path.join(ROOT, ver, "site"), base, ignore=shutil.ignore_patterns("README.md", "site.json"))
    shutil.copytree(os.path.join(ROOT, ver, "web"), os.path.join(base, "bot"), ignore=shutil.ignore_patterns(*SKIP_WEB))
    api = API.format(ver=ver)
    for p, pr in ((os.path.join(base, "index.html"), False), (os.path.join(base, "pr", "index.html"), True)):
        s = site_page(p, api, ("prod-" + ("kantei" if kantei else "fudosan")) + ("-pr" if pr else ""), pr)
        open(p, "w", encoding="utf-8").write(s)  # 読んでから書く（先に開くと空になる）
    for dp, _, fs in os.walk(base):
        for f in fs:
            if f.endswith(TEXT):
                p = os.path.join(dp, f)
                s = open(p, encoding="utf-8").read()
                t = rewrite(s, ver, d, sample, kantei)
                if t != s: open(p, "w", encoding="utf-8").write(t)

for _, d, _, _ in VERS:  # 開いた通知（PHP はグループ書き込み可だとさくらが動かさないので 644）
    p = os.path.join(OUT, "realestate", d, "visit.php")
    shutil.copyfile(os.path.join(ROOT, "tools", "sakura", "visit.php"), p); os.chmod(p, 0o644)

# 写真は元から WebP・表示の大きさ（見出し幅1600、ほか幅720）・下のほうは遅延読み込み（12-02。開発と同じものを送る）
# realestate/ の中のキャッシュ：さくらの既定（CSS・JS を1週間）をやめ、10分にする（1回ごとの確かめが遅いため）
open(os.path.join(OUT, "realestate", ".htaccess"), "w", encoding="utf-8").write("""# AIボット（不動産・鑑定）の画面：10分はそのまま使い、そのあと新しい版か確かめる（tools/sakura/build.py が作る）
AddDefaultCharset UTF-8
<IfModule mod_expires.c>
    ExpiresActive Off
</IfModule>
<IfModule mod_headers.c>
    Header set Cache-Control "max-age=600"
</IfModule>
""")
open(os.path.join(OUT, "htaccess_追記分.txt"), "w", encoding="utf-8").write("""# AIボット（不動産・鑑定）：URL はそのまま、中身は realestate/ から出す
# media-house.jp の一番上の .htaccess の「# BEGIN WordPress」より上に置く（足す前に控えを取る）
RewriteEngine On
RewriteRule ^(prfudosan|prkantei)$ /$1/ [R=301,L]
RewriteRule ^(prfudosan|prkantei)/(.*)$ realestate/$1/$2 [L]
""")
# 残っていたら困るもの（開発の URL・差し込みの印）を数える
left = 0
for dp, _, fs in os.walk(OUT):
    for f in fs:
        if f.endswith(TEXT):
            s = open(os.path.join(dp, f), encoding="utf-8").read()
            for pat in ("{{", "../api/", "../pr-fudosan/", "../pr-kantei/", "../sample", "RealEstate_app/sample", r"RealEstate_app\/sample"):
                n = s.count(pat)
                if n: left += n; print("残り", pat, n, os.path.relpath(os.path.join(dp, f), OUT))
print("done", OUT, "残り", left)
