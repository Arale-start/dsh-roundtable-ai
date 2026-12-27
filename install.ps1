param(
  [Alias('Profile')]
  [string]$ProfileName = $(if ($env:DSH_PROFILE) { $env:DSH_PROFILE } else { 'desktop' })
)

$ErrorActionPreference = 'Stop'
$spec = 'https://github.com/Arale-start/dsh-roundtable-ai/archive/refs/heads/main.tar.gz'

# pnpm/node do not always follow the Windows system proxy; reuse it when no
# explicit proxy environment is present. This is a no-op on direct connections.
if (-not $env:HTTPS_PROXY -and -not $env:HTTP_PROXY) {
  try {
    $inet = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
    if ($inet.ProxyEnable -and $inet.ProxyServer) {
      $proxy = $inet.ProxyServer
      if ($proxy -notmatch '^[a-zA-Z]+://') { $proxy = "http://$proxy" }
      $env:HTTP_PROXY = $proxy
      $env:HTTPS_PROXY = $proxy
      $env:NO_PROXY = '127.0.0.1,localhost'
    }
  } catch {
    # Proxy detection is best-effort; install still runs without it.
  }
}

function Find-Dsh {
  $command = Get-Command dsh -ErrorAction SilentlyContinue
  if ($command -and $command.Source) { return $command.Source }
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'),
    (Join-Path $env:ProgramFiles 'DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd')
  )
  if (${env:ProgramFiles(x86)}) {
    $candidates += (Join-Path ${env:ProgramFiles(x86)} 'DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd')
  }
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
  }
  return $null
}

$dsh = Find-Dsh
if (-not $dsh) {
  Write-Error 'DeepSeek Harness "dsh" command was not found. Install DeepSeek Harness first, or use Plugins > Add plugin and select the plugin directory.'
  exit 1
}

Write-Host "Installing Roundtable AI (dsh-roundtable-ai) into DSH profile '$ProfileName' ..."
& $dsh plugin --profile $ProfileName add $spec
if ($LASTEXITCODE -ne 0) { throw "DSH plugin add failed (exit $LASTEXITCODE)." }

$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
$profileManifest = Join-Path $dshHome "profiles\$ProfileName\package.json"
$installed = $false
if (Test-Path -LiteralPath $profileManifest) {
  try {
    $manifest = Get-Content -LiteralPath $profileManifest -Raw | ConvertFrom-Json
    $deps = $manifest.dependencies
    $bundles = $manifest.dsh.profile.bundles
    $installed = ($deps.PSObject.Properties.Name -contains 'dsh-roundtable-ai') -and ($bundles -contains 'dsh-roundtable-ai')
  } catch {
    $installed = $false
  }
}

if (-not $installed) {
  Write-Host 'The install command did not produce the expected profile state. Check the output above, or use Plugins > Add plugin in DSH.'
  exit 1
}

Write-Host 'Roundtable AI plugin is installed and enabled in the profile.'
Write-Host 'Restart DeepSeek Harness (or refresh the Plugins page); the sidebar will show the plugin entry.'
