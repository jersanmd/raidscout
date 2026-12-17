<#
  Съёмка резервной копии боевой базы l2aes.ru на эту машину.

  .\selfhost\windows\pull-backup.ps1 -CheckOnly      # только проверить доступ и посмотреть копии
  .\selfhost\windows\pull-backup.ps1                 # бэкап на сервере + скачать к себе
  .\selfhost\windows\pull-backup.ps1 -DownloadOnly   # скачать свежий ежедневный дамп backup.sh

  Доступ берётся из .env в корне репо: USER, PORT, и либо pass (пароль), либо KEY (путь к ключу).
  root на l2aes.ru принимает только ключ — для него пишите USER=root и KEY=C:\path\to\id.ppk.
  Ключ сервера закреплён тем же отпечатком, что в .github/workflows/aes-site.yml: чужая машина на
  этом адресе отбивается до аутентификации. Пароль в вывод не печатается.
#>
param(
  [string]$Login = "",
  [string]$Host_ = "",
  [string]$EnvFile = "",
  [string]$OutDir = "",
  [switch]$CheckOnly,
  [switch]$DownloadOnly
)

$ErrorActionPreference = 'Stop'
$Repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
if (-not $EnvFile) { $EnvFile = Join-Path $Repo ".env" }
if (-not (Test-Path $EnvFile)) { Write-Host "нет файла $EnvFile" -ForegroundColor Red; exit 1 }

$v = @{}
foreach ($l in Get-Content $EnvFile -Encoding UTF8) {
  if ($l -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') { $v[$Matches[1].ToLower()] = $Matches[2] }
}
$user = if ($Login) { $Login } elseif ($v['user']) { $v['user'] } else { "root" }
$pass = $v['pass']
$key = $v['key']
$port = if ($v['port']) { [int]$v['port'] } else { 22 }
if (-not $Host_) { $Host_ = if ($v['host']) { $v['host'] } else { "l2aes.ru" } }
if (-not $pass -and -not $key) { Write-Host "в .env нет ни pass, ни KEY" -ForegroundColor Red; exit 1 }

$HostKey = "SHA256:Sj5INWllQxFQ3a7FidI9GGq8jxD8ST16Bdml2Tj+/+4"
$plink = (Get-Command plink.exe -ErrorAction SilentlyContinue).Source
$pscp = (Get-Command pscp.exe -ErrorAction SilentlyContinue).Source
$puttygen = (Get-Command puttygen.exe -ErrorAction SilentlyContinue).Source

# plink работает со своими ключами (.ppk); open-ssh-ключ конвертируем на лету, а без puttygen
# уходим на системный ssh/scp, который понимает open-ssh формат
$ppk = $null
if ($key) {
  if (-not (Test-Path $key)) { Write-Host "нет файла ключа $key" -ForegroundColor Red; exit 1 }
  $key = (Resolve-Path $key).Path
  if ($key -match '\.ppk$') { $ppk = $key }
  elseif ($plink -and $puttygen) {
    $ppk = Join-Path $env:TEMP ("l2aes-" + [IO.Path]::GetFileNameWithoutExtension($key) + ".ppk")
    if (-not (Test-Path $ppk)) {
      Write-Host "конвертирую ключ в .ppk" -ForegroundColor Cyan
      & $puttygen $key -o $ppk | Out-Null
      if ($LASTEXITCODE -ne 0 -or -not (Test-Path $ppk)) { Write-Host "puttygen не сконвертировал ключ" -ForegroundColor Red; exit 1 }
    }
  }
}

$usePuTTY = $plink -and $pscp -and ($pass -or $ppk)
if ($usePuTTY) {
  $Base = @("-ssh", "-P", "$port", "-hostkey", $HostKey, "-batch")
  if ($ppk) { $Base += @("-i", $ppk) } else { $Base += @("-pw", $pass) }
  $Base += "$user@$Host_"
  function Invoke-Remote([string]$cmd) {
    $o = & $plink @Base $cmd 2>&1 | ForEach-Object { "$_" }
    return @{ code = $LASTEXITCODE; lines = $o }
  }
  function Get-Remote([string]$remotePath, [string]$dest) {
    $spec = "$user@${Host_}:$remotePath"
    $a = @("-P", "$port", "-hostkey", $HostKey, "-batch")
    if ($ppk) { $a += @("-i", $ppk) } else { $a += @("-pw", $pass) }
    & $pscp @a $spec $dest 2>&1 | ForEach-Object { "$_" } | Select-Object -Last 2
    return $LASTEXITCODE
  }
} else {
  $sshKey = if ($key) { $key } else { $null }
  if ($pass -and -not $sshKey) { Write-Host "без PuTTY пароль передать нечем — поставьте plink или дайте KEY" -ForegroundColor Red; exit 1 }
  function Invoke-Remote([string]$cmd) {
    $a = @("-p", "$port", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-n")
    if ($sshKey) { $a += @("-i", $sshKey) }
    $o = & ssh @a "$user@$Host_" $cmd 2>&1 | ForEach-Object { "$_" }
    return @{ code = $LASTEXITCODE; lines = $o }
  }
  function Get-Remote([string]$remotePath, [string]$dest) {
    $a = @("-P", "$port", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes")
    if ($sshKey) { $a += @("-i", $sshKey) }
    & scp @a "$user@${Host_}:$remotePath" $dest 2>&1 | ForEach-Object { "$_" } | Select-Object -Last 2
    return $LASTEXITCODE
  }
}

Write-Host "подключаюсь к $user@$Host_:$port" -ForegroundColor Cyan
$r = Invoke-Remote "id -un; hostname; docker ps --format '{{.Names}}' | tr '\n' ' '"
if ($r.code -ne 0) {
  Write-Host "доступ не проходит:" -ForegroundColor Red
  $r.lines | Where-Object { $_ -and $_ -notmatch '^\s*$' } | Select-Object -First 4 | ForEach-Object { Write-Host "  $_" }
  Write-Host "root на этом сервере принимает только ключ: в .env нужны USER=root и KEY=<путь к .ppk/.pem>" -ForegroundColor Yellow
  exit 1
}
$r.lines | Where-Object { $_ } | Select-Object -First 3 | ForEach-Object { Write-Host "  $_" }

if ($CheckOnly) {
  (Invoke-Remote "ls -la /opt/l2aes/backups | tail -n 12; df -h / | tail -1").lines |
    Where-Object { $_ } | ForEach-Object { Write-Host "  $_" }
  exit 0
}

if (-not $OutDir) { $OutDir = Join-Path $Repo "backups" }
$dest = Join-Path $OutDir ("l2aes_" + (Get-Date -Format "yyyy-MM-dd_HHmmss"))
New-Item -ItemType Directory -Force -Path $dest | Out-Null

if ($DownloadOnly) {
  Write-Host "скачиваю свежий ежедневный дамп" -ForegroundColor Cyan
  $latest = (Invoke-Remote "ls -1t /opt/l2aes/backups/db-*.dump 2>/dev/null | head -1").lines |
    Where-Object { $_ -match '^/opt' } | Select-Object -First 1
  if (-not $latest) { Write-Host "на сервере нет db-*.dump — cron backup.sh не настроен" -ForegroundColor Red; exit 1 }
  if ((Get-Remote $latest $dest) -ne 0) { Write-Host "не удалось скачать $latest" -ForegroundColor Red; exit 1 }
} else {
  Write-Host "запускаю backup-now.sh на сервере (только чтение)" -ForegroundColor Cyan
  $sh = [IO.File]::ReadAllText((Join-Path $Repo "selfhost\server\backup-now.sh")) -replace "`r`n", "`n"
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  if ($usePuTTY) {
    $a = $Base[0..($Base.Count - 2)] + @("sh -s") + $Base[-1]
    # скрипт уходит на stdin, лог остаётся локально
    $in = New-Object IO.StreamReader(new-object IO.MemoryStream([Text.Encoding]::UTF8.GetBytes($sh), $false))
    $out = & $plink -ssh -P $port -hostkey $HostKey -batch $(if ($ppk) { @("-i", $ppk) } else { @("-pw", $pass) }) "sh -s" "$user@$Host_" 2>&1
    $out | ForEach-Object { "$_" } | Tee-Object -FilePath (Join-Path $dest "remote.log") | Out-Null
  } else {
    $a = @("-p", "$port", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes")
    if ($sshKey) { $a += @("-i", $sshKey) }
    ($sh | & ssh @a "$user@$Host_" "sh -s") 2>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath (Join-Path $dest "remote.log") | Out-Null
  }
  $ErrorActionPreference = $prev
  $outLine = Select-String -Path (Join-Path $dest "remote.log") -Pattern '^OUT=(.+)$' | Select-Object -Last 1
  if (-not $outLine) { Write-Host "backup-now.sh не сообщил OUT= — см. remote.log" -ForegroundColor Red; Get-Content (Join-Path $dest "remote.log") | Select-Object -Last 12; exit 1 }
  $remoteDir = $outLine.Matches[0].Groups[1].Value.Trim()
  Write-Host "скачиваю $remoteDir" -ForegroundColor Cyan
  if ((Get-Remote "$remoteDir/*" $dest) -ne 0) { Write-Host "не удалось скачать $remoteDir" -ForegroundColor Red; exit 1 }
}

Write-Host "проверяю контрольные суммы" -ForegroundColor Cyan
$sums = Join-Path $dest "SHA256SUMS"
if (Test-Path $sums) {
  $bad = 0
  foreach ($line in (Get-Content $sums -Encoding UTF8)) {
    if ($line -notmatch '^([0-9a-f]{64})\s+\*?(.+)$') { continue }
    $h = $Matches[1]; $f = Join-Path $dest $Matches[2]
    if (-not (Test-Path $f)) { Write-Host "  нет файла $($Matches[2])" -ForegroundColor Red; $bad++; continue }
    if ((Get-FileHash $f -Algorithm SHA256).Hash.ToLower() -ne $h) { Write-Host "  не совпал хеш у $($Matches[2])" -ForegroundColor Red; $bad++ }
  }
  if ($bad) { Write-Host "копия НЕ прошла проверку ($bad файлов)" -ForegroundColor Red; exit 1 }
  Write-Host "  все хеши совпали" -ForegroundColor Green
} else {
  Write-Host "  нет SHA256SUMS — скачалось не всё" -ForegroundColor Yellow
}
Get-ChildItem $dest | ForEach-Object { Write-Host ("  {0,-20} {1:N1} МБ" -f $_.Name, ($_.Length / 1MB)) }
$counts = Join-Path $dest "row-counts.txt"
if (Test-Path $counts) {
  Write-Host "пользователей в копии:" -ForegroundColor Cyan
  Get-Content $counts -Encoding UTF8 | Select-String 'auth\.users|public\.members|public\.servers|public\.items|dkp_transactions' |
    ForEach-Object { Write-Host "  $_" }
}
Write-Host "готово: $dest" -ForegroundColor Green
Write-Host "не коммитить: backups/ в .gitignore, в дампе персональные данные игроков" -ForegroundColor Yellow
