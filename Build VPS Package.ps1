param([string]$Output = '', [string]$Origin = 'https://greysignal.uk')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$stage = Join-Path $root 'dist\vps-package'
if (-not $Output) { $Output = Join-Path $root 'Grey Signal VPS.zip' }

& (Join-Path $root 'site\build.ps1') -Origin $Origin

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null
foreach ($dir in 'server', 'site', 'deploy', 'docs') {
  New-Item -ItemType Directory -Force (Join-Path $stage $dir) | Out-Null
}

Copy-Item (Join-Path $root 'server\src') (Join-Path $stage 'server\src') -Recurse
Copy-Item (Join-Path $root 'server\package.json') (Join-Path $stage 'server')
Copy-Item (Join-Path $root 'server\package-lock.json') (Join-Path $stage 'server')
Copy-Item (Join-Path $root 'server\Dockerfile') (Join-Path $stage 'server')
Copy-Item (Join-Path $root 'site\*') (Join-Path $stage 'site') -Recurse -Force
Get-ChildItem -LiteralPath (Join-Path $root 'deploy') -Force -File |
  Where-Object { $_.Name -ne '.env' -and $_.Name -notlike '*.bak' } |
  Copy-Item -Destination (Join-Path $stage 'deploy') -Force
# Linux needs LF line endings: CRLF breaks shell scripts and puts a hidden \r into .env values.
Get-ChildItem -LiteralPath (Join-Path $stage 'deploy') -Force -File | ForEach-Object {
  $text = [IO.File]::ReadAllText($_.FullName)
  [IO.File]::WriteAllText($_.FullName, $text.Replace("`r`n", "`n"), (New-Object Text.UTF8Encoding $false))
}
Copy-Item (Join-Path $root 'docs\*') (Join-Path $stage 'docs') -Recurse -Force
Copy-Item (Join-Path $root 'README.txt') $stage

if (Test-Path $Output) { Remove-Item $Output -Force }
# Write entries with forward slashes (Compress-Archive in Windows PowerShell uses backslashes, which Linux tools mis-handle).
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($Output, 'Create')
try {
  Get-ChildItem -LiteralPath $stage -Recurse -File -Force | ForEach-Object {
    $rel = $_.FullName.Substring($stage.Length + 1).Replace('\', '/')
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [IO.Compression.CompressionLevel]::Optimal)
  }
} finally { $zip.Dispose() }
Remove-Item $stage -Recurse -Force
Write-Host ("VPS package: {0} ({1:N1} MB)" -f $Output, ((Get-Item $Output).Length / 1MB))
