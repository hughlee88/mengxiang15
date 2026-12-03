# 시험 운영 시작 (Windows PowerShell)
#
#   powershell -ExecutionPolicy Bypass -File .\start.ps1          빌드 + 시작 + 계정 + 주소 안내
#   powershell -ExecutionPolicy Bypass -File .\start.ps1 admin    운영자 계정을 하나 더 만들기
#
# 필요한 것: Docker Desktop (실행 중이어야 함)
# 이 파일은 UTF-8(BOM 포함)으로 저장되어 있어야 한글이 깨지지 않습니다.

param([string]$Mode = "")

Set-Location -Path $PSScriptRoot

function Say($msg) { Write-Host ""; Write-Host "== $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host ""; Write-Host "[오류] $msg" -ForegroundColor Red; exit 1 }
function EnvGet($key) {
  if (-not (Test-Path .env)) { return "" }
  $line = Get-Content .env -Encoding UTF8 | Where-Object { $_ -match "^$key=" } | Select-Object -Last 1
  if (-not $line) { return "" }
  return ($line -replace "^$key=", "").Trim().Trim('"')
}

# 1) Docker 확인
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Fail "Docker 가 없습니다. Docker Desktop 을 설치하세요: https://www.docker.com/products/docker-desktop/"
}
docker info *> $null
if ($LASTEXITCODE -ne 0) {
  Fail "Docker 가 꺼져 있습니다. Docker Desktop 을 실행하고 '실행 중(Engine running)'이 된 뒤 다시 시도하세요."
}

# 2) 설정 파일(.env) 준비 (BOM 없는 UTF-8 로 저장)
if (-not (Test-Path .env)) {
  Say "설정 파일(.env) 만드는 중"
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $secret = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
  $lines = Get-Content .env.example -Encoding UTF8 | ForEach-Object {
    if ($_ -match "^IP_HASH_SECRET=") { "IP_HASH_SECRET=$secret" } else { $_ }
  }
  [IO.File]::WriteAllLines((Join-Path $PSScriptRoot ".env"), [string[]]$lines, (New-Object Text.UTF8Encoding $false))
}
$s = EnvGet "IP_HASH_SECRET"
if ($s -eq "" -or $s -eq "CHANGE_ME") {
  Fail ".env 의 IP_HASH_SECRET 이 비어 있습니다. .env 를 지우고 다시 실행하면 자동으로 채워집니다."
}

$port = EnvGet "TRIAL_PORT"
if ($port -eq "") { $port = "3000" }

# 3) 이 PC 의 와이파이(LAN) 주소 찾기
$lanIp = ""
try {
  $cfg = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq "Up" } | Select-Object -First 1
  if ($cfg) { $lanIp = @($cfg.IPv4Address)[0].IPAddress }
} catch { $lanIp = "" }

if ((EnvGet "APP_ORIGIN") -eq "" -and -not $env:APP_ORIGIN) {
  if ($lanIp) { $env:APP_ORIGIN = "http://${lanIp}:$port" } else { $env:APP_ORIGIN = "http://localhost:$port" }
}
$origin = if ($env:APP_ORIGIN) { $env:APP_ORIGIN } else { EnvGet "APP_ORIGIN" }

# 4) 빌드 + 시작 (처음에는 10~20분 걸릴 수 있음)
Say "프로그램을 만들고 시작합니다. 처음에는 오래 걸립니다(10~20분)."
docker compose up -d --build
if ($LASTEXITCODE -ne 0) { Fail "시작하지 못했습니다. 위 기록을 Claude Code 나 담당자에게 보여 주세요." }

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
$admins = (docker compose exec -T postgres psql -U $dbUser -d $dbName -tAc "select count(*) from users where role='ADMIN'") | Out-String
$admins = $admins.Trim()

$extra = ""
if ($Mode -eq "admin") { $extra = "--force-additional" }
if ($extra -ne "" -or $admins -eq "0" -or $admins -eq "") {
  Say "운영자(관리자) 계정 만들기 - 이메일, 이름, 비밀번호(영문+숫자 10자 이상)를 물어봅니다"
  Write-Host "   (비밀번호는 입력해도 화면에 보이지 않는 것이 정상입니다)"
  docker compose exec app sh -c "if [ -f dist/admin-create.js ]; then exec node dist/admin-create.js $extra; else exec npm run --silent admin:create -- $extra; fi"
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[안내] 운영자 계정을 만들지 못했습니다. 위 메시지를 확인하고 '.\start.ps1 admin' 으로 다시 시도하세요." -ForegroundColor Yellow
  }
}

# 7) 접속 주소 안내
Say "시험 운영이 시작되었습니다"
Write-Host "  이 PC 에서:          http://localhost:$port"
Write-Host "  운영자 화면:         http://localhost:$port/admin"
if ($lanIp) { Write-Host "  같은 와이파이 휴대폰: http://${lanIp}:$port" }
Write-Host "  QR 코드에 들어가는 주소: $origin"
Write-Host ""
Write-Host "  데모 계정 목록 보기:  docker compose logs init"
Write-Host "  멈추기:              docker compose stop"
Write-Host "  다시 시작:           powershell -ExecutionPolicy Bypass -File .\start.ps1"
Write-Host "  모두 지우기(주의):    docker compose down -v   (시험 데이터가 전부 삭제됩니다)"
