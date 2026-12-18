<#
  One-time (and safe to re-run) setup that puts Grey Signal on your Cloudflare account:
  creates the database, applies the schema, deploys the Worker + website, sets your secrets and (optionally)
  attaches greysignal.uk.

    powershell -ExecutionPolicy Bypass -File setup.ps1
    powershell -ExecutionPolicy Bypass -File setup.ps1 -AttachDomain     # also route greysignal.uk + www to the Worker

  Needs Node.js 20+ and a free Cloudflare account. The domain must already be added to Cloudflare (its DNS on Cloudflare)
  for -AttachDomain.
#>
param([switch]$AttachDomain, [string]$DbName = 'grey-signal')

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$cfg = Join-Path $PSScriptRoot 'wrangler.jsonc'
$wr = Join-Path $PSScriptRoot 'node_modules\wrangler\bin\wrangler.js'
$placeholder = '00000000-0000-0000-0000-000000000000'

function Step($m) { Write-Host "`n== $m" -ForegroundColor Yellow }
function Wrangler { & node $wr @args; if ($LASTEXITCODE -ne 0) { throw "wrangler $($args -join ' ') failed" } }

# --- pure helpers (kept separate so they can be tested without touching Cloudflare) ---
function Set-DatabaseId([string]$path, [string]$id) {
  $t = [IO.File]::ReadAllText($path)
  if ($t -notmatch '"database_id":\s*"[0-9a-fA-F-]{36}"') { throw 'database_id not found in wrangler.jsonc' }
  [IO.File]::WriteAllText($path, [regex]::Replace($t, '("database_id":\s*")[0-9a-fA-F-]{36}(")', "`${1}$id`${2}"))
}
function Get-DatabaseId([string]$path) {
  if ([IO.File]::ReadAllText($path) -match '"database_id":\s*"([0-9a-fA-F-]{36})"') { return $Matches[1] }
}
function Add-DomainRoutes([string]$path, [string]$domain) {
  $t = [IO.File]::ReadAllText($path)
  if ($t -match '"routes"') { return }
  $routes = "  `"routes`": [`n    { `"pattern`": `"$domain`", `"custom_domain`": true },`n    { `"pattern`": `"www.$domain`", `"custom_domain`": true }`n  ],`n"
  [IO.File]::WriteAllText($path, [regex]::Replace($t, '("main":\s*"[^"]+",\r?\n)', "`${1}`n$routes"))
}
function New-Secret([int]$bytes = 24) {
  # Cryptographically secure (Get-Random is not)
  $buf = New-Object byte[] $bytes
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($buf) } finally { $rng.Dispose() }
  -join ($buf | ForEach-Object { '{0:x2}' -f $_ })
}
function Read-Plain([string]$prompt) {
  $s = Read-Host $prompt -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
function Set-Secret([string]$name, [string]$value) {
  $value | & node $wr secret put $name | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "could not set secret $name" }
}

if ($MyInvocation.InvocationName -eq '.') { return }   # dot-sourced for testing: stop after defining the helpers

Step 'Checking Node.js'
$nv = (& node -v) -replace '^v', ''
if ([version]($nv -replace '(\d+\.\d+\.\d+).*', '$1') -lt [version]'20.0.0') { throw "Node.js 20+ is required (found $nv)." }
if (-not (Test-Path $wr)) { Step 'Installing dependencies'; & npm.cmd install --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'npm install failed' } }

Step 'Signing in to Cloudflare (a browser window opens the first time)'
$who = (& node $wr whoami 2>&1 | Out-String)
if ($who -notmatch 'logged in|associated with') { Wrangler login }

Step 'Creating the database'
if ((Get-DatabaseId $cfg) -eq $placeholder) {
  $out = & node $wr d1 create $DbName 2>&1 | Out-String
  if ($out -notmatch '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') {
    Write-Host 'Database may already exist; looking it up...'
    $out = & node $wr d1 info $DbName 2>&1 | Out-String
  }
  if ($out -notmatch '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') { throw "Could not read the database id.`n$out" }
  Set-DatabaseId $cfg $Matches[1]
  Write-Host "Database id saved to wrangler.jsonc ($($Matches[1]))" -ForegroundColor Green
} else { Write-Host 'Database id already set.' }

Step 'Applying the database schema'
Wrangler d1 migrations apply $DbName --remote

if ($AttachDomain) {
  Step 'Attaching greysignal.uk'
  Add-DomainRoutes $cfg 'greysignal.uk'
}

Step 'Deploying the website and Worker'
Wrangler deploy

Step 'Setting your secrets'
$admin = Read-Plain 'Admin password for /admin (12+ characters)'
if ($admin.Length -lt 12) { throw 'The admin password must be at least 12 characters.' }
$rig = New-Secret
Write-Host 'PC app token generated and stored as a Cloudflare secret (not shown here).' -ForegroundColor Cyan
Write-Host '  Sign in to /admin and open Settings to copy the PC app setup code.'
$fwd = Read-Host 'Your Gmail address (copies of messages are forwarded here)'
Set-Secret 'ADMIN_PASSWORD' $admin
Set-Secret 'RIG_TOKEN' $rig
if ($fwd) { Set-Secret 'FORWARD_TO' $fwd.Trim().ToLower() }

Write-Host "`nDone. Your site is deployed." -ForegroundColor Green
Write-Host @"

Left to do in the Cloudflare dashboard (about 5 minutes):
  1. Email > Email Routing: enable for greysignal.uk, verify your Gmail as a destination address,
     then add a catch-all rule: action 'Send to a Worker' -> grey-signal.
  2. Email > Email Sending: onboard greysignal.uk (adds the DKIM record) so replies can be sent.
  3. On your PC: open Grey Signal Rig.exe and paste the connection code from https://greysignal.uk/admin/settings.
"@
