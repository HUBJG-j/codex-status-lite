# Offline WPF verification: instantiate bound controls only, without showing a window.
[CmdletBinding()]
param([string]$Root=(Join-Path $HOME 'plugins/codex-dragon-pet'))
$ErrorActionPreference='Stop'
$runtime = Join-Path $env:LOCALAPPDATA 'Programs/dotnet'
$framework = Join-Path $runtime 'shared'
$version = (Get-ChildItem -LiteralPath (Join-Path $framework 'Microsoft.WindowsDesktop.App') -Directory |
    Where-Object Name -like '9.*' | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1).Name
if (!$version) {throw '.NET 9 WindowsDesktop runtime not installed'}
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('pet-view-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $scratch | Out-Null
try {
    $runtimeFiles = @('Microsoft.NETCore.App','Microsoft.WindowsDesktop.App') | ForEach-Object {
        Get-ChildItem -LiteralPath (Join-Path $framework "$_/$version") -File -Filter '*.dll'
    }
    $refs = [Collections.Generic.List[Microsoft.CodeAnalysis.MetadataReference]]::new()
    $seen=@{}
    foreach($file in ($runtimeFiles|Sort-Object Length -Descending)) {
        if ($seen[$file.Name]) {continue}
        try {
            $null=[Reflection.AssemblyName]::GetAssemblyName($file.FullName)
            $refs.Add([Microsoft.CodeAnalysis.MetadataReference]::CreateFromFile($file.FullName))
            $seen[$file.Name]=$true
        } catch {}
    }
    $cs=@"
using System;
using System.Text.Json;
using System.Runtime.CompilerServices;
using System.Reflection;
using System.Windows.Controls;
using System.Globalization;
using System.IO;
class ViewCheck {
    static BindingFlags All=BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance;
    static object Value(object o,string f) => o.GetType().GetField(f,All).GetValue(o);
    static string Text(object o,string f) => ((TextBlock)Value(o,f)).Text;
    static double Width(object o,string f) => ((Border)Value(o,f)).Width;
    static void Assert(bool ok) { if(!ok) throw new Exception("WPF quota mismatch"); }
    [STAThread]
    static void Main(string[] args) {
        CultureInfo.CurrentCulture=CultureInfo.InvariantCulture;
        var a=Assembly.LoadFrom(args[0]);
        var data=JsonSerializer.Deserialize(File.ReadAllText(args[1]),a.GetType("CodexDragonPet.SnapshotResponse"));
        var quota=JsonDocument.Parse(File.ReadAllText(args[1])).RootElement.GetProperty("quota");
        foreach(var view in new[]{"MainWindow","TelemetryCardWindow"}) {
            var type=a.GetType("CodexDragonPet."+view);
            var target=RuntimeHelpers.GetUninitializedObject(type);
            foreach(var f in type.GetFields(All)) {
                if(f.FieldType==typeof(TextBlock) || f.FieldType==typeof(Border) || f.Name=="_prefs")
                    f.SetValue(target,Activator.CreateInstance(f.FieldType));
                if(f.Name=="_snapshot") f.SetValue(target,data);
            }
            bool bubble=view=="MainWindow";
            type.GetMethod(bubble?"RenderQuotaBubbleContent":"UpdateSnapshot",All).Invoke(target,bubble?null:new object[]{data});
            var plan=Text(target,bubble?"BblModelBadge":"TxtPlanBadge");
            Assert(plan.Contains("API"));
            foreach(var key in new[]{"5h","Week"}) {
                var bucket=quota.GetProperty(key=="5h"?"primary":"secondary");
                var label=Text(target,bubble?"Bbl"+key+"Text":"Txt"+key+"Meta");
                var width=Width(target,bubble?"Bbl"+key+"Bar":"Bar"+key);
                var remain=bucket.GetProperty("remainPct").GetDouble();
                var expected=(bubble?240:282)*remain/bucket.GetProperty("capacityPct").GetDouble();
                Assert(label.Contains(remain.ToString("0.0")+"%"));
                Assert(Math.Abs(width-expected)<0.04);
                Console.WriteLine(view+" "+key+": "+remain+"% | "+width.ToString("0.00")+" / "+(bubble?240:282));
            }
        }
    }
}
"@
    $tree=[Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText($cs)
    $opts=[Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions]::new([Microsoft.CodeAnalysis.OutputKind]::ConsoleApplication)
    $compilation=[Microsoft.CodeAnalysis.CSharp.CSharpCompilation]::Create('ViewCheck',[Microsoft.CodeAnalysis.SyntaxTree[]]@($tree),$refs,$opts)
    $exe=Join-Path $scratch 'ViewCheck.dll'
    $stream=[IO.File]::OpenWrite($exe)
    try { $result=$compilation.Emit($stream) } finally { $stream.Dispose() }
    if (!$result.Success) { throw (($result.Diagnostics|Select-Object -First 5|ForEach-Object {$_.ToString()}) -join '; ') }
    Copy-Item -LiteralPath (Join-Path $Root 'bin/CodexDragonPet.runtimeconfig.json') -Destination (Join-Path $scratch 'ViewCheck.runtimeconfig.json')
    $snapshot=Join-Path $scratch 'display.json'
    $code='import {getSnapshot} from "./scripts/telemetry.mjs";const s=getSnapshot({persistCache:false});console.log(JSON.stringify({ok:true,session:{model:"Codex"},quota:s.quota}));'
    Push-Location -LiteralPath $Root
    try {
        $data=$code | node --input-type=module
        if ($LASTEXITCODE -ne 0) {throw 'Telemetry read failed'}
    } finally {Pop-Location}
    $q=($data|ConvertFrom-Json).quota
    if (!$q.pool -or !$q.primary -or !$q.secondary) { throw 'Requires an active API pool with both windows' }
    [IO.File]::WriteAllText($snapshot,$data)
    & (Join-Path $runtime 'dotnet.exe') $exe (Join-Path $Root 'bin/CodexDragonPet.dll') $snapshot
    if ($LASTEXITCODE -ne 0) {throw 'WPF fixture failed'}
} finally {
    $full=[IO.Path]::GetFullPath($scratch)
    if ((Split-Path $full -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and (Split-Path $full -Leaf) -match '^pet-view-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $full -Recurse -Force
    }
}
