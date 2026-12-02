// 4画面共通のヘッダー（ページタイトル＋他の画面へのボタン）と、画面の行き来。
// 使い方：各画面に <header id="appbar" data-current="user|admin|report|dev" data-title="タイトル"> を置き、直後でこのファイルを読み込む。
// 色の約束：青＝利用者の視点の画面／赤＝開発者の視点の画面。「利用状況」は、メイン画面にセッション（体験の記録）がなければグレー。
// 再表示の窓が by=replay を覚えさせていた（11-25 の不具合）：残っていたら消す
try { if (!/[?&]by=/.test(location.search) && localStorage.getItem("reBy") === "replay") localStorage.removeItem("reBy"); } catch (e) {}
(function () {
  // 丸数字（何往復目か）は、どの画面でも赤。文の中に書いた丸数字も、出たそばから赤くする
  const CN = /[①-⑳]/;
  const st = document.createElement("style"); st.textContent = ".cnum{color:#c0392b}"; document.head.appendChild(st);
  const paint = root => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n =>
      CN.test(n.data) && !n.parentElement.closest("script,style,textarea,input,option,title,.cnum,.num,.qnum") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
    const list = []; while (w.nextNode()) list.push(w.currentNode);
    for (const n of list) {
      const f = document.createDocumentFragment();
      n.data.split(/([①-⑳])/).forEach(t => { if (!t) return; if (CN.test(t)) { const s = document.createElement("span"); s.className = "cnum"; s.textContent = t; f.appendChild(s); } else f.appendChild(document.createTextNode(t)); });
      n.replaceWith(f);
    }
  };
  const start = () => { paint(document.body); new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => n.nodeType === 1 ? paint(n) : n.nodeType === 3 && n.parentElement && paint(n.parentElement)))).observe(document.body, { childList:true, subtree:true }); };
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
  // 鑑定PR版の保存場所は、開発版・不動産PR版と分ける（同じブラウザでプロトタイプの管理画面に読み込んだ店が、セールス版に出ないように）。
  // このブラウザの保存（localStorage）の re… の名前に「sales:」を付け、画面どうしの合図（storage）もその名前で受ける
  (function () {
    const P = "kantei:", S = Storage.prototype, ls = window.localStorage, g = S.getItem, st = S.setItem, rm = S.removeItem;
    const k = (s, key) => s === ls && /^re/.test(String(key)) ? P + key : key;
    S.getItem = function (key) { return g.call(this, k(this, key)); };
    S.setItem = function (key, v) { return st.call(this, k(this, key), v); };
    S.removeItem = function (key) { return rm.call(this, k(this, key)); };
    const add = window.addEventListener;
    window.addEventListener = function (type, fn, opt) {
      if (type !== "storage") return add.call(this, type, fn, opt);
      return add.call(this, type, e => { if (e.key !== null && !String(e.key).startsWith(P)) return; fn({ key:e.key === null ? null : e.key.slice(P.length), newValue:e.newValue, oldValue:e.oldValue, storageArea:e.storageArea }); }, opt);
    };
  })();
  const BASE = new URL("../", document.currentScript.src).href; // …/<版>/
  // サンプルHPの枠の中（?embed=1）：ヘッダーと試験用の欄を隠す。?site=bot＝このブラウザの設定を使わず、サンプルHP「AIボット不動産」の初期状態で動かす
  const QS = new URLSearchParams(location.search);
  window.RE_EMBED = QS.get("embed") === "1";
  window.RE_K = (QS.get("k") || "").replace(/[^\w-]/g, "").slice(0, 32); // 送り先の印（?k=）。覚えず、記録に付けるだけ
  // 再表示の窓（replay.html）の中（?replay=sid）：記録を読んで戻す。ほかの窓の書き換えで読み直さない（storage の合図を受けない）。11-25 ユーザー：再表示はメイン画面と管理画面を1つの窓で
  window.RE_REPLAY = QS.get("replay") || "";
  if (window.RE_REPLAY) {
    const add = window.addEventListener.bind(window);
    window.addEventListener = (t, f, o) => t === "storage" ? undefined : add(t, f, o);
    const tell = () => { try { parent.postMessage({ type:"re-replayed", sid:window.RE_REPLAY }, "*"); } catch (e) {} };
    if (/_main\.html$/.test(location.pathname)) add("load", () => {
      const key = "reReplayDone_" + window.RE_REPLAY;
      if (sessionStorage.getItem(key)) { setTimeout(tell, 1500); return; } // 設定を書き戻して読み直した後（戻すのは survey.js が続ける）
      sessionStorage.setItem(key, "1");
      fetch(new URL("../api/admin/session?sid=" + encodeURIComponent(window.RE_REPLAY), BASE), { cache:"no-store" }).then(r => r.ok ? r.json() : Promise.reject(r.status))
        .then(d => { restoreSession(d); setTimeout(tell, 800); })
        .catch(e => { try { parent.postMessage({ type:"re-replay-failed", sid:window.RE_REPLAY, message:String(e) }, "*"); } catch (x) {} });
    });
  }
  window.RE_SITE_BOT = QS.get("site") === "bot" || QS.get("site") === "kantei";
  window.RE_KANTEI = true; // 鑑定PR版（/pr-kantei/）：保存がないときの初期値は鑑定事務所（11-25）
  window.RE_SITE_KANTEI = QS.get("site") === "kantei"; // 鑑定士版のサンプルHP「AIボット鑑定」の枠（11-24）
  window.RE_AREA = QS.get("area") || "";
  // 対象地域（店の対応している地域）：店が直した欄 → HPの読み → ?area= の順
  window.reTargetArea = () => { try { const k = typeof shopKnow === "function" ? shopKnow().own.area : null, h = typeof shopHP === "function" ? shopHP().area : ""; return String((k ?? h) || window.RE_AREA || "").trim(); } catch (e) { return window.RE_AREA || ""; } };
  if (window.RE_EMBED) document.addEventListener("DOMContentLoaded", () => { // サンプルHPの枠：上の帯の右に「表示中：TYPE…」、市区町村の見出しの横に対象地域（ユーザー 11-19）
    const now = QS.get("now"), log = document.querySelector(".logline");
    if (now && log) { log.style.display = "flex"; log.style.gap = "8px"; const s = document.createElement("span"); s.textContent = now; s.style.cssText = "margin-left:auto;white-space:nowrap;background:#fff7c2;padding:0 6px;border-radius:4px"; log.append(s); }
    const h2 = document.querySelector("#step0 h2"), a = window.reTargetArea();
    if (h2 && a) h2.insertAdjacentHTML("beforeend", `<span style="font-size:13px;font-weight:normal;color:#b3261e;margin-left:8px">対象地域：${a.replace(/[<>&]/g, "")}</span>`);
  });
  window.RE_TRIAL = /_try.html$/.test(location.pathname); // お試し設定は別ファイル（*_try.html）。受注先向けに開発用の管理画面（*_admin.html）を直しても、こちらに漏れない
  if (window.RE_EMBED) { // 枠の中のスクロール（会話の行へ送るなど）は、枠の中だけで行う。サンプルHPのページ全体を動かさない（開いたときにトップから見えるように）
    Element.prototype.scrollIntoView = function (o) {
      const block = o && typeof o === "object" ? o.block || "start" : (o === false ? "end" : "start");
      for (let p = this.parentElement; p; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (!/(auto|scroll)/.test(cs.overflowY) || p.scrollHeight <= p.clientHeight) continue;
        const r = this.getBoundingClientRect(), pr = p.getBoundingClientRect(), top = r.top - pr.top + p.scrollTop;
        p.scrollTo({ top: block === "center" ? top - (p.clientHeight - r.height) / 2 : block === "end" ? top - p.clientHeight + r.height : top, behavior: o && o.behavior === "smooth" ? "smooth" : "auto" });
        return;
      }
      const r = this.getBoundingClientRect(); // 箱の中でなければ、枠の中のページで送る（window.scrollTo は親に伝わらない）
      window.scrollTo({ top: window.scrollY + (block === "center" ? r.top - (window.innerHeight - r.height) / 2 : r.top) });
    };
  }
  if (window.RE_EMBED) { const s = document.createElement("style"); s.textContent = ".appbar{display:none!important}details.trace,.trig{display:none!important}"; document.head.appendChild(s); }
  // サンプルHPの右の相談欄（狭い枠）：上＝注記1行（動かない）、中＝地図ごと会話をスクロール、下＝問い合わせボタン（動かない）（ユーザー 11-30）
  if (window.RE_EMBED) {
    const s = document.createElement("style");
    s.textContent = "html.dock body{background:#fff}html.dock .logline{display:block!important;font-size:10px!important;line-height:1.5;padding:4px 12px!important;white-space:normal!important;overflow:visible!important;color:#8a97a3!important;background:#fff;border-bottom:0!important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}html.dock .logline span{display:none}"
      + "html.dock .wrap{display:block!important;overflow-y:auto;flex:1;min-height:0}html.dock #map{height:min(40vh,300px)!important}html.dock .wrap,html.dock aside{scrollbar-width:none}html.dock .wrap::-webkit-scrollbar,html.dock aside::-webkit-scrollbar{display:none}html.dock aside{padding-top:2px!important}html.dock #step0 h2,html.dock #step1 h2{margin-top:8px}html.dock aside button,html.dock .row.survey .sgroup button,html.dock aside button.small{padding:1px 6px!important;line-height:1.45;margin:4px 4px 0 0}html.dock aside button.inq{padding:8px 12px!important}html.dock aside button.primary{padding:6px 12px!important}html.dock aside button.primary{padding:6px 12px;margin-top:8px}html.dock aside input[type=text],html.dock aside input[type=number],html.dock aside input[type=email],html.dock aside input[type=tel],html.dock aside select{padding:5px 8px!important}html.dock aside textarea{padding:6px 8px}html.dock .textline{flex-direction:column;align-items:stretch}html.dock .textline textarea{flex:1;min-height:calc(3em + 14px);line-height:1.5}html.dock .textline button{width:100%;margin:6px 0 0!important;padding:6px 12px!important;flex:none}html.dock .t1row .t1b.mail,html.dock .t1row .t1b.final{display:block;width:100%;margin:8px 0 0!important;padding:6px 0!important;font-size:12px!important;white-space:nowrap;text-align:center}html.dock .svbox{overflow:hidden}html.dock .svbox iframe{width:142.86%!important;height:142.86%!important;transform:scale(.7);transform-origin:0 0}html.dock .svmini{width:100px!important;height:80px!important;left:6px!important;bottom:26px!important}html.dock .svminix{left:96px!important;bottom:96px!important}html.dock .svnote{font-size:7px!important;line-height:1.45;padding:3px 5px!important;max-width:40%!important;top:44px!important}html.dock #dockFoot button.inq{font-size:12px!important;padding:6px 0!important;white-space:nowrap;margin:0!important;box-shadow:0 2px 6px rgba(29,111,184,.25)!important}html.dock #dockFoot .hint{font-size:11px;margin:3px 0 0}html.dock #dockFoot{padding:6px 10px 8px!important}html.dock .viewbar button{font-size:11.5px!important;padding:3px 8px!important}html.dock .leaflet-control-zoom a{width:24px!important;height:24px!important;line-height:24px!important;font-size:15px!important}html.dock #step0 h2 span{display:block;margin:3px 0 0!important;font-size:12px!important;line-height:1.5}html.dock aside{overflow:visible!important;border:0!important;padding-bottom:16px!important}"
      + "#dockFoot{flex:none;display:none}#dockFoot:not(:empty){display:block;padding:6px 12px 10px;background:#fff;border-top:1px solid #d9e2ec;box-shadow:0 -4px 10px rgba(0,0,0,.06)}#dockFoot:has(#inq:empty){display:none}#dockFoot #inq{border:0;margin:0}#dockFoot button{width:100%;margin:0}";
    document.head.appendChild(s);
    const fit = () => document.documentElement.classList.toggle("dock", innerWidth <= 820);
    fit(); addEventListener("resize", fit);
    document.addEventListener("DOMContentLoaded", () => {
      const foot = document.createElement("div"); foot.id = "dockFoot"; document.body.appendChild(foot);
      const move = () => { // 問い合わせの帯（#inq）は描き直しのたびに作られるので、そのつど下へ移す
        const q = [...document.querySelectorAll("#inq")].filter(x => x.parentElement !== foot);
        const b0 = foot.querySelector("button.inq"); if (b0 && b0.textContent !== "このままの内容でメール問合わせをする") b0.textContent = "このままの内容でメール問合わせをする";
        if (!q.length) return;
        foot.innerHTML = ""; foot.appendChild(q[q.length - 1]); q.slice(0, -1).forEach(x => x.remove());
        const b = foot.querySelector("button.inq"); if (b) b.textContent = "このままの内容でメール問合わせをする"; // 枠の中は1行に収まる短い文言に（ユーザー 11-30）
      };
      new MutationObserver(move).observe(document.querySelector(".wrap") || document.body, { childList:true, subtree:true });
      new MutationObserver(move).observe(foot, { childList:true, subtree:true }); // 移したあとに中身が描き直されても短い文言に
      move();
    });
  }
  // タイプ：画面のファイル名の頭（1_select_／2_talk_／3_ai_）。開発利用状況など頭のない画面は AI型へ
  const TYPE = (location.pathname.match(/\/(\d_[a-z]+_)[a-z]+\.html$/) || [, "3_ai_"])[1];
  // 体験の記録（このブラウザ）はタイプごとに分ける。AI型は前からの名前のまま
  const SKEY = TYPE === "3_ai_" ? "reSession" : "reSession_" + TYPE.replace(/_$/, "");

  // 窓の名前：版（dev・dev-old・sales）とタイプ（1_select_ など）を頭に付ける。開発利用状況は全版共通なのでそのまま
  const VER = (BASE.match(/\/([^/]+)\/$/) || [, "dev"])[1];
  const winName = (name, url) => name === "reDevWin" ? name : VER + ":" + ((String(url).match(/(\d_[a-z]+_)[a-z]+\.html/) || [, TYPE])[1]) + name;
  // 画面の行き来：すでに開いている画面は、開き直さずに前へ出す（内容・書きかけの下書きを消さない）。なければ新しく開く
  window.goScreen = function (url, name, ev) {
    name = winName(name, url); // 版とタイプごとに窓を分ける（別の版・別のタイプの同じ画面を前に出さない。11-25）
    if (ev && (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button)) return true; // Ctrl/Shift＋クリック・中ボタンは、ブラウザ標準（別タブ・別ウインドウ）に任せる
    const abs = new URL(url, location.href).href;
    try {
      const w = window.open("", name);
      if (!w) return false;
      if (w.location.href === "about:blank") w.location.href = abs; // 新しく開いたときだけ読み込む
      w.focus();
    } catch (e) { window.open(abs, name); }
    return false;
  };

  const SCREENS = {
    user:   { label: "メイン画面へ", url: TYPE + "main.html",   name: "reUser",     cls: "btn-user" },
    admin:  { label: "管理画面へ",   url: TYPE + "try.html",    name: "reTryWin",   cls: "btn-dev" }, // セールス版の管理画面はお試し設定（*_try.html。*_admin.html はない。11-25）
    report: { label: "利用状況",     url: TYPE + "report.html", name: "reReport",   cls: "btn-user", needsSession: true, not: "1_select_" }, // タイプ1の利用状況はまだない
    dev:    { label: "開発利用状況", url: "../api/admin/",     name: "reDevWin",   cls: "btn-dev" },
    cat:    { label: "分類の表",     url: "1_select_category.html", name: "reCatWin", cls: "btn-dev", only: "1_select_" }, // タイプ1だけ（③の見出しの当て方、閲覧のみ）
  };
  const ORDER = ["user", "admin", "cat", "report", "dev"];

  const css = document.createElement("style");
  css.textContent = `
  input::placeholder, textarea::placeholder { color:#b3bcc6; opacity:1; }
  .appbar { position:sticky; top:0; z-index:1000; display:flex; align-items:center; gap:6px 14px; flex-wrap:wrap; padding:8px 16px; background:#fff; border-bottom:1px solid #d9e2ec; box-shadow:0 1px 3px rgba(0,0,0,.05); font-family:system-ui,"Hiragino Sans","Yu Gothic","Noto Sans JP",sans-serif; }
  .appbar h1 { font-size:17px; margin:0; font-weight:600; color:#1f2933; }
  .appbar .appextra { font-size:12px; color:#52606d; display:flex; align-items:center; gap:10px; }
  .appbar .appextra label { margin:0; font-size:12px; display:inline-flex; align-items:center; gap:4px; }
  .gonav { display:flex; gap:6px; flex-wrap:nowrap; white-space:nowrap; margin-left:auto; }
  .gonav a { display:inline-block; font:inherit; font-size:12px; line-height:1.4; padding:5px 11px; border-radius:6px; color:#fff; text-decoration:none; }
  .gonav a.btn-user { background:#1d6fb8; }
  .gonav a.btn-dev { background:#c0392b; }
  .gonav a.off { background:#c3c9d0; color:#fff; cursor:not-allowed; }
  `;
  document.head.appendChild(css);

  const hasSession = () => { try { return !!localStorage.getItem(SKEY); } catch (e) { return false; } };
  const bar = document.getElementById("appbar");
  const current = bar.dataset.current;
  if (!window.RE_EMBED) window.name = winName(window.RE_TRIAL ? "reTryWin" : SCREENS[current].name, location.pathname); // 枠の中は名前を付けない（管理画面の「メイン画面へ」が枠を乗っ取らないように）。 他の画面から「ここへ」と呼ばれたとき、同じ画面を見つけられるように名前を付ける
  // 開いている「利用状況」の窓へ合図を送る通路（再表示・体験中の表示への切り替え）。同じブラウザの、同じアドレスの画面どうしで届く
  const channel = "BroadcastChannel" in window ? new BroadcastChannel("reReport") : null;

  const h1 = document.createElement("h1"); h1.textContent = bar.dataset.title || "";
  const nav = document.createElement("nav"); nav.className = "gonav"; nav.setAttribute("aria-label", "画面の移動");
  bar.classList.add("appbar");
  bar.prepend(h1);
  bar.appendChild(nav);

  const Shell = (window.Shell = {
    skey: SKEY, type: TYPE,
    channel,
    beforeGo: null, // 画面ごとに差し込める：(key) => false で移動を止める（管理画面の「未確定の下書き」の確認など）
    go(key, ev) {
      const s = SCREENS[key];
      if (s.needsSession && !hasSession()) return false; // グレーのときは何もしない
      if (ev && (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button)) return true;
      if (Shell.beforeGo && Shell.beforeGo(key) === false) return false;
      if (key === "report" && channel) channel.postMessage({ type: "live" }); // ヘッダーの「利用状況」は、体験中の表示を見に行くボタン
      return window.goScreen(BASE + s.url, s.name, ev);
    },
    refresh() { // セッションの有無で、「利用状況」のグレー表示を切り替える
      nav.innerHTML = "";
      for (const key of ORDER) {
        if (window.RE_TRIAL && key !== "report") continue; // お試し設定：利用状況（タイプ2・3）だけ
        if (key === current || (SCREENS[key].only && SCREENS[key].only !== TYPE) || SCREENS[key].not === TYPE) continue;
        const s = SCREENS[key], off = s.needsSession && !hasSession();
        const a = document.createElement("a");
        a.className = s.cls + (off ? " off" : "");
        a.href = BASE + s.url; a.textContent = s.label;
        if (off) { a.title = "まだ体験の記録がありません（メイン画面を開くと使えます）"; a.setAttribute("aria-disabled", "true"); }
        if (window.RE_TRIAL) { a.textContent = "利用状況を見る"; a.target = "_blank"; a.rel = "noopener"; a.className = "btn-user" + (off ? " off" : ""); a.onclick = e => { if (off) { e.preventDefault(); return false; } }; }
        else a.onclick = e => Shell.go(key, e);
        nav.appendChild(a);
      }
      if (current === "admin") { // この設定のボットを、サンプルHPの枠で試す（新しいタブ・ボットの位置へ）
        let r = ""; try { r = localStorage.getItem("reSampleR") || ""; } catch (e) {}
        const a = document.createElement("a");
        a.className = "btn-user"; a.textContent = window.RE_TRIAL ? "この設定でサンプルHPを試す ›" : "サンプルHPで試す"; a.target = "_blank"; a.rel = "noopener";
        a.href = new URL("../sample-kantei/", BASE).href + "?" + (r ? "r=" + encodeURIComponent(r) + "&" : "") + "type=" + TYPE[0] + "&mine=1" + (window.RE_K ? "&k=" + encodeURIComponent(window.RE_K) : "") + "#bot";
        a.onclick = e => { if (Shell.beforeTry && Shell.beforeTry() === false) { e.preventDefault(); return false; } };
        if (window.RE_TRIAL) a.classList.add("btn-try");
        nav.prepend(a);
      }
    },
  });
  Shell.refresh();
  if (window.RE_TRIAL && current === "admin") {
    const n = TYPE[0];
    h1.textContent = ({ "1":"TYPE1", "2":"TalkSession", "3":"MultiSession" }[n] || "TYPE" + n) + " お試し設定 ― 御社のHPで試す";
    document.body.classList.add("trial", "trial" + n);
    const steps = { "1":["御社のHPのURLを入れて「読み込み」", "③の選択肢（HPの業務内容から拾ったもの）を見て、直す・消す・足す（直したそばに保存されます）", "右上の「サンプルHPで試す」で、この設定のボットを動かす"],
      "2":["御社のHPのURLを入れて「読み取る」（AIが店の姿をまとめます。30秒ほど）", "読み取った内容を見て、違う所を直す・足りない所を書く（直したそばに保存されます）", "右上の「サンプルHPで試す」で、この設定のボットと話す"],
      "3":["御社のHPのURLを入れて「読み取る」（AIが店の姿をまとめます。30秒ほど）", "業態と選択肢を見て、直す・足す", "右上の「サンプルHPで試す」で、この設定のボットを動かす（書き換えはそのとき反映されます）"] }[n];
    const g = document.createElement("div"); g.className = "trial-guide";
    g.innerHTML = "<b>お試しの手順</b><ol>" + steps.map(t => "<li>" + t.replace(/[<>&]/g, "") + "</li>").join("") + "</ol><small>この画面の設定は、このブラウザの中だけに保存されます。ほかの人には見えません。</small>";
    bar.after(g);
    window.addEventListener("load", () => { // 「あなたのHP」の下に、問い合わせの届け先の欄
      const u = document.getElementById("url") || document.getElementById("hpUrl"); const at = u && (u.closest(".box") || u.closest(".top")); if (!at) return;
      const d = document.createElement("div"); d.className = "shop-mail";
      d.innerHTML = '<label><b>問い合わせの届け先</b> <input type="email" id="shopMail" placeholder="空欄なら realestate@media-house.jp に届きます"></label>'
        + '<div class="hint" id="shopMailHint"></div>';
      at.after(d);
      const i = d.querySelector("#shopMail"), h = d.querySelector("#shopMailHint");
      const show = () => { const v = i.value.trim(), ok = /^[^\s@<>,"]+@[^\s@<>,"]+\.[^\s@<>,"]+$/.test(v);
        h.textContent = !v ? "ボットからの問い合わせは、運営（株式会社メディアハウス）に届きます。HPの読み込みでメールアドレスが見つかれば、ここに入ります。"
          : ok ? "ボットからの問い合わせは、このアドレスに届きます（件名に【お試し】。運営にも同じものが届きます）。" : "メールアドレスの形になっていません（このままでは運営に届きます）。";
        h.style.color = v && !ok ? "#c0392b" : ""; };
      i.value = window.reShopMail(); show();
      i.addEventListener("input", () => { try { localStorage.setItem("reShopMail", i.value.trim()); } catch (e) {} show(); });
    });
    if (n !== "1") window.addEventListener("load", () => setTimeout(() => { // 見本サイト（遠見不動産）のURLのままなら空にして、御社のURLを入れてもらう
      for (const id of ["url", "hpUrl"]) { const u = document.getElementById(id); if (u && /\/RealEstate\/?$/.test(u.value)) { u.value = ""; u.placeholder = "https://…（御社のHPのトップのURL）"; } }
    }, 300));
    // サンプルHPの TYPE ボタンから来たとき（?url=）：そのURLを「あなたのHP」に入れて読み込む。読み込んだらURLから外す（リロードで読み直さない）
    window.addEventListener("load", () => setTimeout(() => {
      const src = QS.get("url"); if (!src) return;
      const u = document.getElementById("url") || document.getElementById("hpUrl"), b = document.getElementById("read") || document.getElementById("readBtn") || document.getElementById("hpRead");
      if (!u || !b) return;
      u.value = src; u.dispatchEvent(new Event("input"));
      const c = window.confirm; window.confirm = () => true; try { b.click(); } finally { setTimeout(() => { window.confirm = c; }, 0); }
      const q = new URLSearchParams(location.search); q.delete("url"); history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q : ""));
    }, 300));
    // URLの欄がサンプルHP（もとのHP）のままなら、色を付けて御社のURLへの変更を促す
    window.addEventListener("load", () => setTimeout(() => {
      const u = document.getElementById("url") || document.getElementById("hpUrl"); if (!u) return;
      const tip = document.createElement("div"); tip.className = "try-urltip"; tip.textContent = "いまはサンプルHP「AIボット鑑定」のURLです。御社のHPのURLに書き換えて、読み込んでください。";
      const ta = window.reTargetArea(); if (ta) tip.insertAdjacentHTML("beforeend", `<span style="margin-left:12px;color:#b3261e">対象地域：${ta.replace(/[<>&]/g, "")}</span>`); // ユーザー 11-19
      (u.closest("div.url") || u.parentElement).after(tip);
      // テキスト比較（ユーザー 11-18）：読み込んだURLと一字でも違えば黄色を消し、読み込みボタンを点灯。読み込んだURLがサンプルHPのままなら黄色
      const mark = () => { const v = u.value.trim(), on = !v || (v === done && /RealEstate_app\/sample-kantei\/?(\?.*)?$/.test(v)); u.classList.toggle("try-sample", on); tip.hidden = !on;
        const b = document.getElementById("read") || document.getElementById("readBtn") || document.getElementById("hpRead");
        if (b) b.classList.toggle("try-go", /^https?:\/\/\S+\.\S+/.test(v) && v !== done); }; // 読み込んだら消える
      let done = u.value.trim(); // 開いたときに入っているURL（読み込み済み）は点灯しない
      const rb = document.getElementById("read") || document.getElementById("readBtn") || document.getElementById("hpRead");
      if (rb) rb.addEventListener("click", () => { done = u.value.trim(); mark(); });
      for (const ev of ["input", "change", "paste", "keyup"]) u.addEventListener(ev, () => setTimeout(mark, 0)); mark(); setInterval(mark, 1000); // 読み込み後に画面が書き換えても追う
    }, 400));
    const tcss = document.createElement("style");
    tcss.textContent = `.trial .appbar{background:#eaf3fb;border-bottom-color:#b9d3ea}.trial .appbar h1{color:#174a7a}.trial .gonav{gap:10px}.trial .gonav a{font-size:14px;padding:8px 16px;border-radius:999px;font-weight:700}.trial .gonav a.btn-user{background:#fff;color:#1d6fb8;border:1px solid #1d6fb8}.trial .gonav a.off{background:#fff;color:#a9b3bd;border-color:#c3c9d0}.gonav a.btn-try,.trial .gonav a.btn-try{background:#d98c1f;color:#fff;border:0;box-shadow:0 2px 6px rgba(217,140,31,.35)}.trial .gonav a.btn-try:hover{background:#c27a12}
    .shop-mail{margin:10px 0 14px}.shop-mail label{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.shop-mail input{flex:1;min-width:240px;padding:6px 8px;font:inherit}.shop-mail .hint{font-size:12px;color:#5b6b7b;margin-top:4px}.trial-guide{margin:10px 16px 0;padding:10px 14px;background:#f4f9fd;border:1px solid #cfe0ef;border-radius:8px;font-size:13px;line-height:1.7;color:#1f2933;font-family:system-ui,"Hiragino Sans","Yu Gothic",sans-serif}
    input.try-sample{background:#fff4c2!important;border-color:#e0a800!important;box-shadow:0 0 0 3px rgba(224,168,0,.25)}.trial1 #read:not(.try-go){background:#fff!important;color:#b03a2e!important;border:1px solid #d9b3ae!important;box-shadow:none}button.try-go{background:#d98c1f!important;border-color:#d98c1f!important;color:#fff!important;font-weight:700;box-shadow:0 0 0 3px rgba(217,140,31,.3);animation:tryGo 1.4s ease-in-out infinite}@keyframes tryGo{50%{box-shadow:0 0 0 6px rgba(217,140,31,.12)}}.try-urltip{margin:6px 0 2px;color:#8a5a00;font-size:12.5px;font-weight:700}.trial-guide ol{margin:4px 0 2px;padding-left:1.4em}.trial-guide small{color:#52606d}
    .trial .noticebar,.trial .trial-dev,.trial3 aside.side,.trial3 .trial-hide{display:none!important}.trial3 .wrap,.trial3 .layout{grid-template-columns:1fr!important}`;
    document.head.appendChild(tcss);
  }
  window.addEventListener("storage", e => { if (e.key === SKEY || e.key === null) Shell.refresh(); });
})();

// 管理画面：開発利用状況の再表示で設定が戻ったら読み直す（メイン画面が reRestoreStamp を書く）
if (/_admin\.html$/.test(location.pathname)) window.addEventListener("storage", e => { if (e.key === "reRestoreStamp") location.reload(); });

// 問い合わせの届け先（お試し設定で店が入れる。ユーザー 11-27）。空ならメディアハウスへ。入れればそこへ＋メディアハウスにも届く（サーバーが決める）
window.reShopMail = () => { if (window.RE_SITE_BOT) return ""; try { return localStorage.getItem("reShopMail") || ""; } catch (e) { return ""; } };
window.reAutoMail = (list) => { // 読み込みで拾ったアドレスを入れる。拾えなければ空白
  const v = (Array.isArray(list) ? list[0] : list) || ""; try { localStorage.setItem("reShopMail", v); } catch (e) {}
  const i = document.getElementById("shopMail"); if (i) { i.value = v; i.dispatchEvent(new Event("input")); }
};
