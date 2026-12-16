# Re-scale only the quota gauges in the supported local WPF display assembly.
# The text getters, Codex app, and all account/storage behavior are unchanged.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$InputFile,[Parameter(Mandatory)][string]$OutputFile)
$ErrorActionPreference = 'Stop'
$inputPath = (Resolve-Path -LiteralPath $InputFile).Path
$outPath = [IO.Path]::GetFullPath($OutputFile)
if ($inputPath -eq $outPath -or (Test-Path -LiteralPath $outPath)) { throw 'Output must be a new copy' }
if ((Get-FileHash -LiteralPath $inputPath).Hash -ne '8FCA3F0501CF309CDD22BFC7A78BD5B0A730F838D44B875A6686F2CA07D32CBD') {
    throw 'Unsupported pet assembly. No changes made.'
}
$packages = if ($env:NUGET_PACKAGES) {$env:NUGET_PACKAGES} else {Join-Path $HOME '.nuget/packages'}
$cecil = Join-Path $packages 'mono.cecil/0.11.4/lib/netstandard2.0/Mono.Cecil.dll'
Add-Type -Path $cecil
$assembly = [Mono.Cecil.AssemblyDefinition]::ReadAssembly($inputPath)
try {
    $mod = $assembly.MainModule
    $bucket = $mod.GetType('CodexDragonPet.WindowBucket')
    $used = $bucket.Methods | Where-Object Name -eq 'get_UsedPct'
    if (!$used -or $used.ReturnType.FullName -ne 'System.Double') {throw 'Missing display fields'}
    # The pet already deserializes usedPct. It is a normalized percentage of pool
    # capacity, whereas remainPct is the raw number Cockpit shows (possibly >100).
    $method = [Mono.Cecil.MethodDefinition]::new('RemainingGaugePct',[Mono.Cecil.MethodAttributes]::Public,$mod.TypeSystem.Double)
    $bucket.Methods.Add($method)
    $il=$method.Body.GetILProcessor()
    $il.Emit([Mono.Cecil.Cil.OpCodes]::Ldc_R8,[double]100)
    $il.Emit([Mono.Cecil.Cil.OpCodes]::Ldarg_0)
    $il.Emit([Mono.Cecil.Cil.OpCodes]::Call,[Mono.Cecil.MethodReference]$used)
    $il.Emit([Mono.Cecil.Cil.OpCodes]::Sub)
    $il.Emit([Mono.Cecil.Cil.OpCodes]::Ret)
    foreach($spec in @(
      @{type='CodexDragonPet.MainWindow';name='RenderQuotaBubbleContent';brush=2},
      @{type='CodexDragonPet.TelemetryCardWindow';name='UpdateSnapshot';brush=3}
    )) {
        $target = $mod.GetType($spec.type).Methods | Where-Object Name -eq $spec.name
        $widths=0; $colors=0; $labels=0
        foreach($instruction in $target.Body.Instructions) {
            if ($instruction.Operand -isnot [Mono.Cecil.MethodReference] -or
                $instruction.Operand.Name -ne 'get_RemainPct' -or
                $instruction.Operand.DeclaringType.FullName -ne $bucket.FullName) {continue}
            $next=$instruction.Next
            if ($next.OpCode.Name -eq 'ldc.r8' -and $next.Operand -eq 100 -and $next.Next.OpCode.Name -eq 'div') {
                $widths++
            } elseif ($next.OpCode.Name -eq 'call' -and $next.Operand.Name -in 'PickBarBrush','PickQuotaBrush') {
                $colors++
            } elseif ($next.OpCode.Name -eq 'ldstr') {
                $labels++
                continue
            } else {throw 'Unexpected gauge instruction'}
            $instruction.Operand=$method
        }
        if ($widths -ne 2 -or $colors -ne $spec.brush -or $labels -ne 2) {throw 'Unexpected gauge count'}
        Write-Output "$($spec.name): $widths widths, $colors colors, $labels untouched labels"
    }
    $assembly.Write($outPath)
} finally { $assembly.Dispose() }

# Exercise the real deserializer and modified managed method without creating a window.
$patched=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($outPath))
$type=$patched.GetType('CodexDragonPet.WindowBucket',$true)
foreach($case in @(@{remain=497;used=29;gauge=71},@{remain=28;used=72;gauge=28},@{remain=0;used=100;gauge=0})) {
    $json=@{remainPct=$case.remain;usedPct=$case.used} | ConvertTo-Json -Compress
    $obj=[Text.Json.JsonSerializer]::Deserialize([string]$json,[Type]$type,[Text.Json.JsonSerializerOptions]::new())
    if ($obj.RemainPct -ne $case.remain -or $obj.RemainingGaugePct() -ne $case.gauge) {throw 'Gauge verification failed'}
}
Write-Output 'WPF data model: text and gauge tests passed'
