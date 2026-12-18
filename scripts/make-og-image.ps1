<#
.SYNOPSIS
  Generates the share image and icon PNGs for the public site.
.DESCRIPTION
  Writes into site\:
    assets\og-image.png   1200x630 share card, composed from assets\logo.png
    favicon-32.png        32x32 reticle icon (matches site\favicon.svg)
    apple-touch-icon.png  180x180 reticle icon
  Uses System.Drawing only; no network access. Re-run after changing the logo or colours.
  Run from the repo root:
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\make-og-image.ps1
#>
[CmdletBinding()]
param(
    [string]$SiteDir = '',
    [string]$Tagline = 'Tactical shooters and FPS',
    [string]$Domain = 'greysignal.uk'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

if (-not $SiteDir) { $SiteDir = Join-Path (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)) 'site' }
$site = (Resolve-Path -LiteralPath $SiteDir).Path

$script:Ink     = [System.Drawing.ColorTranslator]::FromHtml('#101113')
$script:Panel   = [System.Drawing.ColorTranslator]::FromHtml('#191a1d')
$script:Paper   = [System.Drawing.ColorTranslator]::FromHtml('#f2f0e9')
$script:Muted   = [System.Drawing.ColorTranslator]::FromHtml('#a7a7a6')
$script:Signal  = [System.Drawing.ColorTranslator]::FromHtml('#ff5a1f')
$script:Orange  = [System.Drawing.ColorTranslator]::FromHtml('#ff744b')

function New-Canvas {
    param([int]$Width, [int]$Height)
    $bmp = New-Object System.Drawing.Bitmap -ArgumentList $Width, $Height, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear($script:Ink)
    return [pscustomobject]@{ Bitmap = $bmp; Graphics = $g }
}

# Reticle icon on a 64-unit grid, mirrored in site\favicon.svg.
function Draw-Reticle {
    param($Graphics, [double]$Size)
    $k = $Size / 64.0
    $bg = New-Object System.Drawing.SolidBrush -ArgumentList $script:Ink
    $Graphics.FillRectangle($bg, 0, 0, [single]$Size, [single]$Size)
    $bg.Dispose()
    $ring = New-Object System.Drawing.Pen -ArgumentList $script:Signal, ([single](4 * $k))
    $Graphics.DrawEllipse($ring, [single](14 * $k), [single](14 * $k), [single](36 * $k), [single](36 * $k))
    $ring.Dispose()
    $tick = New-Object System.Drawing.Pen -ArgumentList $script:Paper, ([single](3 * $k))
    $tick.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $tick.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $Graphics.DrawLine($tick, [single](32 * $k), [single](4 * $k), [single](32 * $k), [single](16 * $k))
    $Graphics.DrawLine($tick, [single](32 * $k), [single](48 * $k), [single](32 * $k), [single](60 * $k))
    $Graphics.DrawLine($tick, [single](4 * $k), [single](32 * $k), [single](16 * $k), [single](32 * $k))
    $Graphics.DrawLine($tick, [single](48 * $k), [single](32 * $k), [single](60 * $k), [single](32 * $k))
    $tick.Dispose()
    $dot = New-Object System.Drawing.SolidBrush -ArgumentList $script:Signal
    $Graphics.FillEllipse($dot, [single](27 * $k), [single](27 * $k), [single](10 * $k), [single](10 * $k))
    $dot.Dispose()
}

function Save-Icon {
    param([int]$Size, [string]$Path)
    $c = New-Canvas -Width $Size -Height $Size
    Draw-Reticle -Graphics $c.Graphics -Size $Size
    $c.Graphics.Dispose()
    $c.Bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    $c.Bitmap.Dispose()
}

function Save-OgImage {
    param([string]$LogoPath, [string]$Path)
    $c = New-Canvas -Width 1200 -Height 630
    $g = $c.Graphics

    $panel = New-Object System.Drawing.SolidBrush -ArgumentList $script:Panel
    $g.FillRectangle($panel, [single]0, [single]0, [single]1200, [single]630)
    $panel.Dispose()

    $logo = [System.Drawing.Image]::FromFile($LogoPath)
    try {
        $g.DrawImage($logo, [System.Drawing.Rectangle]::new(120, 165, 300, 300))
    } finally {
        $logo.Dispose()
    }

    $barRect = New-Object System.Drawing.RectangleF -ArgumentList ([single]0), ([single]618), ([single]1200), ([single]12)
    $bar = New-Object System.Drawing.Drawing2D.LinearGradientBrush -ArgumentList $barRect, $script:Signal, $script:Orange, ([single]0)
    $g.FillRectangle($bar, $barRect)
    $bar.Dispose()

    $fontName = New-Object System.Drawing.Font -ArgumentList 'Segoe UI', ([single]96), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $fontTag  = New-Object System.Drawing.Font -ArgumentList 'Segoe UI', ([single]40), ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
    $fontUrl  = New-Object System.Drawing.Font -ArgumentList 'Segoe UI', ([single]36), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $brushPaper = New-Object System.Drawing.SolidBrush -ArgumentList $script:Paper
    $brushMuted = New-Object System.Drawing.SolidBrush -ArgumentList $script:Muted
    $brushSignal = New-Object System.Drawing.SolidBrush -ArgumentList $script:Signal

    $g.DrawString('GREY SIGNAL', $fontName, $brushPaper, [single]480, [single]200)
    $g.DrawString($Tagline, $fontTag, $brushMuted, [single]484, [single]318)
    $g.DrawString($Domain, $fontUrl, $brushSignal, [single]484, [single]400)

    $fontName.Dispose(); $fontTag.Dispose(); $fontUrl.Dispose()
    $brushPaper.Dispose(); $brushMuted.Dispose(); $brushSignal.Dispose()
    $g.Dispose()
    $c.Bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    $c.Bitmap.Dispose()
}

Save-OgImage -LogoPath (Join-Path $site 'assets\logo.png') -Path (Join-Path $site 'assets\og-image.png')
Save-Icon -Size 180 -Path (Join-Path $site 'apple-touch-icon.png')
Save-Icon -Size 32 -Path (Join-Path $site 'favicon-32.png')
foreach ($f in @((Join-Path $site 'assets\og-image.png'), (Join-Path $site 'apple-touch-icon.png'), (Join-Path $site 'favicon-32.png'))) {
    '{0}  {1} bytes' -f $f, (Get-Item -LiteralPath $f).Length
}
