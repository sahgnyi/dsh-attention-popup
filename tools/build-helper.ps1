$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) {
  throw "The .NET Framework 4.x C# compiler was not found at $csc"
}

$gac = Join-Path $env:WINDIR 'Microsoft.NET\assembly'

function Find-GacAssembly([string]$name, [bool]$prefer64) {
  $roots = @()
  if ($prefer64) { $roots += 'GAC_64' }
  $roots += 'GAC_MSIL'
  foreach ($rootName in $roots) {
    $packageDir = Join-Path (Join-Path $gac $rootName) $name
    if (-not (Test-Path -LiteralPath $packageDir)) { continue }
    $hit = Get-ChildItem -LiteralPath $packageDir -Recurse -Filter "$name.dll" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($hit) { return $hit.FullName }
  }
  throw "The .NET Framework assembly $name was not found in the GAC"
}

$presentationFramework = Find-GacAssembly 'PresentationFramework' $false
$presentationCore = Find-GacAssembly 'PresentationCore' $true
$windowsBase = Find-GacAssembly 'WindowsBase' $false
$systemXaml = Find-GacAssembly 'System.Xaml' $false
$frameworkDir = Split-Path -Parent $csc
$webExtensions = Join-Path $frameworkDir 'System.Web.Extensions.dll'
$systemWeb = Join-Path $frameworkDir 'System.Web.dll'
if (-not (Test-Path -LiteralPath $webExtensions)) { throw "System.Web.Extensions.dll was not found at $webExtensions" }
if (-not (Test-Path -LiteralPath $systemWeb)) { throw "System.Web.dll was not found at $systemWeb" }

$outDir = Join-Path $root 'bin'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$outFile = Join-Path $outDir 'attention-popup.exe'
$source = Join-Path $root 'native\AttentionPopup.cs'
$manifest = Join-Path $root 'native\app.manifest'

$arguments = @(
  '/nologo',
  '/target:winexe',
  '/platform:x64',
  '/optimize+',
  '/codepage:65001',
  "/win32manifest:$manifest",
  "/out:$outFile",
  '/reference:System.dll',
  '/reference:System.Core.dll',
  '/reference:System.Drawing.dll',
  '/reference:System.Windows.Forms.dll',
  "/reference:$presentationFramework",
  "/reference:$presentationCore",
  "/reference:$windowsBase",
  "/reference:$systemXaml",
  "/reference:$webExtensions",
  "/reference:$systemWeb",
  $source
)

& $csc @arguments
if ($LASTEXITCODE -ne 0) {
  throw "csc failed with exit code $LASTEXITCODE"
}
Get-Item -LiteralPath $outFile | Select-Object FullName, Length, LastWriteTime
