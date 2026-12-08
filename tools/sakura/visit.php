<?php
// サイトを開いた通知（12-03）：サンプルHPの JS から呼ばれ、開くたびに1通を realestate@media-house.jp へ送る。
// 手本は metal.media-house.jp の visit-log。さくらから直接送る（Linux の api が止まっていても届く）。
// 合言葉と回数の記録は公開フォルダの外（~/realestate-visit/）。宛先はここで固定し、外からは変えられない。
// 12-06：件名を短くし、案内した URL（/prfudosan/ か /prkantei/ に ?r=地区&k=印 だけ）で来たかを先頭で見分ける。
//   案内どおり　→【不動産】会社名 地区 IP
//   そうでない　→【不動産】！不明：理由 IP（本文の先頭に「不明の理由」と調べる手がかり）
//   api に聞けない→【不動産】？照合できず IP
//   テストの印 by= があれば版のすぐ後に「テスト(印)：」。通知は止めない・減らさない（全部送る）。
// 12-08：人か機械かの判定。件名の版のすぐ後に〔人〕〔機械〕〔要確認〕（メーラーの振り分け用。ヘッダー X-Visit-Judge にも human/bot/check）。
//   検索から来た人・パラメーターなしの人も有効な訪問として扱い、機械のアクセスだけを見分ける。材料は名乗り（UA）・自動操作の印・
//   IPの持ち主（AS名、api が IPinfo／IP2Location に聞いたもの）・ホスト名・言語・時刻帯・画面・前に案内で来たか・1時間の回数。
// 送らずに件名・本文を見るとき：tools/sakura/visit_dry.php（VISIT_DRY を決めてからこのファイルを読む）
date_default_timezone_set('Asia/Tokyo');
mb_internal_encoding('UTF-8');
mb_language('uni');
ignore_user_abort(true);
const MAIL = 'realestate@media-house.jp';
const API = 'https://taskboard.asuscomm.com/RealEstate_app/v/pr-fudosan/api/visit-info';
define('DIR', defined('VISIT_DRY') ? VISIT_DRY_DIR : '/home/mediahouse/realestate-visit');

header('Content-Type: text/plain; charset=UTF-8');
header('Cache-Control: no-store');
function out($code) { http_response_code($code); if (defined('VISIT_DRY')) echo "（送らずに終了：{$code}）\n"; exit; }
function t($v, $n = 500) { return mb_substr(trim(preg_replace('/[\x00-\x1f\x7f]+/u', ' ', mb_scrub(is_scalar($v) ? (string)$v : ''))), 0, $n); }
function id($v) { return substr(preg_replace('/[^\w.-]/', '', (string)$v), 0, 32); }

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') out(405);
if (!in_array($_SERVER['HTTP_ORIGIN'] ?? '', ['https://media-house.jp', 'https://www.media-house.jp'], true)) out(403);
$in = json_decode(defined('VISIT_DRY') ? VISIT_DRY_INPUT : (string)file_get_contents('php://input', false, null, 0, 20000), true);
if (!is_array($in)) out(400);
$kantei = strpos($_SERVER['REQUEST_URI'] ?? '', '/prkantei/') !== false; // /realestate/prkantei/ で開かれても鑑定と分かるように
$ver = $kantei ? 'AIボット鑑定' : 'AIボット不動産';
$tag = $kantei ? '【鑑定】' : '【不動産】';
$top = $kantei ? '/prkantei/' : '/prfudosan/';

$ip = $_SERVER['REMOTE_ADDR'] ?? '';
$ua = t($_SERVER['HTTP_USER_AGENT'] ?? '');
$now = time();
$url = t($in['url'] ?? '', 1000);
$path = (string)parse_url($url, PHP_URL_PATH);
parse_str((string)parse_url($url, PHP_URL_QUERY), $q);
$sv = fn($n) => is_string($q[$n] ?? null) ? t($q[$n], 60) : (isset($q[$n]) ? '(形が違う)' : ''); // URL に書かれたままの値
$rRaw = $sv('r'); $kRaw = $sv('k');
$r = id($rRaw); $k = id($kRaw); $by = id($sv('by'));

// 回数の記録（IP そのものは残さず、合言葉と合わせた印だけ。90日で消す）。ここでは読むだけ、書くのは判定の後
$key = trim((string)@file_get_contents(DIR . '/key'));
$who = substr(hash('sha256', $key . $ip), 0, 16);
$hist = ['today' => 0, 'all' => 0, 'last' => 0, 'kall' => 0]; $hour = 0; $hourAll = 0; $prevOk = null; $prevK = null;
if ($f = @fopen(DIR . '/visits.jsonl', 'c+')) {
    flock($f, LOCK_EX); $keep = ''; $old = false;
    while (($l = fgets($f)) !== false) {
        $v = json_decode($l, true);
        if (!$v || $v['t'] < $now - 90 * 86400) { $old = true; continue; }
        $keep .= $l;
        if ($v['t'] > $now - 3600) $hourAll++;
        if ($v['v'] === $ver && $k !== '' && ($v['k'] ?? '') === $k) $hist['kall']++;
        if ($v['w'] !== $who) continue;
        if ($v['t'] > $now - 3600) $hour++;
        if (!empty($v['ok'])) $prevOk = $v;                                            // 前に案内の URL で来た（両版とも見る）
        elseif (!isset($v['ok']) && ($v['k'] ?? '') !== '') $prevK = $v;                // 12-06 より前の記録（照合の結果は残っていない）
        if ($v['v'] !== $ver) continue;
        $hist['all']++; $hist['last'] = max($hist['last'], $v['t']);
        if (date('Ymd', $v['t']) === date('Ymd', $now)) $hist['today']++;
    }
    if ($old) { ftruncate($f, 0); rewind($f); fwrite($f, $keep); }
    fclose($f);
}
if ($hour >= 60 || $hourAll >= 300) out(429); // いたずらで大量に送られないための歯止め（1時間に同じ人60通・全体300通）

// 地区と会社名は Linux の api に聞く（4秒で諦め、分からないまま送る）
$info = null;
if ($key !== '') {
    $c = curl_init(API . '?' . http_build_query(['ip' => $ip, 'r' => $r, 'k' => $k]));
    curl_setopt_array($c, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 4, CURLOPT_HTTPHEADER => ['X-Visit-Key: ' . $key]]);
    $b = curl_exec($c);
    if (curl_getinfo($c, CURLINFO_HTTP_CODE) === 200) $info = json_decode((string)$b, true);
}

// ---- 案内した URL で来たか（12-06）。$why＝件名に出す短い理由、$whyLong＝本文の説明 ----
$why = []; $whyLong = []; $unchecked = [];
if (strpos($path, '/realestate/') === 0) { $why[] = '実フォルダ'; $whyLong[] = '案内していない実体のフォルダの URL（/realestate/…）で開かれた'; }
elseif ($path !== $top) { $why[] = 'URL違い'; $whyLong[] = "ページの URL が {$top} ではない（{$path}）"; }
$extra = array_values(array_filter(array_map('id', array_keys($q)), fn($n) => !in_array($n, ['r', 'k', 'by'], true)));
if ($extra) { $why[] = '追加' . implode(',', array_slice($extra, 0, 2)) . (count($extra) > 2 ? '他' : ''); $whyLong[] = 'r・k 以外が書き足されている：' . implode('、', array_slice($extra, 0, 10)); }
if ($rRaw === '' && $kRaw === '') { $why[] = 'r=なしk=なし'; $whyLong[] = 'r（地区）も k（送り先の印）も付いていない'; }
else {
    if ($rRaw === '') { $why[] = 'r=なし'; $whyLong[] = 'r（地区）が付いていない'; }
    elseif ($rRaw !== $r) { $why[] = 'r不明'; $whyLong[] = "r の値が地区の形ではない（r={$rRaw}）"; }
    elseif ($info === null) $unchecked[] = '地区';
    elseif (($info['rName'] ?? null) === null) { $why[] = 'r不明'; $whyLong[] = "r が地区一覧にない（r={$rRaw}）"; }
    if ($kRaw === '') { $why[] = 'k=なし'; $whyLong[] = 'k（送り先の印）が付いていない'; }
    elseif ($kRaw !== $k) { $why[] = 'k不明'; $whyLong[] = "k の値が印の形ではない（k={$kRaw}）"; }
    elseif ($info === null || empty($info['companyChecked'])) $unchecked[] = '会社名';
    elseif (($info['company'] ?? '') === '') { $why[] = 'k不明'; $whyLong[] = "k に当たる会社がない（k={$kRaw}）"; }
}
$ok = !$why && !$unchecked; // 案内どおり

// 記録を足す（ok＝案内どおり。c＝そのときの会社名。次に同じ人が不明の URL で来たときの手がかり）
if ($f = @fopen(DIR . '/visits.jsonl', 'a')) {
    flock($f, LOCK_EX);
    fwrite($f, json_encode(['t' => $now, 'w' => $who, 'v' => $ver, 'k' => $k] + ($ok ? ['ok' => 1, 'c' => t($info['company'] ?? '', 40)] : ['ok' => 0])) . "\n");
    fclose($f);
}

function bot($ua) {
    if ($ua === '') return 'UA空';
    if (preg_match('/(Googlebot|bingbot|Slurp|DuckDuckBot|Baiduspider|YandexBot|AhrefsBot|SemrushBot|MJ12bot|DotBot|PetalBot|facebookexternalhit|Twitterbot|LinkedInBot|Slackbot|Discordbot|TelegramBot|Applebot|ChatGPT-User|GPTBot|ClaudeBot|Claude-Web|PerplexityBot|HeadlessChrome)/i', $ua, $m)) return $m[1];
    return preg_match('/bot|crawler|spider|scraper|curl|wget|python-requests|libwww-perl/i', $ua) ? 'Bot(汎用)' : '';
}
function pick($ua, $list, $none = '不明') { foreach ($list as $n => $re) if (preg_match($re, $ua)) return $n; return $none; }
$bot = bot($ua);
$device = pick($ua, ['タブレット' => '/ipad|android(?!.*mobile)/i', 'スマホ' => '/iphone|ipod|android.*mobile|windows phone/i'], 'PC');
$browser = pick($ua, ['Edge' => '/Edg/', 'Opera' => '/OPR\//', 'Vivaldi' => '/Vivaldi\//', 'Samsung' => '/SamsungBrowser\//', 'LINE' => '/ Line\//', 'Chrome' => '/Chrome\/|CriOS\//', 'Firefox' => '/Firefox\/|FxiOS\//', 'Safari' => '/Safari\//']);
$os = pick($ua, ['Windows 10/11' => '/Windows NT 10/', 'Windows' => '/Windows NT/', 'iOS' => '/iPhone|iPad|iPod/', 'macOS' => '/Mac OS X/', 'Android' => '/Android/', 'ChromeOS' => '/CrOS/', 'Linux' => '/Linux/']);

$ref = t($in['ref'] ?? '', 1000);
$rh = strtolower((string)parse_url($ref, PHP_URL_HOST));
if ($ref === '') $route = 'ダイレクト（メールソフトのリンク・ブックマーク・直接入力など）';
elseif ($rh === 'media-house.jp' || $rh === 'www.media-house.jp') $route = '通常遷移（media-house.jp の中から）';
elseif (preg_match('/(^|\.)(google|bing|yahoo|duckduckgo)\./', $rh)) $route = '検索サイトから（' . $rh . '）';
else $route = '外部サイトからの流入（' . $rh . '）';
$how = ['navigate' => '新しく開いた', 'reload' => '再読み込み', 'back_forward' => '「戻る」「進む」で開いた', 'prerender' => '先読み後に表示'][$in['nav'] ?? ''] ?? '(未取得)';
$host = defined('VISIT_DRY') ? (VISIT_DRY_HOST ?: $ip) : @gethostbyaddr($ip);
// ---- 人か機械か（12-08）。強い印は1つで決める。ほかは点数（h＝人らしさ、m＝機械らしさ）----
function net_kind($host, $org) { // 回線の種類：家庭・携帯／クラウド・サーバー／VPN／不明
    $h = strtolower($host); $o = strtolower($org);
    if (preg_match('/vpngate|softether|nordvpn|tefincom|mullvad|31173 services|proton ?ag|private internet access|expressvpn|surfshark|datacamp|m247/', $h . ' ' . $o)) return 'VPN';
    if (preg_match('/compute\.amazonaws|googleusercontent|googlebot|search\.msn|crawl\.|crawler|spider|\.your-server\.de|linode|vultr|digitalocean|xvps\.ne\.jp|sakura\.ne\.jp|server|hosting|cloud/', $h)
        || preg_match('/amazon|google|microsoft|tencent|alibaba|huawei|digitalocean|linode|akamai|ovh|hetzner|vultr|choopa|the constant company|oracle|cloudflare|fastly|contabo|leaseweb|facebook|meta platforms|stripe|sakura internet|xserver|gmo internet|idc frontier|scaleway|hostinger|ionos|kagoya|cdn77|zscaler|baidu|bytedance|apple/', $o)) return 'クラウド・サーバー';
    if (preg_match('/ocn\.ne\.jp|dion\.ne\.jp|nuro\.jp|so-net|bbtec\.net|au-net\.ne\.jp|dcmisp\.ne\.jp|spmode|commufa|eonet|plala|asahi-net|biglobe|mesh\.ad\.jp|infoweb|ikeda\.ne\.jp|aitai\.ne\.jp|wi2\.ne\.jp|zaq\.ne\.jp|jcom|ppp|ipoe|ftth|dsl|dynamic|catv|ctv|ne\.jp$|\.or\.jp$/', $h)
        || preg_match('/softbank|kddi|ntt docomo|ntt communications|ntt plala|sony network|rakuten mobile|jupiter telecom|j:com|biglobe|arteria|chubu telecommunications|optage|asahi net|broadcast|cable|catv|television|ntt west|ntt east|tokai communications|starcat|itscom|ctc/', $o)) return '家庭・携帯の回線';
    return '不明';
}
function judge($a) { // 返り値 [判定, 信頼度, 理由の配列, 件名の印, X-Visit-Judge]
    $why = [];
    if ($a['bot'] !== '') return ['ボット', '高', ["名乗り（ユーザーエージェント）が自動プログラム：{$a['bot']}"], '〔機械〕', 'bot'];
    if ($a['wd'] === 'true') return ['ボット', '高', ['ブラウザが自動操作中と名乗っている（navigator.webdriver）'], '〔機械〕', 'bot'];
    $h = 0; $m = 0;
    switch ($a['net']) {
        case '家庭・携帯の回線': $h += 2; $why[] = '＋家庭・携帯の回線から'; break;
        case 'クラウド・サーバー': $m += 2; $why[] = '－クラウド・サーバーの IP（' . ($a['org'] ?: $a['host']) . '）。iPhone の「プライベートリレー」や会社の回線のこともある'; break;
        case 'VPN': $m += 1; $why[] = '－VPN の出口（人が使うこともある）'; break;
        default: $why[] = '・回線の種類は分からない';
    }
    if ($a['cc'] !== '' && $a['cc'] !== 'JP') { $m += 1; $why[] = "－日本の外の IP（{$a['cc']}）"; }
    if ($a['lang'] === '') { $m += 1; $why[] = '－言語設定を送ってこない'; }
    elseif (preg_match('/^ja\b/i', $a['lang'])) { $h += 1; $why[] = '＋言語設定が日本語'; }
    if ($a['tz'] === '') { $m += 1; $why[] = '－時刻帯を送ってこない'; }
    elseif ($a['tz'] === 'Asia/Tokyo') { $h += 1; $why[] = '＋時刻帯が日本'; }
    else { $m += 1; $why[] = "－時刻帯が日本でない（{$a['tz']}）"; }
    if ($a['device'] === 'PC' && $a['screen'] !== '' && $a['screen'] === $a['win']) { $m += 1; $why[] = "－画面と表示の大きさがぴったり同じ（{$a['screen']}、自動ブラウザに多い）"; }
    if (in_array($a['screen'], ['800x600', '1280x720'], true) && $a['device'] === 'PC') { $m += 1; $why[] = "－自動ブラウザの決まりの画面の大きさ（{$a['screen']}）"; }
    if ($a['refExt']) { $h += 1; $why[] = '＋検索・ほかのサイトから来た'; }
    if ($a['prevOk']) { $h += 2; $why[] = '＋前に案内の URL で来たことがある'; }
    if ($a['hour'] >= 10) { $m += 1; $why[] = "－同じ IP から1時間に{$a['hour']}回"; }
    if ($m >= 3 && $m > $h) return ['ボット', $m >= 4 ? '中' : '低', $why, '〔機械〕', 'bot'];
    if ($h >= 4 && $m === 0) return ['人間', '高', $why, '〔人〕', 'human'];
    if ($h >= 3 && $m <= 1) return ['人間', '中', $why, '〔人〕', 'human'];
    return ['不明', '低', $why, '〔要確認〕', 'check'];
}
$org = t($info['org'] ?? '', 120); $cc = id($info['cc'] ?? '');
$netKind = net_kind($host && $host !== $ip ? $host : '', $org);
[$jd, $jc, $jwhy, $jmark, $jx] = judge(['bot' => $bot, 'wd' => (string)($in['wd'] ?? ''), 'net' => $netKind, 'org' => $org, 'host' => $host && $host !== $ip ? $host : $ip, 'cc' => $cc,
    'lang' => t($_SERVER['HTTP_ACCEPT_LANGUAGE'] ?? '', 200), 'tz' => t($in['tz'] ?? '', 60), 'device' => $device, 'screen' => t($in['screen'] ?? '', 60), 'win' => t($in['win'] ?? '', 60),
    'refExt' => $ref !== '' && !in_array($rh, ['media-house.jp', 'www.media-house.jp'], true), 'prevOk' => (bool)$prevOk, 'hour' => $hour + 1]);
$rn = $info['rName'] ?? null; $gn = $info['geoName'] ?? null;
if ($r !== '') $area = $r . '　' . ($rn ?? ($info ? '（一覧にない地区）' : '（地区名は確認できず）')) . "\n　（URL の r で指定）";
else $area = "パラメーターなし（r の指定なし）";
$guess = $info === null ? '(確認できず)' : ($gn !== null ? $info['geo'] . '　' . $gn . "\n　（決まり方：" . ($info['geoHow'] ?? '') . '）' . (!empty($info['geoVotes']) ? "\n　（各判定：" . t($info['geoVotes'], 200) . '）' : '') : '決まらず（地区名なしで表示）');
$company = $k === '' ? 'パラメーターなし（k の指定なし）' : (!empty($info['company']) ? $info['company'] : '（会社名は確認できず）') . "\n　送り先の印 k: " . $k . "\n　この印で開かれた回数: " . ($hist['kall'] + 1) . '回目（90日間・この版）';
$wd = ['日', '月', '火', '水', '木', '金', '土'][(int)date('w', $now)];
$lang = t($_SERVER['HTTP_ACCEPT_LANGUAGE'] ?? '', 200) ?: '(不明)';
$g = fn($n) => t($in[$n] ?? '', 60) ?: '(未取得)';
$https = (($_SERVER['HTTPS'] ?? '') !== '' && $_SERVER['HTTPS'] !== 'off') || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https' || strpos($url, 'https:') === 0;

// ---- 件名（短く。並べ替えたとき先頭で見分ける） ----
$head = $tag . $jmark . ($by !== '' ? "テスト({$by})：" : '');
if ($why) $subject = $head . '！不明：' . implode(' ', $why) . ' ' . $ip;
elseif ($unchecked) $subject = $head . '？照合できず ' . $ip;
else $subject = $head . t($info['company'] ?? '', 40) . ' ' . $r . ' ' . $ip;
if ($bot !== '') $subject .= ' BOT:' . $bot;

// ---- 本文 ----
$sec = [
    'アクセスページ' => "{$ver}　トップページ（{$top}）",
    'アクション' => "ページ表示（{$how}）",
    'アクセスURL' => $url !== '' ? $url : '(未取得)',
    '送り先の会社' => $company,
    '地区' => $area,
    'IP から推定した地域' => $guess,
    'リファラー' => $ref !== '' ? $ref : '(direct)',
    'アクセス経路' => $route,
    '日時' => date('Y-m-d', $now) . "（{$wd}）" . date('H:i:s', $now) . ' (JST)',
    'この人の訪問回数（この版・90日間）' => '本日 ' . ($hist['today'] + 1) . '回目 ／ 通算 ' . ($hist['all'] + 1) . "回目\n　前回: " . ($hist['last'] ? date('Y-m-d H:i:s', $hist['last']) : 'なし（初めて）') . "\n　※同じ IP アドレスを同じ人として数えています",
    'アクセス元IP' => $ip,
    'IPの持ち主（AS番号・組織）' => ($org ?: '(分からず)') . ($cc !== '' ? "　国 {$cc}" : ''),
    '回線の種類' => $netKind,
    'ホスト名（プロバイダー）' => $host && $host !== $ip ? $host : '(なし)',
    'デバイス' => "{$device} / {$browser} / {$os}",
    'ユーザーエージェント' => $ua !== '' ? $ua : '(不明)',
    '画面サイズ' => $g('screen'),
    '表示サイズ' => $g('win'),
    '画面の詳細' => '拡大率（DPR） ' . $g('dpr') . ' ／ 向き ' . $g('orient') . ' ／ タッチ ' . $g('touch'),
    '言語設定' => $lang,
    'タイムゾーン' => $g('tz'),
    '回線の目安' => $g('net'),
    '接続方式' => $https ? 'HTTPS' : 'HTTP',
];
$body = "ページアクセス通知（{$ver}）\n━━━━━━━━━━━━━━━━━━━\n\n";
$body .= "【判定】{$jd}（信頼度：{$jc}）\n" . implode('', array_map(fn($s) => "　{$s}\n", $jwhy))
       . "　参考：IPの持ち主 " . ($org ?: '(分からず)') . " ／ 回線 {$netKind} ／ Cookie は使っていない\n\n";
if ($by !== '') $body .= "※ テスト用の印（by={$by}）付きのアクセスです\n\n";
if ($why || $unchecked) {
    $fmtPrev = fn($v) => date('Y-m-d H:i', $v['t']) . '　' . ($v['v'] ?? '') . '　' . (($v['c'] ?? '') !== '' ? $v['c'] . '（k=' . $v['k'] . '）' : 'k=' . $v['k']);
    $prev = $prevOk ? 'あり　' . $fmtPrev($prevOk) : ($prevK ? 'k 付きで来た記録あり（12-06 より前のため照合なし）　' . $fmtPrev($prevK) : 'なし（90日間）');
    $wdr = ['true' => 'あり（ブラウザが自動操作中と名乗っている）', 'false' => 'なし'][$in['wd'] ?? ''] ?? '(未取得)';
    $body .= $why ? "■ 案内した URL ではなさそうなアクセス ■\n\n【不明の理由】\n" . implode('', array_map(fn($s) => "　・{$s}\n", $whyLong)) . "\n"
                  : "■ 案内した URL か確かめられなかったアクセス ■\n\n";
    if ($unchecked) $body .= "【照合できなかったもの】\n　" . implode('・', $unchecked) . "（Linux の api に聞けなかった）\n\n";
    $body .= "【開かれたURL】\n　" . ($url !== '' ? $url : '(未取得)') . "\n\n"
           . "【前に案内の URL で来ていたか（同じ IP・90日間）】\n　{$prev}\n\n"
           . "【リファラー】\n　" . ($ref !== '' ? $ref : '(なし)') . "\n\n"
           . "【自動ブラウザの印】\n　{$wdr}" . ($bot !== '' ? "\n　ユーザーエージェントから：{$bot}" : '') . "\n\n"
           . "━━━━━━━━━━━━━━━━━━━\n以下、詳しい情報\n\n";
} elseif ($bot !== '') $body .= "⚠ 検出: {$bot} (Bot/クローラ)\n\n";
foreach ($sec as $h => $v) $body .= "【{$h}】\n　{$v}\n\n";
if (defined('VISIT_DRY')) { echo "件名: {$subject}\n\n{$body}"; exit; }
$ok = mb_send_mail(MAIL, $subject, $body, ['From' => mb_encode_mimeheader("{$ver} アクセス通知", 'UTF-8', 'B') . ' <' . MAIL . '>', 'X-Visit-Judge' => $jx], '-f' . MAIL);
if (!$ok) error_log('realestate visit mail failed');
out($ok ? 204 : 500);
