@echo off
rem Weekly zero-cost backup, started by Windows Task Scheduler (task name: "garden-db backup").
rem Output is appended to data\backups\backup.log (row counts only, no credentials). data\ is gitignored.
cd /d "%~dp0.."
echo ==== %DATE% %TIME% >> data\backups\backup.log
call npm run backup >> data\backups\backup.log 2>&1
