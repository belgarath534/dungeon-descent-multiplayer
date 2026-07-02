// ═══════════════════════════════════════════════════════════
//  DUNGEON DESCENT — MULTIPLAYER SERVER
//  Node.js + Socket.io | github.com/belgarath534
// ═══════════════════════════════════════════════════════════

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

const PORT = process.env.PORT || 3000;

// ── ROOM STORAGE ──
// rooms[code] = { players: [], state: {}, started: false }
const rooms = {};

// ── HELPERS ──
function generateRoomCode() {
  let code;
  do { code = Math.floor(1000 + Math.random() * 9000).toString(); }
  while (rooms[code]);
  return code;
}

function scaleEnemyHp(baseHp, playerCount) {
  // Scale HP up for multiplayer — 1.8x for 2 players
  return Math.round(baseHp * (1 + (playerCount - 1) * 0.8));
}

function getRoom(code) { return rooms[code] || null; }

function broadcastRoomState(code) {
  const room = getRoom(code);
  if (!room) return;
  io.to(code).emit('room_state', {
    players: room.players.map(p => ({
      id: p.id,
      name: p.char ? p.char.name : 'Unknown',
      cls: p.char ? p.char.cls : '',
      race: p.char ? p.char.race : '',
      hp: p.hp,
      maxHp: p.maxHp,
      sp: p.sp,
      maxSp: p.maxSp,
      alive: p.alive,
      ready: p.ready,
      revivesLeft: p.revivesLeft
    })),
    state: room.state,
    started: room.started,
    turn: room.turn
  });
}

// ── CONNECTION ──
io.on('connection', (socket) => {
  console.log('[DD-MP] Connected:', socket.id);

  // ── CREATE ROOM ──
  socket.on('create_room', ({ char }) => {
    const code = generateRoomCode();
    rooms[code] = {
      code,
      players: [],
      state: {
        phase: 'lobby', // lobby → dungeon → combat → victory → defeat
        dungeon: char ? char.dungeon : 'Crypt of Malachar',
        floor: 1,
        enemy: null,
        log: [],
        turn: null // socket.id of whose turn it is
      },
      started: false,
      turn: null
    };
    socket.join(code);
    socket.roomCode = code;
    const player = {
      id: socket.id,
      char: char || null,
      hp: char ? char.maxHp || 100 : 100,
      maxHp: char ? char.maxHp || 100 : 100,
      sp: char ? char.maxSp || 20 : 20,
      maxSp: char ? char.maxSp || 20 : 20,
      alive: true,
      ready: false,
      revivesLeft: 1
    };
    rooms[code].players.push(player);
    rooms[code].state.turn = socket.id;
    socket.emit('room_created', { code });
    broadcastRoomState(code);
    console.log('[DD-MP] Room created:', code);
  });

  // ── JOIN ROOM ──
  socket.on('join_room', ({ code, char }) => {
    const room = getRoom(code);
    if (!room) { socket.emit('error', { msg: 'Room not found. Check the code and try again.' }); return; }
    if (room.players.length >= 2) { socket.emit('error', { msg: 'Room is full. Max 2 players.' }); return; }
    if (room.started) { socket.emit('error', { msg: 'Game already in progress.' }); return; }
    socket.join(code);
    socket.roomCode = code;
    const player = {
      id: socket.id,
      char: char || null,
      hp: char ? char.maxHp || 100 : 100,
      maxHp: char ? char.maxHp || 100 : 100,
      sp: char ? char.maxSp || 20 : 20,
      maxSp: char ? char.maxSp || 20 : 20,
      alive: true,
      ready: false,
      revivesLeft: 1
    };
    room.players.push(player);
    socket.emit('room_joined', { code });
    io.to(code).emit('player_joined', { name: char ? char.name : 'A warrior', cls: char ? char.cls : '' });
    broadcastRoomState(code);
    console.log('[DD-MP] Player joined room:', code);
  });

  // ── PLAYER READY ──
  socket.on('player_ready', () => {
    const code = socket.roomCode;
    const room = getRoom(code);
    if (!room) return;
    const player = room.players.find(p => p.id === socket.id);
    if (player) player.ready = true;
    // Start if all players ready and at least 2 players
    const allReady = room.players.length >= 2 && room.players.every(p => p.ready);
    if (allReady && !room.started) {
      room.started = true;
      room.state.phase = 'dungeon';
      room.turn = room.players[0].id;
      io.to(code).emit('game_start', {
        dungeon: room.state.dungeon,
        msg: 'Both warriors enter the dungeon. The darkness closes behind you.'
      });
    }
    broadcastRoomState(code);
  });

  // ── ENTER COMBAT ──
  socket.on('enter_combat', ({ enemy }) => {
    const code = socket.roomCode;
    const room = getRoom(code);
    if (!room || !room.started) return;
    // Scale enemy HP for multiplayer
    const scaledEnemy = Object.assign({}, enemy, {
      hp: scaleEnemyHp(enemy.hp || 80, room.players.length),
      maxHp: scaleEnemyHp(enemy.hp || 80, room.players.length)
    });
    room.state.enemy = scaledEnemy;
    room.state.phase = 'combat';
    room.turn = room.players[0].id;
    io.to(code).emit('combat_start', {
      enemy: scaledEnemy,
      firstTurn: room.turn,
      msg: scaledEnemy.name + ' appears. HP: ' + scaledEnemy.hp + '. ' + (room.players[0].char ? room.players[0].char.name : 'Player 1') + ' goes first.'
    });
    broadcastRoomState(code);
  });

  // ── PLAYER ACTION ──
  socket.on('player_action', ({ action, damage, spCost }) => {
    const code = socket.roomCode;
    const room = getRoom(code);
    if (!room || !room.started) return;
    if (room.turn !== socket.id) { socket.emit('error', { msg: 'Not your turn.' }); return; }

    const attacker = room.players.find(p => p.id === socket.id);
    const enemy = room.state.enemy;
    if (!attacker || !enemy) return;

    let log = '';
    let dmg = damage || 0;

    // Apply action
    if (action === 'attack') {
      enemy.hp = Math.max(0, enemy.hp - dmg);
      log = (attacker.char ? attacker.char.name : 'Player') + ' attacks ' + enemy.name + ' for ' + dmg + ' damage! (' + enemy.hp + '/' + enemy.maxHp + ' HP remaining)';
    } else if (action === 'skill') {
      enemy.hp = Math.max(0, enemy.hp - dmg);
      if (spCost) attacker.sp = Math.max(0, attacker.sp - spCost);
      log = (attacker.char ? attacker.char.name : 'Player') + ' uses a skill! ' + dmg + ' damage to ' + enemy.name + '! (' + enemy.hp + '/' + enemy.maxHp + ' HP remaining)';
    } else if (action === 'defend') {
      attacker.defending = true;
      log = (attacker.char ? attacker.char.name : 'Player') + ' takes a defensive stance.';
    } else if (action === 'flee') {
      room.state.phase = 'dungeon';
      room.state.enemy = null;
      io.to(code).emit('combat_fled', { msg: (attacker.char ? attacker.char.name : 'Player') + ' flees the battle! The party retreats.' });
      broadcastRoomState(code);
      return;
    }

    // Push log
    room.state.log.unshift(log);
    if (room.state.log.length > 20) room.state.log.pop();

    // Check enemy dead
    if (enemy.hp <= 0) {
      const gold = enemy.gold || Math.floor(Math.random() * 30) + 10;
      room.state.phase = 'dungeon';
      room.state.enemy = null;
      io.to(code).emit('enemy_defeated', {
        enemyName: enemy.name,
        gold,
        msg: enemy.name + ' is defeated! Both warriors earn ' + gold + ' gold.',
        log
      });
      broadcastRoomState(code);
      return;
    }

    // Enemy turn — hits all alive players
    const alivePlayers = room.players.filter(p => p.alive);
    const enemyLogs = [];
    alivePlayers.forEach(function(p) {
      const eAtk = enemy.atk ? (Array.isArray(enemy.atk)
        ? Math.floor(Math.random() * (enemy.atk[1] - enemy.atk[0] + 1)) + enemy.atk[0]
        : enemy.atk) : Math.floor(Math.random() * 15) + 5;
      const def = p.char ? (p.char.def || 0) : 0;
      const reduced = p.defending ? Math.max(1, Math.floor(eAtk * 0.4)) : Math.max(1, eAtk - def);
      p.hp = Math.max(0, p.hp - reduced);
      p.defending = false;
      const pName = p.char ? p.char.name : 'Player';
      if (p.hp <= 0) {
        p.alive = false;
        enemyLogs.push(enemy.name + ' hits ' + pName + ' for ' + reduced + ' damage! ' + pName + ' has fallen!');
      } else {
        enemyLogs.push(enemy.name + ' hits ' + pName + ' for ' + reduced + ' damage! (' + p.hp + '/' + p.maxHp + ' HP)');
      }
    });

    // Check if all players dead
    const anyAlive = room.players.some(p => p.alive);
    if (!anyAlive) {
      room.state.phase = 'defeat';
      io.to(code).emit('party_defeated', {
        msg: 'Both warriors have fallen. The dungeon claims you both.',
        logs: [log, ...enemyLogs]
      });
      broadcastRoomState(code);
      return;
    }

    // Advance turn to next alive player
    const currentIdx = room.players.findIndex(p => p.id === socket.id);
    let nextIdx = (currentIdx + 1) % room.players.length;
    while (!room.players[nextIdx].alive) {
      nextIdx = (nextIdx + 1) % room.players.length;
    }
    room.turn = room.players[nextIdx].id;

    io.to(code).emit('action_result', {
      log,
      enemyLogs,
      enemy: room.state.enemy,
      nextTurn: room.turn,
      nextTurnName: room.players[nextIdx].char ? room.players[nextIdx].char.name : 'Player'
    });
    broadcastRoomState(code);
  });

  // ── REVIVE TEAMMATE ──
  socket.on('revive_teammate', ({ targetId }) => {
    const code = socket.roomCode;
    const room = getRoom(code);
    if (!room) return;
    const reviver = room.players.find(p => p.id === socket.id);
    const target = room.players.find(p => p.id === targetId);
    if (!reviver || !target || !reviver.alive || target.alive) return;
    if (reviver.revivesLeft <= 0) { socket.emit('error', { msg: 'No revives left.' }); return; }
    reviver.revivesLeft--;
    target.alive = true;
    target.hp = Math.floor(target.maxHp * 0.3); // Revive at 30% HP
    const log = (reviver.char ? reviver.char.name : 'Player') + ' revives ' + (target.char ? target.char.name : 'teammate') + ' at 30% HP!';
    io.to(code).emit('teammate_revived', { log, targetId });
    broadcastRoomState(code);
  });

  // ── ADVANCE FLOOR ──
  socket.on('advance_floor', () => {
    const code = socket.roomCode;
    const room = getRoom(code);
    if (!room || !room.started) return;
    room.state.floor++;
    // Heal players slightly between floors
    room.players.forEach(p => {
      if (p.alive) p.hp = Math.min(p.maxHp, p.hp + Math.floor(p.maxHp * 0.15));
    });
    io.to(code).emit('floor_advanced', {
      floor: room.state.floor,
      msg: 'Floor ' + room.state.floor + '. The dungeon deepens. Both warriors recover 15% HP.'
    });
    broadcastRoomState(code);
  });

  // ── CHAT / EMOTE ──
  socket.on('send_emote', ({ emote }) => {
    const code = socket.roomCode;
    const room = getRoom(code);
    if (!room) return;
    const player = room.players.find(p => p.id === socket.id);
    const name = player && player.char ? player.char.name : 'Player';
    const emotes = {
      'nice': name + ' says: Nice hit!',
      'help': name + ' says: I need help!',
      'go': name + ' says: Let\'s go!',
      'rip': name + ' says: RIP...',
      'gg': name + ' says: GG!'
    };
    const msg = emotes[emote] || name + ' waves.';
    io.to(code).emit('emote', { msg, from: socket.id });
  });

  // ── DISCONNECT ──
  socket.on('disconnect', () => {
    const code = socket.roomCode;
    if (!code) return;
    const room = getRoom(code);
    if (!room) return;
    const player = room.players.find(p => p.id === socket.id);
    const name = player && player.char ? player.char.name : 'A warrior';
    room.players = room.players.filter(p => p.id !== socket.id);
    if (room.players.length === 0) {
      delete rooms[code];
      console.log('[DD-MP] Room', code, 'closed — no players left');
    } else {
      io.to(code).emit('player_left', { msg: name + ' has left the dungeon. You fight alone.' });
      broadcastRoomState(code);
    }
    console.log('[DD-MP] Disconnected:', socket.id);
  });
});

// ── HEALTH CHECK ──
app.get('/', (req, res) => res.send('Dungeon Descent Multiplayer Server — Active'));
app.get('/rooms', (req, res) => res.json({ activeRooms: Object.keys(rooms).length }));

server.listen(PORT, () => console.log('[DD-MP] Server running on port', PORT));
