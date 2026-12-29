# Only controls the AcroChat process launched by the test.
param([int]$TargetId,[string]$Action,[string]$File)
$ErrorActionPreference='Stop'
$target=Get-Process -Id $TargetId
if ($target.ProcessName -ne 'acrochat') {throw 'Unexpected process'}
if ($Action -eq 'close') {
 if (!$target.CloseMainWindow() -or !$target.WaitForExit(6000)){throw 'Cannot close test app'}
 exit
}
if ($Action -eq 'perf') {
 $initial=$target.CPU
 Start-Sleep -Seconds 4
 $target.Refresh()
 Write-Output ("Idle host process {0:N1} MiB working set, {1:N2}% of one logical core" -f ($target.WorkingSet64/1MB),(25*($target.CPU-$initial)))
 exit
}
if ($Action -eq 'resize') {
 Add-Type -Namespace StudioTest -Name Native -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h, System.IntPtr after, int x,int y,int w,int height,uint flags);'
 $dims=$File.Split('x')
 if(-not [StudioTest.Native]::SetWindowPos($target.MainWindowHandle,[IntPtr]::Zero,0,0,[int]$dims[0],[int]$dims[1],22)){throw 'Unable to resize'}
 exit
}
if ($Action -ne 'choose') {throw 'Unknown test action'}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$ui=[System.Windows.Automation.AutomationElement]
$ids=New-Object System.Windows.Automation.PropertyCondition $ui::ProcessIdProperty,$TargetId
for($i=0;$i -lt 20;$i++){
 $wins=$ui::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,$ids)
 $dialog=$null
 foreach ($win in $wins) {
   if ($win.Current.ClassName -eq '#32770') { $dialog=$win;break }
   $dialog=$win.FindFirst([System.Windows.Automation.TreeScope]::Children,(New-Object System.Windows.Automation.PropertyCondition $ui::ClassNameProperty,'#32770'))
   if ($dialog) {break}
 }
 if ($null -ne $dialog) {break}
 Start-Sleep -Milliseconds 100
}
if (!$dialog) {$wins | ForEach-Object {Write-Output $_.Current.ClassName};throw 'No picker for this app'}
Start-Sleep -Milliseconds 400
$all=$dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
foreach($c in $all){
 if($c.Current.ProcessId -ne $TargetId){continue}

 if($c.Current.ClassName -eq 'Edit' -and $c.Current.AutomationId -in @('1001','1148','1152')){$entry=$c.Current.NativeWindowHandle}
 if($c.Current.AutomationId -eq '1' -and $c.Current.ClassName -eq 'Button'){$accept=$c.Current.NativeWindowHandle}
}
if(!$entry -or !$accept) {throw 'Picker missing expected controls'}
if (![IO.Path]::GetFullPath($File).StartsWith([IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\evidence\')),[StringComparison]::OrdinalIgnoreCase)) {throw 'Outside test directory'}
Add-Type -Namespace StudioTest -Name Picker -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern System.IntPtr SendMessage(System.IntPtr h,uint msg,System.IntPtr a,string b); [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h,uint msg,System.IntPtr a,System.IntPtr b);'
$result=[StudioTest.Picker]::SendMessage([IntPtr]$entry,12,[IntPtr]::Zero,$File)
if($result -eq [IntPtr]::Zero){throw 'Could not set filename'}
if(![StudioTest.Picker]::PostMessage([IntPtr]$accept,245,[IntPtr]::Zero,[IntPtr]::Zero)){throw 'Could not submit'}
