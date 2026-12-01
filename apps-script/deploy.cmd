@echo off
rem Uploads Code.gs to Apps Script and publishes it as a new version of the existing
rem web app deployment, so the URL the site uses stays the same. See README.md.
setlocal
cd /d "%~dp0"
if not exist .clasp.json (
  echo Missing .clasp.json. See "Updating the script" in README.md.
  exit /b 1
)
if not exist .deployment-id (
  echo Missing .deployment-id. See "Updating the script" in README.md.
  exit /b 1
)
set /p DEPLOYMENT_ID=<.deployment-id
call clasp.cmd push --force || exit /b 1
call clasp.cmd deploy --deploymentId %DEPLOYMENT_ID% --description "%~1"
