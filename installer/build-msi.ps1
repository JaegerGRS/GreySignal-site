# Builds a lightweight per-user MSI for the Windows pairing/rig companion.
param([string]$Version = ('1.{0}.{1}' -f [math]::Min(254, [int]((Get-Date) - [datetime]'2026-10-01').TotalDays), [int](Get-Date).TimeOfDay.TotalMinutes))
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$dist = Join-Path $root 'dist'
$obj = Join-Path $here 'obj'
$wix = Join-Path $here 'tools\wix'

if (-not (Test-Path (Join-Path $wix 'candle.exe'))) {
  Write-Host 'Downloading the WiX build toolkit once (about 40 MB)...'
  New-Item -ItemType Directory -Force (Join-Path $here 'tools') | Out-Null
  $zip = Join-Path $here 'tools\wix.zip'
  Invoke-WebRequest 'https://github.com/wixtoolset/wix3/releases/download/wix3141rtm/wix314-binaries.zip' -OutFile $zip -UseBasicParsing
  Expand-Archive $zip $wix -Force
  Remove-Item $zip
}

foreach ($f in 'Grey Signal.exe', 'logo.ico') {
  if (-not (Test-Path (Join-Path $dist $f))) { throw "dist\$f is missing: run app\build.cmd" }
}

Remove-Item (Join-Path $dist 'docs') -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory (Join-Path $dist 'docs') | Out-Null
Copy-Item (Join-Path $root 'docs\*') (Join-Path $dist 'docs') -Recurse -Force
Copy-Item (Join-Path $root 'README.txt') (Join-Path $dist 'docs\0-START-HERE.txt')

$ui = Join-Path $wix 'WixUIExtension.dll'
Remove-Item $obj -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory $obj | Out-Null
& (Join-Path $wix 'heat.exe') dir (Join-Path $dist 'docs') -cg DocsFiles -dr DOCSDIR -srd -gg -sreg -scom -sfrag -var var.DocsSrc -out (Join-Path $obj 'docs.wxs') | Out-Null
if ($LASTEXITCODE) { throw 'heat (docs) failed' }

& (Join-Path $wix 'candle.exe') -nologo -arch x64 -ext $ui "-dVersion=$Version" "-dDist=$dist" "-dDocsSrc=$(Join-Path $dist 'docs')" `
  -out "$obj\\" (Join-Path $here 'Product.wxs') (Join-Path $obj 'docs.wxs')
if ($LASTEXITCODE) { throw 'candle failed' }

$msi = Join-Path $root 'Grey Signal Setup.msi'
Push-Location $here
& (Join-Path $wix 'light.exe') -nologo -ext $ui -sice:ICE38 -sice:ICE64 -sice:ICE91 -cultures:en-us -out $msi (Join-Path $obj 'Product.wixobj') (Join-Path $obj 'docs.wixobj')
$code = $LASTEXITCODE
Pop-Location
if ($code) { throw 'light failed' }
Remove-Item $obj -Recurse -Force
Remove-Item (Join-Path $root 'Grey Signal Setup.wixpdb') -ErrorAction SilentlyContinue
Write-Host ("Built: {0} ({1:N0} MB; companion only, Ubuntu hosts the site)" -f $msi, ((Get-Item $msi).Length / 1MB))
