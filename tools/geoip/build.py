# IP アドレス → 地区ID の表を作る（サンプルHP・広告ページで ?r= がないときに使う。12-02）
# 材料：GeoLite2 City（MaxMind、CC BY-SA 4.0＋EULA：出典の表示、新しい版が出たら30日以内に古い版を捨てる）。
# 配布元 https://github.com/sapics/ip-location-db の Releases の latest から geolite2-city-ipv4.csv.gz・-ipv6.csv.gz を
# data/geoip/ に置く（同じ Releases の checksum で照合する。npm/jsDelivr の版は不正確なので使わない）。
# 12-03：DB-IP の無料版は国内 IPv4 の約8割を東京にしていたので替えた。県が不明の範囲は表に入れない（呼ぶ側の初期値になる）。
# 地点（緯度経度）は国土地理院の住所変換で市区町村コードにし、core/regions/逆引き.csv で地区IDへ。
# 出力：data/geoip/jp.json（Git外）。地点ごとの変換は data/geoip/points.json に残し、作り直しで使い回す。
# 使い方：python3 tools/geoip/build.py   （初回は地点の数×0.4秒かかる）
import csv, gzip, json, os, time, urllib.request, ipaddress

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
D = os.path.join(ROOT, "data", "geoip")
SRCS = [os.path.join(D, f"geolite2-city-ipv{v}.csv.gz") for v in (4, 6)]
PTS = os.path.join(D, "points.json")
OUT = os.environ.get("GEOIP_OUT") or os.path.join(D, "jp.json")  # 確かめてから入れ替えるときは別の場所へ出す

rev = {}
with open(os.path.join(ROOT, "core", "regions", "逆引き.csv"), encoding="utf-8-sig") as f:
    for row in csv.DictReader(f):
        rev[row["団体コード"].zfill(5)] = row["地区ID"]
pref_first = {}
for code, rid in sorted(rev.items()):
    pref_first.setdefault(code[:2], rid)  # 都道府県の最初の地区（県庁所在地のある地区が先に来る並び）

def region_of(code):
    code = str(code).zfill(5)
    return rev.get(code) or rev.get(code[:3] + "00") or pref_first.get(code[:2])  # 政令市の区は市のコードへ

rows = []
for src in SRCS:
    with gzip.open(src, "rt", encoding="utf-8") as f:
        for c in csv.reader(f):  # 始まり,終わり,国,県,,市区町村,郵便番号,緯度,経度,時間帯
            if len(c) >= 9 and c[2] == "JP" and c[3]:  # 県が空＝不明（座標は東京の仮の点）なので入れない
                rows.append((c[0], c[1], c[7], c[8]))

pts = json.load(open(PTS, encoding="utf-8")) if os.path.exists(PTS) else {}
todo = sorted({f"{la},{lo}" for _, _, la, lo in rows} - set(pts))
for i, k in enumerate(todo):
    la, lo = k.split(",")
    try:
        u = f"https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat={la}&lon={lo}"
        j = json.load(urllib.request.urlopen(u, timeout=10))
        pts[k] = (j.get("results") or {}).get("muniCd") or ""
    except Exception:
        pts[k] = None  # 失敗は次回やり直す
    if i % 200 == 0:
        json.dump(pts, open(PTS, "w", encoding="utf-8")); print(i, "/", len(todo), flush=True)
    time.sleep(0.4)
json.dump({k: v for k, v in pts.items() if v is not None}, open(PTS, "w", encoding="utf-8"))

# 変換できなかった地点（海の上など）は、変換できた一番近い地点の市区町村にする
ok = [(float(k.split(",")[0]), float(k.split(",")[1]), v) for k, v in pts.items() if v]
def near(la, lo):
    return min(ok, key=lambda p: (p[0] - la) ** 2 + (p[1] - lo) ** 2)[2]

v4, v6, ids = [], [], []
idx = {}
for a, b, la, lo in rows:
    cd = pts.get(f"{la},{lo}") or near(float(la), float(lo))
    rid = region_of(cd)
    if not rid: continue
    if rid not in idx: idx[rid] = len(ids); ids.append(rid)
    s, e = ipaddress.ip_address(a), ipaddress.ip_address(b)
    (v4 if s.version == 4 else v6).append([f"{int(s):08x}" if s.version == 4 else f"{int(s):032x}", f"{int(e):08x}" if e.version == 4 else f"{int(e):032x}", idx[rid]])
v4.sort(); v6.sort()
json.dump({"src": "GeoLite2 City (MaxMind, https://www.maxmind.com)", "ids": ids, "v4": v4, "v6": v6}, open(OUT, "w", encoding="utf-8"), ensure_ascii=False)
print("done", len(v4), len(v6), len(ids))
