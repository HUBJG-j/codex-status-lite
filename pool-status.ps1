# Read only the native quota group and health tooltip; never enumerate the page/account text.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$handle = (Get-Process -Name 'cockpit-tools' -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle
if (-not $handle) { exit 0 }
$window = [Windows.Automation.AutomationElement]::FromHandle($handle)
function Find-Label([string]$Name) {
    $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Name)
    $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}
$group = Find-Label '额度池'
$health = Find-Label '查看账号异常详情'
if (-not $group -and -not $health) { exit 0 }
$numbers = @()
if ($group) {
    $numbers = @($group.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) |
        ForEach-Object { $_.Current.Name.Trim() } |
        Where-Object { $_ -match '^(PLUS|PRO|TEAM|BUSINESS|ENTERPRISE|FREE|GO|CHATGPT(?:PLUS|PRO|TEAM|BUSINESS|ENTERPRISE|FREE|GO)PLAN|5h|周|\d{1,7}(\.\d+)?%?)$' })
}
$info = $null
if ($health -and $health.Current.HelpText -match '可用\s*(\d+)/(\d+)[，,]\s*异常\s*(\d+)[，,]\s*冷却\s*(\d+)[，,]\s*缺失\s*(\d+)[，,]\s*鉴权\s*(\d+)[，,]\s*额度\s*(\d+)') {
    $info = @{available=[int]$Matches[1]; total=[int]$Matches[2]; abnormal=[int]$Matches[3];
        cooling=[int]$Matches[4]; missing=[int]$Matches[5]; auth=[int]$Matches[6]; limited=[int]$Matches[7]}
}
@{labels=$numbers; health=$info} | ConvertTo-Json -Compress -Depth 3
