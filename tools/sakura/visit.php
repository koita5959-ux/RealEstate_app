<?php
// サイトを開いた通知（12-03）：サンプルHPの JS から呼ばれ、開くたびに1通を realestate@media-house.jp へ送る。
// 手本は metal.media-house.jp の visit-log。さくらから直接送る（Linux の api が止まっていても届く）。
// 合言葉と回数の記録は公開フォルダの外（~/realestate-visit/）。宛先はここで固定し、外からは変えられない。
date_default_timezone_set('Asia/Tokyo');
mb_internal_encoding('UTF-8');
mb_language('uni');
ignore_user_abort(true);
const MAIL = 'realestate@media-house.jp';
const API = 'https://taskboard.asuscomm.com/RealEstate_app/v/pr-fudosan/api/visit-info';
const DIR = '/home/mediahouse/realestate-visit';

header('Content-Type: text/plain; charset=UTF-8');
header('Cache-Control: no-store');
function out($code) { http_response_code($code); exit; }
function t($v, $n = 500) { return mb_substr(trim(preg_replace('/[\x00-\x1f\x7f]+/u', ' ', mb_scrub(is_scalar($v) ? (string)$v : ''))), 0, $n); }
function id($v) { return substr(preg_replace('/[^\w.-]/', '', (string)$v), 0, 32); }

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') out(405);
if (!in_array($_SERVER['HTTP_ORIGIN'] ?? '', ['https://media-house.jp', 'https://www.media-house.jp'], true)) out(403);
$in = json_decode((string)file_get_contents('php://input', false, null, 0, 20000), true);
if (!is_array($in)) out(400);
$kantei = strpos($_SERVER['REQUEST_URI'] ?? '', '/prkantei/') === 0;
$ver = $kantei ? 'AIボット鑑定' : 'AIボット不動産';

$ip = $_SERVER['REMOTE_ADDR'] ?? '';
$ua = t($_SERVER['HTTP_USER_AGENT'] ?? '');
$now = time();
$url = t($in['url'] ?? '', 1000);
parse_str((string)parse_url($url, PHP_URL_QUERY), $q);
$r = id($q['r'] ?? ''); $k = id($q['k'] ?? ''); $by = id($q['by'] ?? '');

// 回数の記録（IP そのものは残さず、合言葉と合わせた印だけ。90日で消す）
$key = trim((string)@file_get_contents(DIR . '/key'));
$who = substr(hash('sha256', $key . $ip), 0, 16);
$hist = ['today' => 0, 'all' => 0, 'last' => 0, 'kall' => 0]; $hour = 0; $hourAll = 0;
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
        if ($v['v'] !== $ver) continue;
        $hist['all']++; $hist['last'] = max($hist['last'], $v['t']);
        if (date('Ymd', $v['t']) === date('Ymd', $now)) $hist['today']++;
    }
    if ($old) { ftruncate($f, 0); rewind($f); fwrite($f, $keep); }
    fseek($f, 0, SEEK_END);
    if ($hour < 60 && $hourAll < 300) fwrite($f, json_encode(['t' => $now, 'w' => $who, 'v' => $ver, 'k' => $k]) . "\n");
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
$host = @gethostbyaddr($ip);
$rn = $info['rName'] ?? null; $gn = $info['geoName'] ?? null;
if ($r !== '') $area = $r . '　' . ($rn ?? ($info ? '（一覧にない地区）' : '（地区名は確認できず）')) . "\n　（URL の r で指定）";
else $area = "パラメーターなし（r の指定なし）";
$guess = $info === null ? '(確認できず)' : ($gn !== null ? $info['geo'] . '　' . $gn . "\n　（決まり方：" . ($info['geoHow'] ?? '') . '）' : '決まらず（地区名なしで表示）');
$company = $k === '' ? 'パラメーターなし（k の指定なし）' : (!empty($info['company']) ? $info['company'] : '（会社名は確認できず）') . "\n　送り先の印 k: " . $k . "\n　この印で開かれた回数: " . ($hist['kall'] + 1) . '回目（90日間・この版）';
$wd = ['日', '月', '火', '水', '木', '金', '土'][(int)date('w', $now)];
$lang = t($_SERVER['HTTP_ACCEPT_LANGUAGE'] ?? '', 200) ?: '(不明)';
$g = fn($n) => t($in[$n] ?? '', 60) ?: '(未取得)';
$https = (($_SERVER['HTTPS'] ?? '') !== '' && $_SERVER['HTTPS'] !== 'off') || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https' || strpos($url, 'https:') === 0;

$subject = "【{$ver}】" . ($k !== '' && !empty($info['company']) ? t($info['company'], 60) . ' ' : '') . "{$ip} - " . ($bot !== '' ? "[BOT:$bot] " : '') . ($by !== '' ? "[テスト:$by] " : '') . 'トップページ・ページ表示 - ' . date('Y-m-d H:i:s', $now);
$sec = [
    'アクセスページ' => "{$ver}　トップページ（" . ($kantei ? '/prkantei/' : '/prfudosan/') . '）',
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
if ($bot !== '') $body .= "⚠ 検出: {$bot} (Bot/クローラ)\n\n";
if ($by !== '') $body .= "※ テスト用の印（by={$by}）付きのアクセスです\n\n";
foreach ($sec as $h => $v) $body .= "【{$h}】\n　{$v}\n\n";
$ok = mb_send_mail(MAIL, $subject, $body, ['From' => mb_encode_mimeheader("{$ver} アクセス通知", 'UTF-8', 'B') . ' <' . MAIL . '>'], '-f' . MAIL);
if (!$ok) error_log('realestate visit mail failed');
out($ok ? 204 : 500);
