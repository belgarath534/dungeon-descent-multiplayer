# Dungeon Descent — Multiplayer Server

Real-time co-op server for Dungeon Descent. Built with Node.js + Socket.io.

## Features
- 2 player co-op — fight dungeons together
- Turn based combat — both players see every action in real time
- Scaled enemy HP — enemies are tougher in multiplayer
- Revive system — one revive per player per session
- Floor healing — recover 15% HP between floors
- Emote system — quick callouts during combat
- No accounts needed — just a 4 digit room code

## Deploy to Railway
1. Push this repo to GitHub (github.com/belgarath534)
2. Go to railway.app and create a new project
3. Connect your GitHub repo
4. Railway auto-deploys — done

## Local Development
```
npm install
npm start
```
Server runs on port 3000 by default.
