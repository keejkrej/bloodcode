# A small window to drag a file out of with the mouse, in a process of its own as Explorer is. $Told.began says
# that Windows took up the drag, $Told.over that the window under the pointer would take the file, and $Told what
# it did with it, Copy or None. Then this ends.
param([string]$File, [string]$Told)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$style = Add-Type -Namespace Drag -Name Style -PassThru -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr SetWindowLongPtrW(IntPtr window, int which, IntPtr value);'
$form = [Windows.Forms.Form]::new()
$form.FormBorderStyle = 'None'; $form.StartPosition = 'Manual'; $form.ShowInTaskbar = $false; $form.TopMost = $true
$form.Location = [Drawing.Point]::new(0, 0); $form.ClientSize = [Drawing.Size]::new(60, 60); $form.BackColor = 'Magenta'
$files = [Collections.Specialized.StringCollection]::new(); [void]$files.Add($File)
$what = [Windows.Forms.DataObject]::new(); $what.SetFileDropList($files)
$form.Add_QueryContinueDrag({ if (-not $script:began) { $script:began = $true; 'yes' | Set-Content -LiteralPath "$Told.began" } })
$form.Add_GiveFeedback({ if (-not $script:over -and $_.Effect -eq 'Copy') { $script:over = $true; 'yes' | Set-Content -LiteralPath "$Told.over" } })
$form.Add_MouseDown({
  "$($form.DoDragDrop($what, 'Copy'))" | Set-Content -LiteralPath $Told
  $form.Close()
})
# WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW and WS_EX_TOPMOST: pressing it leaves the app in front.
$form.Add_Shown({ $style::SetWindowLongPtrW($form.Handle, -20, [IntPtr]0x08000088) | Out-Null; 'ready' | Set-Content -LiteralPath "$Told.ready" })
[Windows.Forms.Application]::Run($form)
