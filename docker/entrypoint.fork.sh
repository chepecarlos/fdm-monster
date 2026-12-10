#!/bin/bash
# Entrypoint of the fork image: installs the fork's client into the media volume and
# starts the server with pm2. stdout is not written to media/logs/pm2.log (it grew
# without rotation); the app keeps its own daily logs and errors go to pm2.error.log.
set -e
cd /app
mkdir -p media/logs

echo "FDM Monster (fork build): $(cat /app/BUILD_INFO)"
echo "Installing the fork client into media/client-dist"
rm -rf media/client-dist
mkdir -p media/client-dist
cp -r client-bundle/dist client-bundle/package.json media/client-dist/

exec pm2 start dist/index.js --name FDM --no-daemon -o /dev/null -e ./media/logs/pm2.error.log \
  --time --restart-delay=1000 --exp-backoff-restart-delay=1500
