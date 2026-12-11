# Ortho Words の毎朝の通知を、スマホのアプリに送る（Web プッシュ）。
# Windows のタスク スケジューラから毎朝動かす。Claude は使わない。
#
# 必要なもの（どれもリポジトリの外。公開しない）：
#   C:\Users\marro\OrthoWordsPush\vapid-private.json  … 通知を送るための鍵（秘密）。publicKey は app.js にも書いてある
#   C:\Users\marro\OrthoWordsPush\subscription.json   … スマホのアプリの「設定」→「毎朝の通知を受け取る」で出た文字列
# 結果は C:\Users\marro\OrthoWordsPush\send-push.log に1行ずつ残す。
#
# 中身のない通知（合図だけ）を送り、表示する文はスマホ側の sw.js が決める（中身を暗号化して送る手間を省くため）。
# 使い方：powershell -NoProfile -ExecutionPolicy Bypass -File send-push.ps1 [-Dir フォルダ]

param([string]$Dir = "C:\Users\marro\OrthoWordsPush")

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

try {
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

  # 送る（中身なし。6時間のうちにスマホが電波のあるところに出れば届く。high＝スマホが省電力中でもすぐ届ける）
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $req = [Net.HttpWebRequest]::Create($endpoint)
  $req.Method = 'POST'
  $req.Headers.Add('TTL', '21600')
  $req.Headers.Add('Urgency', 'high')
  $req.Headers.Add('Authorization', "vapid t=$jwt, k=$($key.publicKey)")
  $req.ContentLength = 0
  try {
    $res = $req.GetResponse()
    Write-Log ("送った（{0} {1}）" -f [int]$res.StatusCode, $res.StatusDescription)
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
