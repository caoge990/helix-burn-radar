<#
  HELIX 抢烧看板 - 每日本地兜底同步（Windows 任务计划程序，每天 12:25 UTC+8 运行）

  流程：
   1. 同步到 origin/main（只允许丢弃 data/ 下的本地改动；有其他改动则跳过本地写入）
   2. 运行 node scripts/collect.js --days=1 采集今天数据（若已存在会跳过）
   3. 有 data 变化则 git commit + git push origin main（push 事件触发 Actions 构建部署）
   4. 轮询线上 overview.json，确认 latestDate 已到当天
   5. 若采集/推送失败，或等待后线上仍未更新，则获取 GCM token 调用 workflow_dispatch 云端兜底，再次等待
   日志：logs/daily-sync.log（*.log 已被 .gitignore 忽略）
#>
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'never'

# 任务计划程序的 PATH 可能不包含用户安装的 Node/Git，显式补齐（已有则不重复）
$extraPaths = @(
  'C:\Users\Lenovo\AppData\Local\Programs\nodejs',
  'C:\Users\Lenovo\AppData\Local\Programs\Git\cmd',
  'C:\Users\Lenovo\AppData\Local\Programs\Git\ucrt64\bin'
)
foreach ($p in $extraPaths) {
  if ((Test-Path -LiteralPath $p) -and ($env:Path -notlike "*$p*")) { $env:Path = $p + ';' + $env:Path }
}

$repo = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repo
$logDir = Join-Path $repo 'logs'
if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$logFile = Join-Path $logDir 'daily-sync.log'
$today = Get-Date -Format 'yyyy-MM-dd'

function Log([string]$msg) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
  Write-Host $line
}

function Invoke-Logged {
  param([string]$Exe, [string[]]$Arguments)
  $out = & $Exe @Arguments 2>&1
  $code = $LASTEXITCODE
  foreach ($line in @($out)) {
    if ($null -ne $line) { Log ('  ' + [string]$line) }
  }
  return $code
}

function Wait-Online {
  param([string]$want, [int]$attempts = 15, [int]$sleepSec = 8)
  for ($i = 1; $i -le $attempts; $i++) {
    $out = & node scripts/pages-ops.js check $want 2>&1
    $code = $LASTEXITCODE
    foreach ($line in @($out)) { if ($null -ne $line) { Log ('  ' + [string]$line) } }
    if ($code -eq 0) { return $true }
    if ($i -lt $attempts) { Start-Sleep -Seconds $sleepSec }
  }
  return $false
}

function Find-Gcm {
  $cands = @()
  $cfg = @(& git config --get-all credential.helper 2>$null)
  foreach ($l in $cfg) {
    $t = ([string]$l).Trim()
    if ($t -and (Test-Path -LiteralPath $t)) { $cands += $t }
  }
  $cands += 'C:\Users\Lenovo\AppData\Local\Programs\Git\ucrt64\bin\git-credential-manager.exe'
  $cands += 'C:\Program Files\Git\mingw64\bin\git-credential-manager.exe'
  foreach ($c in $cands) { if (Test-Path -LiteralPath $c) { return $c } }
  return $null
}

function Get-GitHubToken {
  if ($env:GH_TOKEN) { return $env:GH_TOKEN }
  $gcm = Find-Gcm
  if (-not $gcm) { return $null }
  $res = "protocol=https`nhost=github.com`n`n" | & $gcm get 2>$null
  foreach ($l in @($res)) {
    $s = [string]$l
    if ($s -match '^password=(.+)$') { return $Matches[1].Trim() }
  }
  return $null
}

Log "=== 开始每日同步 today=$today ==="
if (-not (Test-Path -LiteralPath (Join-Path $repo '.git'))) {
  Log "不是 git 仓库: $repo"
  exit 1
}

$needDispatch = $false
$reason = ''
$primaryOk = $false

# 1) fetch
$fetchCode = Invoke-Logged 'git' @('fetch', 'origin', 'main')
if ($fetchCode -ne 0) {
  $needDispatch = $true
  $reason = 'git fetch 失败'
} else {
  # 2) 检查工作区：只允许 data/ 下的改动被重建
  $statusLines = @(& git status --porcelain 2>&1)
  $statusCode = $LASTEXITCODE
  if ($statusCode -ne 0) {
    $needDispatch = $true
    $reason = 'git status 失败'
  } else {
    $nonData = @()
    foreach ($ln in $statusLines) {
      $s = [string]$ln
      if ($s.Length -ge 4) {
        $p = $s.Substring(3).Trim('"')
        if ($p -notmatch '^data/') { $nonData += $p }
      }
    }
    if ($nonData.Count -gt 0) {
      Log ('发现 data/ 以外的本地改动，跳过本地 reset/commit：' + ($nonData -join ', '))
      $needDispatch = $true
      $reason = '非 data 本地改动'
    } else {
      # HEAD 允许是 origin/main 的祖先，或本地仅多出 data 提交（上次推送失败时）
      & git merge-base --is-ancestor HEAD origin/main 2>$null
      $isAncestor = ($LASTEXITCODE -eq 0)
      $allowReset = $isAncestor
      if (-not $isAncestor) {
        $aheadFiles = @(& git diff --name-only origin/main..HEAD 2>$null)
        $aheadCode = $LASTEXITCODE
        $aheadNonData = @($aheadFiles | Where-Object { ([string]$_) -notmatch '^data/' })
        if ($aheadCode -eq 0 -and $aheadFiles.Count -gt 0 -and $aheadNonData.Count -eq 0) {
          Log '本地比 origin/main 多出仅 data 的提交（上次推送未成功），允许重建'
          $allowReset = $true
        }
      }
      if (-not $allowReset) {
        Log '本地存在未推送的非 data 提交或历史分叉，跳过本地 reset/commit'
        $needDispatch = $true
        $reason = '本地历史分叉或含非 data 提交'
      } else {
        # 3) 对齐远端（data 旧改动会被重建；git fetch 之后 origin/main 是权威数据）
        $resetCode = Invoke-Logged 'git' @('reset', '--hard', 'origin/main')
        if ($resetCode -ne 0) {
          $needDispatch = $true
          $reason = 'git reset 失败'
        } else {
          # 4) 采集今天（已存在会跳过）
          $collectCode = Invoke-Logged 'node' @('scripts/collect.js', '--days=1')
          if ($collectCode -ne 0) {
            $needDispatch = $true
            $reason = 'collect.js 失败'
          } else {
            $addCode = Invoke-Logged 'git' @('add', 'data')
            & git diff --cached --quiet 2>$null
            $hasChanges = ($LASTEXITCODE -ne 0)
            if ($addCode -ne 0) {
              $needDispatch = $true
              $reason = 'git add 失败'
            } elseif (-not $hasChanges) {
              Log '采集完成，data 无变化（远端已是今日数据）'
              $primaryOk = $true
            } else {
              $msg = 'chore(data): daily burn update ' + $today
              $commitCode = Invoke-Logged 'git' @('commit', '-m', $msg)
              if ($commitCode -ne 0) {
                $needDispatch = $true
                $reason = 'git commit 失败'
              } else {
                $pushCode = Invoke-Logged 'git' @('push', 'origin', 'main')
                if ($pushCode -ne 0) {
                  $needDispatch = $true
                  $reason = 'git push 失败'
                } else {
                  Log '已 push 到 origin/main；等待 push 事件触发的 Actions 完成部署'
                  $primaryOk = $true
                }
              }
            }
          }
        }
      }
    }
  }
}

# 5) 本地路径成功时，轮询线上确认
if ($primaryOk) {
  $verified = Wait-Online -want $today -attempts 15 -sleepSec 8
  if ($verified) {
    Log "线上已更新到 $today，主流程成功"
    Log "=== 结束 exit=0 ==="
    exit 0
  }
  Log '本地流程完成但约 2 分钟内线上尚未更新，转云端兜底'
  $needDispatch = $true
  $reason = '线上未确认更新'
}

# 6) 兜底：workflow_dispatch
if ($needDispatch) {
  Log ('触发云端兜底：' + $reason)
  $token = Get-GitHubToken
  if (-not $token) {
    Log '无法获取 GitHub token，云端兜底失败'
    Log '=== 结束 exit=1 ==='
    exit 1
  }
  $env:GH_TOKEN = $token
  $dispatchCode = Invoke-Logged 'node' @('scripts/pages-ops.js', 'dispatch')
  if ($dispatchCode -ne 0) {
    Log 'workflow_dispatch 失败'
    Log '=== 结束 exit=1 ==='
    exit 1
  }
  Log 'workflow_dispatch 已接受，等待 Actions 完成部署并确认线上数据'
  $verified2 = Wait-Online -want $today -attempts 30 -sleepSec 8
  if ($verified2) {
    Log "云端兜底成功，线上已更新到 $today"
    Log '=== 结束 exit=0 ==='
    exit 0
  }
  Log '云端兜底后仍未确认线上更新'
  Log '=== 结束 exit=1 ==='
  exit 1
}

Log '=== 结束 exit=0 ==='
exit 0
