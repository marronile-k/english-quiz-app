# Ortho Words の毎朝の通知を、スマホのアプリに送る（Web プッシュ）。
# Windows のタスク スケジューラから毎朝動かす。Claude は使わない。
#
# 必要なもの（どれもリポジトリの外。公開しない）：
#   C:\Users\marro\OrthoWordsPush\vapid-private.json  … 通知を送るための鍵（秘密）。publicKey は app.js にも書いてある
#   C:\Users\marro\OrthoWordsPush\subscription.json   … スマホのアプリの「設定」→「毎朝の通知を受け取る」で出た文字列
# 結果は C:\Users\marro\OrthoWordsPush\send-push.log に1行ずつ残す。
#
# 通知の文はここで決めて、暗号化して送る（2026-12-16 から。それまでは中身なしで、文は sw.js が決めていた）。
#   昨夜の単語の取り込み（Claude の定期タスク english-quiz-words-nightly）が、終わるときに nightly.log に1行残す。
#   昨夜の行がない（止まった・PC が寝ていた）、または problem で終わったときは、その知らせを通知の文にする。
#   暗号化は tools/webpush-encrypt.cs（試験は tools/test-webpush.ps1）。
# 使い方：powershell -NoProfile -ExecutionPolicy Bypass -File send-push.ps1 [-Dir フォルダ] [-Body 文] [-DryRun]
#   -Body：文を指定して送る（試し送り用）。-DryRun：送らずに、選んだ文だけ出す。

param([string]$Dir = "C:\Users\marro\OrthoWordsPush", [string]$Body = '', [switch]$DryRun)

$NORMAL_BODY = '今朝も整形英単語に取り組もう！'
$STOPPED_BODY = '昨夜の単語の取り込みが止まっています。PC の Claude を確かめてください'
$PROBLEM_BODY = '昨夜の単語の取り込みで問題がありました。PC の Claude で結果を確かめてください'

$ErrorActionPreference = 'Stop'
$log = Join-Path $Dir 'send-push.log'
function Write-Log([string]$msg) {
  $line = "{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  [IO.File]::AppendAllText($log, $line + "`r`n", (New-Object Text.UTF8Encoding $false))
  Write-Output $line
}
function ConvertTo-B64Url([byte[]]$b) { [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_') }
function ConvertFrom-B64Url([string]$s) {
  $t = $s.Replace('-', '+').Replace('_', '/')
  switch ($t.Length % 4) { 2 { $t += '==' } 3 { $t += '=' } }
  [Convert]::FromBase64String($t)
}

# 昨夜の取り込みの結果から、通知の文を選ぶ。nightly.log の1行は「2026-12-16 23:14  ok  増えた 3語…」の形
# 昨日の11時より後の行があれば昨夜の分とみなす（23:13 の予定が遅れて夜中や朝に動いた場合も含める）
function Get-NightlyBody {
  $path = Join-Path $Dir 'nightly.log'
  if (-not (Test-Path $path)) { return @($STOPPED_BODY, 'nightly.log がない') }
  $since = (Get-Date).Date.AddHours(-13)
  $last = $null
  foreach ($line in [IO.File]::ReadAllLines($path, [Text.Encoding]::UTF8)) {
    if ($line -match '^(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s+(\S+)') {
      $t = [datetime]::ParseExact($Matches[1], 'yyyy-MM-dd HH:mm', $null)
      if ($t -gt $since) { $last = $Matches[2] }
    }
  }
  if ($null -eq $last) { return @($STOPPED_BODY, '昨夜の記録がない') }
  if ($last -ne 'ok') { return @($PROBLEM_BODY, "昨夜の記録が $last") }
  return @($NORMAL_BODY, '昨夜は ok')
}

try {
  if ($Body) { $why = '文を指定' } else { $Body, $why = Get-NightlyBody }
  if ($DryRun) { Write-Output "送る文：$Body（$why）"; exit 0 }

  $subPath = Join-Path $Dir 'subscription.json'
  if (-not (Test-Path $subPath)) { Write-Log 'まだスマホの登録がない（subscription.json がない）。送らなかった'; exit 0 }
  $key = [IO.File]::ReadAllText((Join-Path $Dir 'vapid-private.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
  $sub = [IO.File]::ReadAllText($subPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
  $endpoint = [Uri]$sub.endpoint

  # 鍵を読み込む
  $q = New-Object System.Security.Cryptography.ECPoint
  $q.X = ConvertFrom-B64Url $key.x
  $q.Y = ConvertFrom-B64Url $key.y
  $params = New-Object System.Security.Cryptography.ECParameters
  $params.Curve = [System.Security.Cryptography.ECCurve+NamedCurves]::nistP256
  $params.D = ConvertFrom-B64Url $key.d
  $params.Q = $q
  $ecdsa = [System.Security.Cryptography.ECDsa]::Create($params)

  # 送り主の証明（VAPID の JWT、12時間有効）
  $exp = [DateTimeOffset]::UtcNow.AddHours(12).ToUnixTimeSeconds()
  $header = ConvertTo-B64Url ([Text.Encoding]::UTF8.GetBytes('{"typ":"JWT","alg":"ES256"}'))
  $claims = ConvertTo-B64Url ([Text.Encoding]::UTF8.GetBytes(
    ('{{"aud":"{0}","exp":{1},"sub":"https://marronile-k.github.io/english-quiz-app/"}}' -f $endpoint.GetLeftPart([UriPartial]::Authority), $exp)))
  $unsigned = "$header.$claims"
  $sig = $ecdsa.SignData([Text.Encoding]::ASCII.GetBytes($unsigned), [System.Security.Cryptography.HashAlgorithmName]::SHA256)
  $jwt = "$unsigned." + (ConvertTo-B64Url $sig)

  # 中身（{"body": 文}）をスマホの鍵で暗号化する
  Add-Type -Path (Join-Path $PSScriptRoot 'webpush-encrypt.cs') -ReferencedAssemblies System.Core
  $json = ConvertTo-Json @{ body = $Body } -Compress
  $payload = [WebPushCrypto]::Encrypt([Text.Encoding]::UTF8.GetBytes($json),
    (ConvertFrom-B64Url $sub.keys.p256dh), (ConvertFrom-B64Url $sub.keys.auth), $null, $null, $null)

  # 送る（6時間のうちにスマホが電波のあるところに出れば届く。high＝スマホが省電力中でもすぐ届ける）
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $req = [Net.HttpWebRequest]::Create($endpoint)
  $req.Method = 'POST'
  $req.Headers.Add('TTL', '21600')
  $req.Headers.Add('Urgency', 'high')
  $req.Headers.Add('Authorization', "vapid t=$jwt, k=$($key.publicKey)")
  $req.Headers.Add('Content-Encoding', 'aes128gcm')
  $req.ContentType = 'application/octet-stream'
  $req.ContentLength = $payload.Length
  $stream = $req.GetRequestStream()
  $stream.Write($payload, 0, $payload.Length)
  $stream.Close()
  try {
    $res = $req.GetResponse()
    Write-Log ("送った（{0} {1}）：{2}（{3}）" -f [int]$res.StatusCode, $res.StatusDescription, $Body, $why)
    $res.Close()
  } catch [Net.WebException] {
    $r = $_.Exception.Response
    if ($r) {
      $code = [int]$r.StatusCode
      $body = (New-Object IO.StreamReader($r.GetResponseStream())).ReadToEnd()
      if ($code -eq 404 -or $code -eq 410) {
        Write-Log "届かなかった：スマホの登録が切れている（$code）。アプリの「設定」で通知を受け取り直し、出た文字列を Claude に渡す"
      } else {
        Write-Log "届かなかった（$code）：$body"
      }
      exit 1
    }
    throw
  }
} catch {
  Write-Log "失敗：$($_.Exception.Message)"
  exit 1
}
