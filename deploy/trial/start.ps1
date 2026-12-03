# 시험 운영 시작 (Windows PowerShell)
#
#   powershell -ExecutionPolicy Bypass -File .\start.ps1          빌드 + 시작 + 계정 + 데모 데이터 + 주소 안내
#   powershell -ExecutionPolicy Bypass -File .\start.ps1 admin    운영자 계정을 하나 더 만들기
#   powershell -ExecutionPolicy Bypass -File .\start.ps1 demo     데모 데이터를 다시 넣기(이미 있는 것은 그대로 둠)
#
# 순서: DB 준비(init) -> 프로그램 시작 -> 운영자 계정 -> 데모 데이터 -> 주소 안내
#   데모 데이터는 운영자 계정이 있어야 들어갑니다. 데모 데이터가 실패해도 프로그램은 계속 켜져 있습니다.
#
# 필요한 것: Docker Desktop (실행 중이어야 함)
# 이 파일은 UTF-8(BOM 포함), 줄바꿈 CRLF 로 저장되어 있어야 한글이 깨지지 않습니다(.gitattributes).

param([string]$Mode = "")

Set-Location -Path $PSScriptRoot

if ($Mode -ne "" -and $Mode -ne "admin" -and $Mode -ne "demo") {
  Write-Host "알 수 없는 옵션: $Mode   사용법: .\start.ps1 [admin|demo]" -ForegroundColor Red
  exit 2
}

function Say($msg) { Write-Host ""; Write-Host "== $msg" -ForegroundColor Cyan }
function Warn($msg) { Write-Host ""; Write-Host "[주의] $msg" -ForegroundColor Yellow }
function Fail($msg) { Write-Host ""; Write-Host "[오류] $msg" -ForegroundColor Red; exit 1 }
function EnvGet($key) {
  if (-not (Test-Path .env)) { return "" }
  $line = Get-Content .env -Encoding UTF8 | Where-Object { $_ -match "^$key=" } | Select-Object -Last 1
  if (-not $line) { return "" }
  return ($line -replace "^$key=", "").Trim().Trim('"')
}
function IsVpnName($name) { return ($name -match "VPN|\bTAP\b|WireGuard|Tailscale|ZeroTier|OpenVPN|AnyConnect|FortiClient") }

# 1) Docker 확인
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Fail "Docker 가 없습니다. Docker Desktop 을 설치하세요: https://www.docker.com/products/docker-desktop/"
}
docker info *> $null
if ($LASTEXITCODE -ne 0) {
  Fail "Docker 가 꺼져 있습니다. Docker Desktop 을 실행하고 '실행 중(Engine running)'이 된 뒤 다시 시도하세요."
}

# 2) 설정 파일(.env) 준비 (BOM 없는 UTF-8, 줄바꿈 LF 로 저장)
if (-not (Test-Path .env)) {
  Say "설정 파일(.env) 만드는 중"
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $secret = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
  $lines = Get-Content .env.example -Encoding UTF8 | ForEach-Object {
    if ($_ -match "^IP_HASH_SECRET=") { "IP_HASH_SECRET=$secret" } else { $_ }
  }
  $text = (($lines | ForEach-Object { $_.TrimEnd("`r") }) -join "`n") + "`n"
  [IO.File]::WriteAllText((Join-Path $PSScriptRoot ".env"), $text, (New-Object Text.UTF8Encoding $false))
}
$s = EnvGet "IP_HASH_SECRET"
if ($s -eq "" -or $s -eq "CHANGE_ME") {
  Fail ".env 의 IP_HASH_SECRET 이 비어 있습니다. .env 를 지우고 다시 실행하면 자동으로 채워집니다."
}

$port = EnvGet "TRIAL_PORT"
if ($port -eq "") { $port = "3000" }

# 동영상 변환 CPU 상한: .env 에 값이 없으면 Docker 에 준 CPU 수에 맞춤(3개 이상 -> 2.0, 그 밖 -> 1.0)
if ((EnvGet "WORKER_CPUS") -eq "" -and -not $env:WORKER_CPUS) {
  $ncpu = 0
  $raw = ((docker info --format "{{.NCPU}}" 2>$null) | Out-String).Trim()
  if (-not [int]::TryParse($raw, [ref]$ncpu)) { $ncpu = 0 }
  if ($ncpu -ge 3) { $env:WORKER_CPUS = "2.0" } else { $env:WORKER_CPUS = "1.0" }
}

# 3) 이 PC 의 와이파이(LAN) 주소 찾기
#    기본 게이트웨이(인터넷으로 나가는 길)가 있는 켜진 어댑터 중에서 고릅니다.
#    VPN 처럼 보이는 어댑터(VPN/TAP/WireGuard/Tailscale 등)는 건너뜁니다.
$lanIp = ""
try {
  $cands = @(Get-NetIPConfiguration -ErrorAction Stop | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq "Up" })
  foreach ($c in $cands) {
    $label = "$($c.InterfaceAlias) $($c.InterfaceDescription)"
    if (IsVpnName $label) {
      Warn "VPN 으로 보이는 연결($($c.InterfaceAlias))은 건너뜁니다. 휴대폰에서 안 열리면 VPN 을 끄고 다시 실행하세요."
      continue
    }
    $addr = @($c.IPv4Address | Where-Object { $_.IPAddress -notlike "169.254.*" })
    if ($addr.Count -gt 0) { $lanIp = $addr[0].IPAddress; break }
  }
} catch { $lanIp = "" }

if ((EnvGet "APP_ORIGIN") -eq "" -and -not $env:APP_ORIGIN) {
  if ($lanIp) { $env:APP_ORIGIN = "http://${lanIp}:$port" } else { $env:APP_ORIGIN = "http://localhost:$port" }
}
$origin = if ($env:APP_ORIGIN) { $env:APP_ORIGIN } else { EnvGet "APP_ORIGIN" }

function PrintOrigin {
  Write-Host ""
  Write-Host "  ************************************************************" -ForegroundColor Green
  Write-Host "    QR 코드에 들어가는 주소: $origin" -ForegroundColor Green
  Write-Host "  ************************************************************" -ForegroundColor Green
  if ($origin -match "localhost|127\.0\.0\.1") {
    Write-Host "  [주의] 이 주소는 이 PC 에서만 열립니다. 휴대폰으로 QR 을 찍어 보려면" -ForegroundColor Yellow
    Write-Host "         PC 의 와이파이 주소를 찾지 못한 것이니 아래처럼 직접 적어 주세요." -ForegroundColor Yellow
  }
  Write-Host "  주소가 틀렸으면(예: 휴대폰에서 안 열림) deploy\trial\.env 에"
  Write-Host "    APP_ORIGIN=http://<이 PC 의 와이파이 주소>:$port"
  Write-Host "  처럼 적고 start.ps1 을 다시 실행하세요. 비워 두면 자동으로 찾습니다."
}

Say "이 PC 의 주소 확인"
PrintOrigin

# 4) 빌드 + 시작 (처음에는 10~20분 걸릴 수 있음)
Say "프로그램을 만들고 시작합니다. 처음에는 오래 걸립니다(10~20분)."
docker compose up -d --build
if ($LASTEXITCODE -ne 0) {
  docker compose ps -a
  docker compose logs --tail=60 init
  Fail "시작하지 못했습니다. 'init' 에서 멈췄다면 DB 준비(마이그레이션) 문제입니다. 위 기록을 Claude Code 나 담당자에게 보여 주세요."
}

# 5) 준비될 때까지 기다리기 (최대 5분)
Say "준비될 때까지 기다리는 중"
$ok = $false
for ($i = 0; $i -lt 60; $i++) {
  try {
    $r = Invoke-WebRequest -Uri "http://localhost:$port/api/health" -UseBasicParsing -TimeoutSec 3
    if ($r.StatusCode -eq 200) { $ok = $true; break }
  } catch { }
  Start-Sleep -Seconds 5
}
if (-not $ok) {
  docker compose ps -a
  docker compose logs --tail=60 init app
  Fail "5분 안에 준비되지 않았습니다. 위 기록을 Claude Code 나 담당자에게 보여 주세요."
}

# 6) 운영자 계정
$dbUser = EnvGet "POSTGRES_USER"; if ($dbUser -eq "") { $dbUser = "m15trial" }
$dbName = EnvGet "POSTGRES_DB"; if ($dbName -eq "") { $dbName = "m15trial" }
function CountAdmins {
  $n = (docker compose exec -T postgres psql -U $dbUser -d $dbName -tAc "select count(*) from users where role='ADMIN'" 2>$null) | Out-String
  $n = $n.Trim()
  if ($n -match "^[0-9]+$") { return $n } else { return "?" }
}
$admins = CountAdmins

$extra = @()
if ($Mode -eq "admin") { $extra = @("--force-additional") }
if ($Mode -eq "admin" -or $admins -eq "0") {
  Say "운영자(관리자) 계정 만들기 - 이메일, 이름, 비밀번호(영문+숫자 10자 이상)를 물어봅니다"
  Write-Host "   (비밀번호는 입력해도 화면에 보이지 않는 것이 정상입니다)"
  Write-Host ""
  Write-Host "   [알림톡 확인용 휴대폰 번호] 시험 운영에서는 알림톡이 실제로 가지 않고 /admin/outbox 에 쌓입니다."
  Write-Host "   이때 휴대폰 번호가 있는 직원 계정 앞으로 간 알림톡만 보입니다. 다른 직원 계정도"
  Write-Host "   운영자 화면 /admin/accounts 에서 번호를 넣어 두세요. 실제 번호 대신 010-0000-1234 같은"
  Write-Host "   가짜 번호를 쓰면 됩니다(시험 운영은 아무것도 발송하지 않습니다)."
  $adminPhone = ""
  if ($env:ADMIN_PHONE) { $adminPhone = $env:ADMIN_PHONE } else { $adminPhone = Read-Host "   운영자 휴대폰 번호(가짜 번호 가능, 비워 두면 없음)" }
  $adminPhone = "$adminPhone".Trim()
  docker compose exec -e "ADMIN_PHONE=$adminPhone" app node dist/admin-create.js @extra
  if ($LASTEXITCODE -ne 0) {
    Warn "운영자 계정을 만들지 못했습니다. 위 메시지를 확인하고 '.\start.ps1 admin' 으로 다시 시도하세요. (프로그램은 켜져 있습니다)"
  }
  $admins = CountAdmins
}

# 7) 데모 데이터 (운영자 계정이 있어야 함, 처음 한 번만 / .\start.ps1 demo 는 다시 실행)
$demoFlag = if ($env:TRIAL_DEMO) { $env:TRIAL_DEMO } else { EnvGet "TRIAL_DEMO" }
$demoMarker = "/app/storage/.trial-demo-done"
$demoLog = "/app/storage/.trial-demo-accounts.txt"
# 결과(계정 목록, 한 번만 나오는 비밀번호)를 저장 공간에 덧붙여 남기고 화면에도 보여 준다
$demoCmd = 'out=/var/tmp/m15media/trial-demo.out; node dist/trial-demo.js > $out 2>&1; rc=$?; cat $out; { echo ---; date; cat $out; } >> ' + $demoLog + '; rm -f $out; exit $rc'
$demoState = "off"
if ($Mode -eq "demo" -or $demoFlag -eq "1") {
  $doneBefore = $false
  if ($Mode -ne "demo") {
    docker compose exec -T app test -f $demoMarker 2>$null
    if ($LASTEXITCODE -eq 0) { $doneBefore = $true }
  }
  if ($doneBefore) {
    $demoState = "done-before"
  } elseif ($admins -eq "0") {
    $demoState = "no-admin"
    Warn "운영자 계정이 없어서 데모 데이터를 넣지 않았습니다. '.\start.ps1 admin' 으로 운영자 계정을 만든 뒤 '.\start.ps1 demo' 를 실행하세요. (프로그램은 켜져 있습니다)"
  } else {
    Say "데모 데이터 넣는 중 (예시 매물, 매장, 체험용 계정, 자동 번역/통계/마이페이지 기능 켜기)"
    Write-Host "   아래에 나오는 체험용 계정과 비밀번호를 메모하세요."
    docker compose exec -T app sh -c $demoCmd
    if ($LASTEXITCODE -eq 0) {
      docker compose exec -T app sh -c "date > $demoMarker"
      $demoState = "ok"
    } else {
      $demoState = "failed"
      Warn "데모 데이터를 넣지 못했습니다. 위 메시지를 Claude Code 나 담당자에게 보여 주세요. 프로그램은 켜져 있으며 빈 상태로 써 볼 수 있습니다. 다시 시도: .\start.ps1 demo"
    }
  }
}

# 8) 접속 주소 안내
Say "시험 운영이 시작되었습니다"
Write-Host "  이 PC 에서:            http://localhost:$port"
Write-Host "  운영자 화면:           http://localhost:$port/admin"
Write-Host "  직원 계정, 휴대폰 번호: http://localhost:$port/admin/accounts"
if ($lanIp) { Write-Host "  같은 와이파이 휴대폰:   http://${lanIp}:$port" }
PrintOrigin
Write-Host ""
if ($demoState -eq "ok" -or $demoState -eq "done-before") { Write-Host "  데모 계정 목록 다시 보기: docker compose exec app cat $demoLog" }
if ($demoState -eq "failed" -or $demoState -eq "no-admin") { Write-Host "  데모 데이터: 아직 없음 -> 문제 해결 후 .\start.ps1 demo" }
Write-Host "  동영상은 올린 뒤 변환에 몇 분 걸릴 수 있습니다(PC 성능에 따라 다름)."
Write-Host "  멈추기:              docker compose stop"
Write-Host "  다시 시작:           powershell -ExecutionPolicy Bypass -File .\start.ps1"
Write-Host "  모두 지우기(주의):    docker compose down -v   (시험 데이터가 전부 삭제됩니다)"
