<?php
// visit.php の試し出し（12-06）：メールは送らず、件名と本文を画面に出す。さくらへは送らない（build.py は visit.php だけ送る）。
// 使い方：php tools/sakura/visit_dry.php <記録の置き場（key を入れたフォルダ）> <開かれたURL> [版 prfudosan|prkantei] [IP] [UA] [ホスト名] [wd true|false] [リファラー] [上書き JSON 例 {"tz":"UTC","screen":"800x600","win":"800x600","lang":""}]
// 地区・会社名は本物の api に聞く（合言葉は置き場の key）。記録（visits.jsonl）は置き場に書く＝本番の記録には触れない。
[$_, $dir, $url] = $argv + [null, null, null];
if (!$dir || !$url) { fwrite(STDERR, "使い方は先頭のコメント\n"); exit(1); }
$d = $argv[3] ?? 'prfudosan';
define('VISIT_DRY', 1);
define('VISIT_DRY_DIR', rtrim($dir, '/'));
define('VISIT_DRY_HOST', $argv[6] ?? '');
$over = json_decode($argv[9] ?? '{}', true) ?: [];
define('VISIT_DRY_INPUT', json_encode($over + ['url' => $url, 'ref' => $argv[8] ?? '', 'nav' => 'navigate', 'screen' => '1920x1080', 'win' => '1280x900', 'dpr' => '1', 'orient' => 'landscape-primary', 'touch' => 'なし', 'wd' => $argv[7] ?? 'false', 'tz' => 'Asia/Tokyo', 'net' => '4g']));
$_SERVER['REQUEST_METHOD'] = 'POST';
$_SERVER['HTTP_ORIGIN'] = 'https://media-house.jp';
$_SERVER['REQUEST_URI'] = (strpos($url, '/realestate/') !== false ? '/realestate' : '') . "/{$d}/visit.php";
$_SERVER['REMOTE_ADDR'] = $argv[4] ?? '203.0.113.5';
$_SERVER['HTTP_USER_AGENT'] = $argv[5] ?? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
$_SERVER['HTTP_ACCEPT_LANGUAGE'] = $over['lang'] ?? 'ja,en-US;q=0.9';
$_SERVER['HTTPS'] = 'on';
require __DIR__ . '/visit.php';
