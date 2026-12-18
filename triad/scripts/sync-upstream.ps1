<#
.SYNOPSIS
Safely sync upstream/main into local main (fast-forward only) and dev (merge),
with strict clean-worktree enforcement, lockfile detection, gate verification,
and opt-in atomic push.
#>
[CmdletBinding()]
param(
  [string]$RepoPath = '',
  [string]$UpstreamRemote = 'upstream',
  [string]$OriginRemote = 'origin',
  [string]$MainBranch = 'main',
  [string]$DevBranch = 'dev',
  [string]$GateCommand = 'pnpm check:changed --base=main',
  [switch]$DryRun,
  [switch]$Push,
  [switch]$SkipInstall,
  [switch]$SkipGate,
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($RepoPath)) {
  $RepoPath = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
} else {
  $RepoPath = (Resolve-Path $RepoPath).Path
}

function Invoke-Git {
  param(
    [Parameter(Mandatory = $true)]
    [string[]]$GitArgs,
    [switch]$AllowFailure
  )
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & git -C $RepoPath @GitArgs 2>&1
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
  if (-not $AllowFailure -and $code -ne 0) {
    $joined = ($GitArgs -join ' ')
    $msg = ($output | Out-String).Trim()
    throw "git $joined failed (exit $code)`n$msg"
  }
  return [pscustomobject]@{
    ExitCode = $code
    Output = $output
  }
}

function Invoke-ShellStep {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Label,
    [Parameter(Mandatory = $true)]
    [string]$Command
  )
  Write-Host "==> ${Label}: $Command"
  Push-Location $RepoPath
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & powershell -NoProfile -ExecutionPolicy Bypass -Command $Command
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
    Pop-Location
  }
  if ($code -ne 0) {
    throw "$Label failed (exit $code)"
  }
}

try {
  Write-Host "==> Repository: $RepoPath"

  $dirtyResult = Invoke-Git -GitArgs @('status', '--porcelain')
  $dirtyLines = @($dirtyResult.Output | ForEach-Object { $_.ToString() } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if ($dirtyLines.Count -gt 0) {
    $allGradle = ($dirtyLines | Where-Object { $_ -notmatch '\.gradle/?$' }).Count -eq 0
    $hint = if ($allGradle) {
      "`nHint: Only .gradle directories were detected. Add 'mobile/**/.gradle/' to .git/info/exclude on this machine."
    } else {
      ''
    }
    Write-Host ("Worktree is not clean. Commit, stash, or exclude changes before syncing:`n" + ($dirtyLines -join "`n") + $hint) -ForegroundColor Red
    exit 1
  }

  $currentBranch = ((Invoke-Git -GitArgs @('rev-parse', '--abbrev-ref', 'HEAD')).Output | Out-String).Trim()
  if ($currentBranch -ne $DevBranch) {
    Write-Host "==> Switching branch $currentBranch -> $DevBranch"
    [void](Invoke-Git -GitArgs @('checkout', $DevBranch))
  }

  Write-Host "==> Fetching $UpstreamRemote/$MainBranch"
  [void](Invoke-Git -GitArgs @('fetch', $UpstreamRemote, $MainBranch))

  $upstreamRef = "$UpstreamRemote/$MainBranch"
  $upstreamSha = ((Invoke-Git -GitArgs @('rev-parse', '--short', $upstreamRef)).Output | Out-String).Trim()
  $originalMainFullSha = ((Invoke-Git -GitArgs @('rev-parse', $MainBranch)).Output | Out-String).Trim()
  $mainSha = ((Invoke-Git -GitArgs @('rev-parse', '--short', $MainBranch)).Output | Out-String).Trim()
  $aheadCount = ((Invoke-Git -GitArgs @('rev-list', '--count', "$MainBranch..$upstreamRef")).Output | Out-String).Trim()

  Write-Host "==> Local $MainBranch ($mainSha) vs $upstreamRef ($upstreamSha): $aheadCount new commit(s)"

  $ffCheck = Invoke-Git -GitArgs @('merge-base', '--is-ancestor', $MainBranch, $upstreamRef) -AllowFailure
  if ($ffCheck.ExitCode -ne 0) {
    Write-Error "Local $MainBranch ($mainSha) has diverged from $upstreamRef ($upstreamSha). Never commit on $MainBranch."
    exit 1
  }

  $lockChanged = ((Invoke-Git -GitArgs @('diff', '--name-only', "$DevBranch..$upstreamRef", '--', 'pnpm-lock.yaml')).Output | Out-String).Trim()

  if ($DryRun) {
    Write-Host "==> Dry-run merge check: $DevBranch <- $upstreamRef"
    $alreadyMerged = Invoke-Git -GitArgs @('merge-base', '--is-ancestor', $upstreamRef, $DevBranch) -AllowFailure
    if ($alreadyMerged.ExitCode -ne 0) {
      $dryMerge = Invoke-Git -GitArgs @('merge', '--no-commit', '--no-ff', $upstreamRef) -AllowFailure
      $dryConflicts = ''
      if ($dryMerge.ExitCode -ne 0) {
        $dryConflicts = ((Invoke-Git -GitArgs @('diff', '--name-only', '--diff-filter=U') -AllowFailure).Output | Out-String).Trim()
      }
      [void](Invoke-Git -GitArgs @('merge', '--abort') -AllowFailure)
      if ($dryMerge.ExitCode -ne 0) {
        $details = ($dryMerge.Output | Out-String).Trim()
        Write-Host "Dry-run detected merge conflicts between $DevBranch and ${upstreamRef}:`nConflicting files:`n$dryConflicts`nDetails:`n$details" -ForegroundColor Red
        exit 1
      }
    }
    if (-not [string]::IsNullOrWhiteSpace($lockChanged)) {
      Write-Host '==> Dry-run note: pnpm-lock.yaml changed upstream (real sync will run pnpm install --frozen-lockfile).'
    }
    Write-Host "==> Dry-run OK: $MainBranch can fast-forward to $upstreamSha and $DevBranch merges cleanly."
    exit 0
  }

  # Update local main without checking it out to avoid double working-tree thrash and .git/index.lock races.
  Write-Host "==> Fast-forwarding $MainBranch -> $upstreamSha"
  [void](Invoke-Git -GitArgs @('branch', '-f', $MainBranch, $upstreamRef))

  Write-Host "==> Merging $MainBranch into $DevBranch"
  $mergeResult = Invoke-Git -GitArgs @('merge', '--no-edit', $MainBranch) -AllowFailure
  if ($mergeResult.ExitCode -ne 0) {
    $conflicts = ((Invoke-Git -GitArgs @('diff', '--name-only', '--diff-filter=U') -AllowFailure).Output | Out-String).Trim()
    [void](Invoke-Git -GitArgs @('merge', '--abort') -AllowFailure)
    [void](Invoke-Git -GitArgs @('branch', '-f', $MainBranch, $originalMainFullSha) -AllowFailure)
    $mergeLog = ($mergeResult.Output | Out-String).Trim()
    Write-Error "Merge conflict while merging $MainBranch into $DevBranch (aborted and restored $MainBranch).`nConflicting files:`n$conflicts`nDetails:`n$mergeLog"
    exit 1
  }

  if (-not $SkipInstall -and -not [string]::IsNullOrWhiteSpace($lockChanged)) {
    Invoke-ShellStep -Label 'Install dependencies' -Command 'pnpm install --frozen-lockfile'
  }

  if (-not $SkipGate -and -not [string]::IsNullOrWhiteSpace($GateCommand)) {
    Invoke-ShellStep -Label 'Incremental gate' -Command $GateCommand
  }

  if (-not $SkipBuild) {
    Invoke-ShellStep -Label 'Desktop build' -Command 'pnpm build:electron-vite'
  }

  if ($Push) {
    Write-Host "==> Atomically pushing $MainBranch and $DevBranch to $OriginRemote"
    [void](Invoke-Git -GitArgs @('push', '--atomic', $OriginRemote, $MainBranch, $DevBranch))
  } else {
    Write-Host "==> Sync complete locally (not pushed). Re-run with -Push or run: git push --atomic $OriginRemote $MainBranch $DevBranch"
  }

  exit 0
} catch {
  Write-Error $_.Exception.Message
  exit 1
}
