# Dispatcher's unattended jobs on a Windows machine, as tasks in Task Scheduler's \Dispatcher folder.
#   tasks.ps1                         install or update the schedule (the times of ../hp/*.timer)
#   tasks.ps1 -Remove                 take every task away
#   tasks.ps1 -Once NAME -At EPOCH    run NAME once (dispatcher-auto uses it for slots and retries)
# Only one machine may have the schedule: turn hp's timers off before installing here.
# The tasks run only while the owner is logged in, which is what opens gh's keyring.
param([string]$Once, [long]$At, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$folder = '\Dispatcher\'

if ($Remove) {
    Get-ScheduledTask -TaskPath $folder -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false
    return
}

function Set-JobTask([string]$Job, $Trigger) {
    $script = (Join-Path $PSScriptRoot 'dispatcher-auto') -replace '\\', '/'
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" `
        -Argument "--headless `"$env:ProgramFiles\Git\bin\bash.exe`" -l `"$script`" $Job"
    # A missed run starts when the machine is back, and a short power cut doesn't stop one.
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 17) -MultipleInstances IgnoreNew
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskPath $folder -TaskName $Job -Action $action -Trigger $Trigger `
        -Settings $settings -Principal $principal -Force | Out-Null
}

if ($Once) {
    $when = [DateTimeOffset]::FromUnixTimeSeconds($At).LocalDateTime
    Set-JobTask $Once (New-ScheduledTaskTrigger -Once -At $when)
    return
}

Set-JobTask 'scout' (New-ScheduledTaskTrigger -Daily -At '06:00')
Set-JobTask 'monitor' (New-ScheduledTaskTrigger -Daily -At '06:30')
Set-JobTask 'build' (New-ScheduledTaskTrigger -Daily -At '07:15')
Set-JobTask 'alpha' (New-ScheduledTaskTrigger -Daily -At '13:00')
Set-JobTask 'recheck' (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '05:00')
Set-JobTask 'upgrades' (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At '09:30')
Set-JobTask 'publish' ('00:40', '06:40', '12:40', '18:40' | ForEach-Object { New-ScheduledTaskTrigger -Daily -At $_ })
Get-ScheduledTask -TaskPath $folder | Get-ScheduledTaskInfo | Sort-Object NextRunTime | Format-Table TaskName, NextRunTime, LastRunTime, LastTaskResult
