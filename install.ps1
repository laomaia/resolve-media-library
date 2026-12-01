<#
.SYNOPSIS
    安装 / 卸载「素材库」插件到 DaVinci Resolve。

.DESCRIPTION
    Resolve 的插件目录在 ProgramData 下，写入需要管理员权限。
    请以「管理员身份」运行 PowerShell 后再执行本脚本。

.EXAMPLE
    .\install.ps1              # 安装
    .\install.ps1 -Uninstall   # 卸载
#>

[CmdletBinding()]
param(
    [string]$SupportDir,
    [switch]$Uninstall,
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

$PluginId  = 'com.dsh.mediaimport'
$PluginSrc = Join-Path $PSScriptRoot 'plugin\com.dsh.mediaimport'

function Write-Ok($m)   { Write-Host "  [完成] $m" -ForegroundColor Green }
function Write-Warn2($m){ Write-Host "  [注意] $m" -ForegroundColor Yellow }
function Write-Err($m)  { Write-Host "  [失败] $m" -ForegroundColor Red }

# ── 管理员检查 ────────────────────────────────────────────────
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Err '需要管理员权限。'
    Write-Host ''
    Write-Host '  请这样做：' -ForegroundColor Yellow
    Write-Host '    1. 在文件资源管理器进入本脚本所在目录'
    Write-Host '    2. 右键 → 「在终端中打开」'
    Write-Host '    3. 确认窗口标题带「管理员」字样（没有就用管理员身份重开）'
    Write-Host '    4. 重新执行 .\install.ps1'
    Write-Host ''
    exit 1
}

# ── 定位 Support 目录 ─────────────────────────────────────────
if (-not $SupportDir) {
    $candidates = @(
        (Join-Path $env:ProgramData 'Blackmagic Design\DaVinci Resolve\Support'),
        'C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support'
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { $SupportDir = $c; break }
    }
}

if (-not $SupportDir -or -not (Test-Path $SupportDir)) {
    Write-Err '找不到 DaVinci Resolve 的 Support 目录。'
    Write-Host '  请先启动一次 DaVinci Resolve，或用 -SupportDir 手动指定。'
    exit 1
}

$PluginRoot = Join-Path $SupportDir 'Workflow Integration Plugins'
$Target     = Join-Path $PluginRoot $PluginId

Write-Host ''
Write-Host 'DaVinci Resolve 素材库插件' -ForegroundColor Cyan
Write-Host "  插件 ID : $PluginId"
Write-Host "  安装位置: $Target"
Write-Host ''

# ── 卸载 ──────────────────────────────────────────────────────
if ($Uninstall) {
    if (-not (Test-Path $Target)) {
        Write-Warn2 '插件未安装，无需卸载。'
        exit 0
    }
    if (Get-Process -Name 'Resolve' -ErrorAction SilentlyContinue) {
        Write-Err 'DaVinci Resolve 正在运行，请先完全退出后再卸载。'
        exit 1
    }
    Remove-Item $Target -Recurse -Force
    Write-Ok "已卸载：$Target"
    Write-Host ''
    Write-Host '  素材缓存与配置保留在：' -ForegroundColor DarkGray
    Write-Host "    $env:ProgramData\Blackmagic Design\DaVinci Resolve\Support\ResolveMediaLibrary" -ForegroundColor DarkGray
    Write-Host "    $env:APPDATA\resolve-media-library" -ForegroundColor DarkGray
    Write-Host ''
    exit 0
}

# ── 安装 ──────────────────────────────────────────────────────
if (-not (Test-Path $PluginSrc)) {
    Write-Err "找不到插件源码目录：$PluginSrc"
    exit 1
}

$required = @(
    'manifest.xml', 'package.json', 'main.js', 'preload.js', 'index.html',
    'webdav.js', 'library.js', 'config.js', 'WorkflowIntegration.node'
)
$missing = @()
foreach ($f in $required) {
    if (-not (Test-Path (Join-Path $PluginSrc $f))) { $missing += $f }
}
if ($missing.Count -gt 0) {
    Write-Err "插件目录缺少文件：$($missing -join ', ')"
    exit 1
}

$running = Get-Process -Name 'Resolve' -ErrorAction SilentlyContinue
if ($running -and -not $Force) {
    Write-Warn2 'DaVinci Resolve 正在运行，需要重启 Resolve 才能看到插件。'
    Write-Host '  继续安装（完成后请重启 Resolve）…'
}

New-Item -ItemType Directory -Path $PluginRoot -Force | Out-Null

if (Test-Path $Target) {
    $backup = "$Target.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Move-Item $Target $backup -Force
    Write-Host "  旧版本已备份到：$backup"
}

Copy-Item $PluginSrc $Target -Recurse -Force
Write-Ok "插件已安装到：$Target"

# 校验
$ok = $true
foreach ($f in $required) {
    if (-not (Test-Path (Join-Path $Target $f))) { $ok = $false; Write-Err "复制后缺少：$f" }
}
if (-not $ok) { exit 1 }

Write-Host ''
Write-Host '安装成功。' -ForegroundColor Green
Write-Host ''
Write-Host '  下一步：' -ForegroundColor Cyan
Write-Host '    1. 启动 DaVinci Resolve Studio'
Write-Host '    2. 菜单 Workspace（工作区）→ Workflow Integrations → 素材导入（网盘/本地）'
Write-Host '    3. 首次打开会弹出设置，填入坚果云信息：'
Write-Host '         WebDAV 地址：https://dav.jianguoyun.com/dav/'
Write-Host '         账号：你的坚果云邮箱'
Write-Host '         应用密码：在坚果云网页版「账户信息 → 安全选项 → 第三方应用管理」生成'
Write-Host '         素材库路径：/素材库（你放素材的云端文件夹）'
Write-Host '    4. 点「测试连接」，成功后保存'
Write-Host ''
Write-Host '  之后：点「刷新」同步云端素材，按住卡片直接拖到时间轴。' -ForegroundColor DarkGray
Write-Host ''
