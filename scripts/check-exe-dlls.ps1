# Lista as DLLs que o executável importa e falha se alguma não vier com o Windows 10/11.
# Assim a release não depende de biblioteca instalada à parte no computador de quem usa.
param([string]$Exe = "src-tauri/target/release/Telinha do Botecão.exe")

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$dumpbin = Get-ChildItem "$vs\VC\Tools\MSVC" -Recurse -Filter dumpbin.exe | Where-Object { $_.FullName -like '*Hostx64\x64*' } | Select-Object -First 1
if (-not $dumpbin) { throw "dumpbin não encontrado" }

$out = & $dumpbin.FullName /dependents $Exe
$dlls = $out | Where-Object { $_ -match '^\s+\S+\.dll\s*$' } | ForEach-Object { $_.Trim().ToLower() } | Sort-Object -Unique
Write-Host "DLLs importadas por $Exe :"
$dlls | ForEach-Object { Write-Host "  $_" }

# Componentes do próprio Windows 10/11 (inclui o UCRT, que faz parte do sistema desde o Windows 10).
$system = @(
  'kernel32.dll','user32.dll','gdi32.dll','advapi32.dll','shell32.dll','ole32.dll','oleaut32.dll',
  'comctl32.dll','comdlg32.dll','ws2_32.dll','iphlpapi.dll','bcrypt.dll','crypt32.dll','secur32.dll',
  'ntdll.dll','dwmapi.dll','uxtheme.dll','shlwapi.dll','userenv.dll','winmm.dll','version.dll',
  'd3d11.dll','dxgi.dll','d3dcompiler_47.dll','mfplat.dll','mf.dll','mfreadwrite.dll','evr.dll',
  'propsys.dll','setupapi.dll','powrprof.dll','pdh.dll','netapi32.dll','psapi.dll','dbghelp.dll',
  'msimg32.dll','imm32.dll','gdiplus.dll','windowscodecs.dll','dcomp.dll','ncrypt.dll','rpcrt4.dll',
  'mswsock.dll','dnsapi.dll','wininet.dll','winhttp.dll','urlmon.dll','ucrtbase.dll','combase.dll',
  'avrt.dll','mmdevapi.dll','ksuser.dll','cfgmgr32.dll','wtsapi32.dll','normaliz.dll','api-ms-win-core-synch-l1-2-0.dll',
  'msvcrt.dll','hid.dll','bcryptprimitives.dll','coremessaging.dll','wintrust.dll','credui.dll','mpr.dll','winspool.drv','oleacc.dll','d2d1.dll','dwrite.dll'
)
$extra = $dlls | Where-Object { $_ -notlike 'api-ms-win-*' -and $_ -notlike 'ext-ms-win-*' -and $system -notcontains $_ }
if ($extra) {
  Write-Host "::error::O executável depende de DLL que não vem com o Windows: $($extra -join ', ')"
  exit 1
}
Write-Host "OK: só DLLs do Windows."
