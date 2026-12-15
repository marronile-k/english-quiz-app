# webpush-encrypt.cs の試験：RFC 8291 付録 A の例（鍵・salt を固定）と同じ本文になるかを確かめる。
# 使い方：powershell -NoProfile -ExecutionPolicy Bypass -File tools\test-webpush.ps1
# 合格なら「合格」と出て終了コード 0、違えば 1。
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'webpush-encrypt.cs') -ReferencedAssemblies System.Core

function ConvertFrom-B64Url([string]$s) {
  $t = $s.Replace('-', '+').Replace('_', '/')
  switch ($t.Length % 4) { 2 { $t += '==' } 3 { $t += '=' } }
  [Convert]::FromBase64String($t)
}
function ConvertTo-B64Url([byte[]]$b) { [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_') }

$plain    = [Text.Encoding]::ASCII.GetBytes('When I grow up, I want to be a watermelon')
$asPriv   = ConvertFrom-B64Url 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'
$asPub    = ConvertFrom-B64Url 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'
$uaPub    = ConvertFrom-B64Url 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'
$auth     = ConvertFrom-B64Url 'BTBZMqHH6r4Tts7J_aSIgg'
$salt     = ConvertFrom-B64Url 'DGv6ra1nlYgDCS1FRnbzlw'
$expected = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'

$got = ConvertTo-B64Url ([WebPushCrypto]::Encrypt($plain, $uaPub, $auth, $asPriv, $asPub, $salt))
if ($got -eq $expected) { Write-Output '合格（RFC 8291 付録 A と一致）'; exit 0 }
Write-Output "不合格`n  期待：$expected`n  結果：$got"
exit 1
