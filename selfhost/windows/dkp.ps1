# Локальный запуск DKP-сайта (RaidScout) на Windows.
#
#   start.cmd  - поднять базу, функции и сайт: http://localhost:5173
#   stop.cmd   - остановить всё; данные базы сохраняются
#   check.cmd  - автотест отметки по коду; сайт должен быть запущен
#   new-clan.cmd - разрешить создать ещё один клан (один раз); первый клан создаётся без этого
#
# Нужно: Node.js 20+, Docker Desktop. Git нужен только чтобы скачать код.
#
# Рабочая папка Supabase: %LOCALAPPDATA%\dkp-local. Путь без кириллицы нарочно:
# Docker монтирует оттуда функции в контейнер. Данные базы лежат в томах Docker.

param(
  [ValidateSet("start", "stop", "check", "new-clan")]
  [string]$Action = "start",
  [int]$Port = 5173
)

# Ошибки внешних программ проверяем по $LASTEXITCODE: в Windows PowerShell 5.1
# режим Stop обрывает скрипт на любой строке, которую программа пишет в stderr.
$ErrorActionPreference = "Continue"

$Repo       = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Work       = Join-Path $env:LOCALAPPDATA "dkp-local"
$CliVersion = "2.122.1"
$Project    = "dkp"
$SiteUrl    = "http://localhost:$Port"
$Origins    = "http://localhost:$Port,http://127.0.0.1:$Port"
$Exclude    = "studio,imgproxy,logflare,vector,supavisor"
$DbCtr      = "supabase_db_$Project"
$Sb         = Join-Path $Work "cli\node_modules\.bin\supabase.cmd"
$PidFile    = Join-Path $Work "functions.pid"
$RegFile    = Join-Path $Work "registry.txt"
$Utf8       = New-Object System.Text.UTF8Encoding $false

function Say($m)  { Write-Host "`n== $m" -ForegroundColor Cyan }
function Note($m) { Write-Host "   $m" -ForegroundColor DarkGray }
function Fail($m) { Write-Host "`nОШИБКА: $m" -ForegroundColor Red; exit 1 }

# PATH берём из реестра (программы могли поставить после открытия окна) и чистим:
# запись с лишней кавычкой ломает поиск программ в cmd.exe для всех записей после неё,
# а npm запускает через cmd.exe скрипты установки пакетов.
function Update-Path {
  $all = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
         [Environment]::GetEnvironmentVariable("Path", "User")
  $env:Path = (($all -split ";") | ForEach-Object { $_.Replace('"', '').Trim() } |
               Where-Object { $_ } | Select-Object -Unique) -join ";"
}

# Вывод cmd.exe и npm в UTF-8, иначе русские сообщения об ошибках нечитаемы
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

function Test-Docker {
  & docker info --format "{{.ServerVersion}}" *> $null
  return ($LASTEXITCODE -eq 0)
}

# Занятость порта сама по себе ничего не значит: на 5173 может жить vite из другого проекта,
# и проверка «порт слушается» открыла бы вместо стенда чужую сборку. "ours" — наш сайт.
function Test-SitePort {
  $pids = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty OwningProcess -Unique)
  if (-not $pids) { return "free" }
  foreach ($procId in $pids) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue
    if ($p -and $p.CommandLine -like "*$Repo*") { return "ours" }
  }
  $other = Get-CimInstance Win32_Process -Filter "ProcessId=$($pids[0])" -ErrorAction SilentlyContinue
  Fail "порт $Port занят не нашим процессом: $($other.Name) (pid $($pids[0]), $($other.ExecutablePath)). Запусти с другим портом: dkp.ps1 $Action -Port 5190"
}

function Invoke-Sb {
  Push-Location $Work
  try { & $Sb @args } finally { Pop-Location }
}

function Invoke-Psql {
  & docker exec -e PGPASSWORD=postgres -e "PGOPTIONS=-c client_min_messages=warning" $DbCtr `
    psql -h 127.0.0.1 -U postgres -d postgres -X @args
}

function Get-FunctionsProcess {
  if (-not (Test-Path $PidFile)) { return $null }
  $id = (Get-Content $PidFile -Raw).Trim()
  return Get-Process -Id $id -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq "powershell" }
}

function Assert-Tools {
  Update-Path
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Fail "не найден Node.js. Установите его и запустите снова: winget install -e --id OpenJS.NodeJS.LTS"
  }
  $nv = [version]((& node -v).Trim().TrimStart("v"))
  if ($nv.Major -lt 20) { Fail "нужен Node.js 20 или новее, сейчас $nv" }

  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Fail "не найден Docker. Установите Docker Desktop: winget install -e --id Docker.DockerDesktop"
  }
  if (-not (Test-Docker)) {
    $dd = Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"
    if (Test-Path $dd) { Say "Запускаю Docker Desktop"; Start-Process $dd }
    Note "жду Docker, до 3 минут..."
    for ($i = 0; $i -lt 36 -and -not (Test-Docker); $i++) { Start-Sleep -Seconds 5 }
    if (-not (Test-Docker)) {
      Fail "Docker не отвечает. Откройте Docker Desktop, дождитесь статуса Engine running и запустите снова."
    }
  }
}

function Start-Dkp {
  Assert-Tools
  New-Item -ItemType Directory -Force $Work | Out-Null

  # 1. Зависимости сайта: при первом запуске и после обновления package-lock.json
  $stamp = Join-Path $Repo "node_modules\.package-lock.json"
  if (-not (Test-Path $stamp) -or
      (Get-Item (Join-Path $Repo "package-lock.json")).LastWriteTime -gt (Get-Item $stamp).LastWriteTime) {
    Say "Ставлю зависимости сайта (npm ci, несколько минут)"
    Push-Location $Repo
    & npm.cmd ci --no-audit --no-fund
    $rc = $LASTEXITCODE
    Pop-Location
    if ($rc -ne 0) { Fail "npm ci не прошёл" }
  }

  # 2. Supabase CLI: ставится в рабочую папку, проект его не тянет
  $cliPkg = Join-Path $Work "cli\node_modules\supabase\package.json"
  $have = if (Test-Path $cliPkg) { (Get-Content $cliPkg -Raw | ConvertFrom-Json).version } else { "" }
  if ($have -ne $CliVersion) {
    Say "Ставлю Supabase CLI $CliVersion"
    $cliDir = Join-Path $Work "cli"
    New-Item -ItemType Directory -Force $cliDir | Out-Null
    & npm.cmd install --prefix $cliDir --no-audit --no-fund "supabase@$CliVersion"
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $Sb)) { Fail "не удалось поставить Supabase CLI" }
    & $Sb telemetry disable *> $null   # без анонимной статистики
  }

  # 3. Проект Supabase в рабочей папке (не в репозитории: там старые миграции)
  $cfg = Join-Path $Work "supabase\config.toml"
  if (-not (Test-Path $cfg)) {
    Say "Создаю проект Supabase в $Work"
    Push-Location $Work
    @("n", "n") | & $Sb init
    $rc = $LASTEXITCODE
    Pop-Location
    if ($rc -ne 0 -or -not (Test-Path $cfg)) { Fail "supabase init не прошёл" }
  }
  $t = [IO.File]::ReadAllText($cfg)
  $t = $t -replace '(?m)^project_id = ".*"', "project_id = `"$Project`""
  $t = $t -replace '(?m)^site_url = ".*"', "site_url = `"$SiteUrl`""
  $t = $t -replace '(?m)^additional_redirect_urls = \[.*\]', "additional_redirect_urls = [`"$SiteUrl`", `"http://127.0.0.1:$Port`"]"
  [IO.File]::WriteAllText($cfg, $t, $Utf8)

  # 4. Supabase. Если образы не качаются с public.ecr.aws, повторяем через docker.io
  #    и запоминаем выбор.
  if (Test-Path $RegFile) { $env:SUPABASE_INTERNAL_IMAGE_REGISTRY = (Get-Content $RegFile -Raw).Trim() }
  Say "Запускаю Supabase (в первый раз качает несколько ГБ образов, это долго)"
  Invoke-Sb start -x $Exclude
  if ($LASTEXITCODE -ne 0 -and -not $env:SUPABASE_INTERNAL_IMAGE_REGISTRY) {
    Note "повторяю через docker.io"
    $env:SUPABASE_INTERNAL_IMAGE_REGISTRY = "docker.io"
    Invoke-Sb start -x $Exclude
    if ($LASTEXITCODE -eq 0) { Set-Content -Encoding ascii $RegFile "docker.io" }
  }
  if ($LASTEXITCODE -ne 0) { Fail "Supabase не запустился, причина в сообщениях выше" }

  # 5. Схема базы, один раз. Файлы переводим в LF: git на Windows отдаёт их с CRLF.
  $has = Invoke-Psql -tAc "select to_regclass('public.checkin_sessions') is not null"
  if ("$has".Trim() -ne "t") {
    Say "Загружаю схему базы"
    foreach ($f in "schema.sql", "storage.sql") {
      $tmp = Join-Path $Work $f
      $sql = [IO.File]::ReadAllText((Join-Path $Repo "selfhost\db\$f")) -replace "`r`n", "`n"
      [IO.File]::WriteAllText($tmp, $sql, $Utf8)
      & docker cp $tmp "${DbCtr}:/tmp/$f"
      if ($LASTEXITCODE -ne 0) { Fail "не удалось скопировать $f в контейнер" }
      Invoke-Psql -1 -q -v ON_ERROR_STOP=1 -f "/tmp/$f" | Out-Null
      if ($LASTEXITCODE -ne 0) { Fail "не загрузился $f" }
    }
  }

  # 6. Функции сервера: собираем без внешних импортов, задаём адрес сайта
  Say "Собираю функции сервера"
  $fnDir = Join-Path $Work "supabase\functions"
  $out = & node (Join-Path $Repo "selfhost\tools\bundle_functions.mjs") $fnDir
  $out | Where-Object { $_ -like "FAILED*" } | ForEach-Object { Note $_ }
  foreach ($fn in "get-boss-guilds", "get-leaderboard", "get-attendance", "get-member-kills", "get-snapshots") {
    if (-not (Test-Path (Join-Path $fnDir "$fn\index.ts"))) { Fail "не собралась функция $fn" }
  }
  [IO.File]::WriteAllText((Join-Path $fnDir ".env"), "ALLOWED_ORIGINS=$Origins`n", $Utf8)

  if (-not (Get-FunctionsProcess)) {
    Say "Запускаю функции сервера в свёрнутом окне «DKP functions»"
    $cmd = "`$Host.UI.RawUI.WindowTitle = 'DKP functions'; Set-Location '$Work'; " +
           "& '$Sb' functions serve --no-verify-jwt --env-file 'supabase\functions\.env'"
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
    $p = Start-Process powershell.exe -ArgumentList "-NoProfile -NoExit -EncodedCommand $enc" `
      -WindowStyle Minimized -PassThru
    Set-Content -Encoding ascii $PidFile $p.Id
  }

  # 7. Адрес и ключ Supabase для сайта
  $vals = @{}
  foreach ($l in (Invoke-Sb status -o env)) {
    if ($l -match '^([A-Z_]+)="?([^"]*)"?$') { $vals[$Matches[1]] = $Matches[2] }
  }
  $key = if ($vals["PUBLISHABLE_KEY"]) { $vals["PUBLISHABLE_KEY"] } else { $vals["ANON_KEY"] }
  if (-not $vals["API_URL"] -or -not $key) { Fail "не удалось прочитать адрес и ключ из supabase status" }
  $envLocal = "# generated by selfhost/windows/dkp.ps1`n" +
              "VITE_SUPABASE_URL=$($vals["API_URL"])`n" +
              "VITE_SUPABASE_PUBLISHABLE_KEY=$key`n" +
              "VITE_SELF_HOSTED=true`n"
  [IO.File]::WriteAllText((Join-Path $Repo ".env.local"), $envLocal, $Utf8)

  # 8. Сайт
  $state = Test-SitePort
  if ($state -eq "ours") {
    Say "Сайт уже работает: $SiteUrl"
    Start-Process $SiteUrl
    return
  }
  Say "Сайт: $SiteUrl"
  Note "Это окно не закрывайте, пока пользуетесь сайтом. Остановить всё: stop.cmd"
  $Host.UI.RawUI.WindowTitle = "DKP site"
  Push-Location $Repo
  & npm.cmd run dev -- --port $Port --strictPort --open
  Pop-Location
}

function Stop-Dkp {
  Update-Path
  $p = Get-FunctionsProcess
  if ($p) { & taskkill.exe /PID $p.Id /T /F *> $null }
  if (Test-Path $PidFile) { Remove-Item $PidFile }

  # Только наш vite: по имени процесса можно убить чужой dev-сервер на том же порту
  Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
    ForEach-Object { Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)" -ErrorAction SilentlyContinue } |
    Where-Object { $_.Name -eq "node.exe" -and $_.CommandLine -like "*$Repo*" } |
    ForEach-Object { & taskkill.exe /PID $_.ProcessId /T /F *> $null }

  if ((Test-Path $Sb) -and (Test-Docker)) {
    Say "Останавливаю Supabase (данные сохраняются)"
    Invoke-Sb stop
  }
  Say "Остановлено"
}

function Test-Dkp {
  Update-Path
  if ((Test-SitePort) -ne "ours") { Fail "на порту $Port нет нашего сайта. Сначала: dkp.ps1 start -Port $Port, потом check" }

  $e2e = Join-Path $Work "e2e"
  if (-not (Test-Path (Join-Path $e2e "node_modules\playwright"))) {
    Say "Ставлю Playwright для автотеста (один раз)"
    New-Item -ItemType Directory -Force $e2e | Out-Null
    & npm.cmd install --prefix $e2e --no-audit --no-fund playwright
    if ($LASTEXITCODE -ne 0) { Fail "не удалось поставить Playwright" }
  }
  & (Join-Path $e2e "node_modules\.bin\playwright.cmd") install chromium
  if ($LASTEXITCODE -ne 0) { Fail "не удалось скачать Chromium для автотеста" }

  # Клан на сайте создаётся только при первом запуске: тесту разрешаем создать один свой,
  # а после теста возвращаем разрешение как было.
  $prev = "$(Invoke-Psql -tAc "select allow_new_server from public.selfhost_settings")".Trim()
  if ($prev -notin "t", "f") { Fail "в базе нет таблицы selfhost_settings: примените новые миграции (README, раздел про обновление)" }

  Say "Автотест: офицер, босс, убийство, привязка игрока, отметка по коду, очки, код приглашения"
  Note "создаёт тестовый клан «E2E Clan ...» и трёх пользователей @clan.test; после теста клан скрывается"
  $run = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString()
  $env:E2E_RUN = $run
  $env:NODE_PATH = Join-Path $e2e "node_modules"
  $env:BASE_URL = $SiteUrl
  Invoke-Psql -q -c "UPDATE public.selfhost_settings SET allow_new_server = true" | Out-Null
  Push-Location $e2e
  try {
    & node (Join-Path $Repo "selfhost\e2e\checkin.e2e.cjs")
    $rc = $LASTEXITCODE
  } finally {
    Pop-Location
    # Игроки видят на сайте список кланов: тестовый клан скрываем, как кнопка «Удалить сервер»
    # (deleted_at), данные остаются в базе.
    Invoke-Psql -q -c "UPDATE public.selfhost_settings SET allow_new_server = '$prev'; UPDATE public.servers SET deleted_at = now() WHERE name = 'E2E Clan $run' AND deleted_at IS NULL" | Out-Null
  }
  if ($rc -ne 0) { Fail "автотест не прошёл. Скриншоты: $e2e\e2e-officer-fail.png и e2e-player-fail.png" }
}

# Кланы создаются только при первом запуске, пока на сайте нет ни одного. Это разрешает
# создать ещё один: следующий созданный клан разрешение забирает.
function Open-NewClan {
  $running = "$(& docker inspect -f "{{.State.Running}}" $DbCtr 2>$null)".Trim()
  if ($running -ne "true") { Fail "база не запущена. Сначала start.cmd" }
  Invoke-Psql -q -v ON_ERROR_STOP=1 -c "UPDATE public.selfhost_settings SET allow_new_server = true" | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "не удалось: примените новые миграции (README, раздел про обновление)" }
  Say "Можно создать один новый клан"
  Note "войдите на сайт и выберите «Новый сервер» (или «Свой (пустой)» на стартовой странице)"
}

switch ($Action) {
  "start"    { Start-Dkp }
  "stop"     { Stop-Dkp }
  "check"    { Test-Dkp }
  "new-clan" { Open-NewClan }
}
