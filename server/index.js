import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import QRCode from 'qrcode';

import {
  PHASES,
  createGameRoom,
  addOrReconnectPlayer,
  removeLobbyPlayer,
  startGame,
  resetToLobby,
  nominateChancellor,
  submitVote,
  resolveVoteReveal,
  presidentDiscardPolicy,
  chancellorEnactPolicy,
  chancellorProposeVeto,
  presidentRespondVeto,
  executePresidentialPower,
  getHostView,
  getPlayerView,
} from './gameEngine.js';
import { pickBotProfile, runNextBotAction } from './botManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const PORT = Number(process.env.PORT || 3000);
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 15000,
  pingTimeout: 20000,
});

// Active rooms keyed by roomCode
const rooms = new Map();
// Timers keyed by roomCode
const roomTimers = new Map();
let publicHttpsUrl = null;
let activeTunnel = null;
let shuttingDown = false;
let tunnelRestartTimer = null;

function generateRoomCode() {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return String(Date.now()).slice(-4);
}

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

function getRoomWrapper(roomCode) {
  return rooms.get(String(roomCode || '').trim().toUpperCase()) || null;
}

function clearRoomTimers(roomCode) {
  const entry = roomTimers.get(roomCode);
  if (!entry) return;
  if (entry.voteTimer) clearTimeout(entry.voteTimer);
  if (entry.botTimer) clearTimeout(entry.botTimer);
  roomTimers.delete(roomCode);
}

function broadcastRoomState(wrapper) {
  const { game, hostSockets, playerSockets } = wrapper;
  wrapper.lastActivity = Date.now();

  const hostPayload = getHostView(game);
  for (const socketId of hostSockets) {
    io.to(socketId).emit('host:state', hostPayload);
  }

  for (const player of game.players) {
    const socketIds = playerSockets.get(player.id);
    if (!socketIds || socketIds.size === 0) continue;
    const playerPayload = getPlayerView(game, player.id);
    for (const socketId of socketIds) {
      io.to(socketId).emit('player:state', playerPayload);
    }
  }

  scheduleNextAutomation(wrapper);
}

function scheduleNextAutomation(wrapper) {
  const { game } = wrapper;
  const code = game.roomCode;
  const timers = roomTimers.get(code) || {};

  if (timers.voteTimer) {
    clearTimeout(timers.voteTimer);
    timers.voteTimer = null;
  }
  if (timers.botTimer) {
    clearTimeout(timers.botTimer);
    timers.botTimer = null;
  }

  if (game.phase === PHASES.VOTE_REVEAL) {
    timers.voteTimer = setTimeout(() => {
      if (game.phase === PHASES.VOTE_REVEAL) {
        resolveVoteReveal(game);
        broadcastRoomState(wrapper);
      }
    }, 3600);
    roomTimers.set(code, timers);
    return;
  }

  const hasBots = game.players.some((p) => p.isBot);
  if (hasBots && game.phase !== PHASES.LOBBY && game.phase !== PHASES.GAME_OVER) {
    timers.botTimer = setTimeout(() => {
      const acted = runNextBotAction(game);
      if (acted) {
        broadcastRoomState(wrapper);
      }
    }, 650);
    roomTimers.set(code, timers);
  }
}

// Static assets & clean routes
app.use(express.static(PUBLIC_DIR));

app.get('/host', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'host.html'));
});

app.get('/join', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'play.html'));
});

app.get('/join/:roomCode', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'play.html'));
});

app.get('/play', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'play.html'));
});

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/server-info', (_req, res) => {
  res.json({
    port: PORT,
    lanAddresses: getLanAddresses(),
    publicHttpsUrl,
  });
});

app.get('/api/qr', async (req, res) => {
  const targetUrl = String(req.query.url || '').trim();
  if (!targetUrl || targetUrl.length > 500) {
    return res.status(400).json({ error: 'Invalid URL' });
  }
  try {
    const svg = await QRCode.toString(targetUrl, {
      type: 'svg',
      margin: 1,
      color: {
        dark: '#0d0f14',
        light: '#f5efe2',
      },
    });
    res.setHeader('Content-Type', 'image/svg+xml');
    res.send(svg);
  } catch {
    res.status(500).json({ error: 'Failed to generate QR code' });
  }
});

// Socket.IO realtime communication
io.on('connection', (socket) => {
  socket.data = { role: null, roomCode: null, playerId: null };

  socket.on('host:create_room', (_payload, ack) => {
    const roomCode = generateRoomCode();
    const game = createGameRoom(roomCode);
    const wrapper = {
      game,
      hostSockets: new Set([socket.id]),
      playerSockets: new Map(),
      voicePeers: new Set(),
      speakingPeers: new Set(),
      lastActivity: Date.now(),
    };
    rooms.set(roomCode, wrapper);

    socket.data = { role: 'host', roomCode, playerId: null };
    if (typeof ack === 'function') {
      ack({ ok: true, roomCode, hostToken: game.hostToken });
    }
    broadcastRoomState(wrapper);
  });

  socket.on('host:reconnect', ({ roomCode, hostToken }, ack) => {
    const wrapper = getRoomWrapper(roomCode);
    if (!wrapper || wrapper.game.hostToken !== hostToken) {
      if (typeof ack === 'function') ack({ error: 'Session expired or room not found.' });
      return;
    }
    wrapper.hostSockets.add(socket.id);
    socket.data = { role: 'host', roomCode: wrapper.game.roomCode, playerId: null };
    if (typeof ack === 'function') {
      ack({ ok: true, roomCode: wrapper.game.roomCode });
    }
    socket.emit('host:state', getHostView(wrapper.game));
    socket.emit('host:voice_status', {
      voicePeers: Array.from(wrapper.voicePeers),
      speakingPeers: Array.from(wrapper.speakingPeers),
    });
  });

  function requireHost(ack) {
    if (socket.data.role !== 'host') {
      if (typeof ack === 'function') ack({ error: 'Host authorization required.' });
      return null;
    }
    const wrapper = getRoomWrapper(socket.data.roomCode);
    if (!wrapper) {
      if (typeof ack === 'function') ack({ error: 'Room not found.' });
      return null;
    }
    return wrapper;
  }

  socket.on('host:add_bot', (_payload, ack) => {
    const wrapper = requireHost(ack);
    if (!wrapper) return;
    const profile = pickBotProfile(wrapper.game.players);
    const result = addOrReconnectPlayer(wrapper.game, {
      name: profile.name,
      country: profile.country,
      isBot: true,
    });
    if (result.error) {
      if (typeof ack === 'function') ack({ error: result.error });
      return;
    }
    if (typeof ack === 'function') ack({ ok: true });
    broadcastRoomState(wrapper);
  });

  socket.on('host:fill_bots', (_payload, ack) => {
    const wrapper = requireHost(ack);
    if (!wrapper) return;
    while (wrapper.game.players.length < 5) {
      const profile = pickBotProfile(wrapper.game.players);
      const res = addOrReconnectPlayer(wrapper.game, {
        name: profile.name,
        country: profile.country,
        isBot: true,
      });
      if (res.error) break;
    }
    if (typeof ack === 'function') ack({ ok: true });
    broadcastRoomState(wrapper);
  });

  socket.on('host:remove_player', ({ playerId }, ack) => {
    const wrapper = requireHost(ack);
    if (!wrapper) return;
    const res = removeLobbyPlayer(wrapper.game, playerId);
    if (res.error) {
      if (typeof ack === 'function') ack({ error: res.error });
      return;
    }
    const sockSet = wrapper.playerSockets.get(playerId);
    if (sockSet) {
      for (const sid of sockSet) {
        io.to(sid).emit('player:kicked', { reason: 'Removed from lobby by host.' });
      }
      wrapper.playerSockets.delete(playerId);
    }
    removeVoicePeer(wrapper, playerId);
    if (typeof ack === 'function') ack({ ok: true });
    broadcastRoomState(wrapper);
  });

  socket.on('host:start_game', (_payload, ack) => {
    const wrapper = requireHost(ack);
    if (!wrapper) return;
    const res = startGame(wrapper.game);
    if (res.error) {
      if (typeof ack === 'function') ack({ error: res.error });
      return;
    }
    if (typeof ack === 'function') ack({ ok: true });
    broadcastRoomState(wrapper);
  });

  socket.on('host:skip_reveal', (_payload, ack) => {
    const wrapper = requireHost(ack);
    if (!wrapper) return;
    if (wrapper.game.phase === PHASES.VOTE_REVEAL) {
      resolveVoteReveal(wrapper.game);
      broadcastRoomState(wrapper);
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('host:reset_game', (_payload, ack) => {
    const wrapper = requireHost(ack);
    if (!wrapper) return;
    clearRoomTimers(wrapper.game.roomCode);
    resetToLobby(wrapper.game);
    if (typeof ack === 'function') ack({ ok: true });
    broadcastRoomState(wrapper);
  });

  socket.on('player:join', ({ roomCode, name, country, secretToken }, ack) => {
    const wrapper = getRoomWrapper(roomCode);
    if (!wrapper) {
      if (typeof ack === 'function') ack({ error: 'Room code not found. Check the Main Screen!' });
      return;
    }

    const res = addOrReconnectPlayer(wrapper.game, { name, country, secretToken });
    if (res.error) {
      if (typeof ack === 'function') ack({ error: res.error });
      return;
    }

    const { player } = res;
    if (!wrapper.playerSockets.has(player.id)) {
      wrapper.playerSockets.set(player.id, new Set());
    }
    wrapper.playerSockets.get(player.id).add(socket.id);

    socket.data = {
      role: 'player',
      roomCode: wrapper.game.roomCode,
      playerId: player.id,
    };

    if (typeof ack === 'function') {
      ack({
        ok: true,
        roomCode: wrapper.game.roomCode,
        playerId: player.id,
        secretToken: player.secretToken,
        reconnected: res.reconnected,
      });
    }

    broadcastRoomState(wrapper);
  });

  socket.on('player:action', ({ type, payload }, ack) => {
    if (socket.data.role !== 'player' || !socket.data.roomCode || !socket.data.playerId) {
      if (typeof ack === 'function') ack({ error: 'Not joined to a room.' });
      return;
    }
    const wrapper = getRoomWrapper(socket.data.roomCode);
    if (!wrapper) {
      if (typeof ack === 'function') ack({ error: 'Room no longer exists.' });
      return;
    }

    const playerId = socket.data.playerId;
    const game = wrapper.game;
    let res = { error: 'Unknown action.' };

    switch (type) {
      case 'nominate':
        res = nominateChancellor(game, playerId, payload?.chancellorId);
        break;
      case 'vote':
        res = submitVote(game, playerId, payload?.vote);
        break;
      case 'president_discard':
        res = presidentDiscardPolicy(game, playerId, payload?.cardIndex);
        break;
      case 'chancellor_enact':
        res = chancellorEnactPolicy(game, playerId, payload?.cardIndex);
        break;
      case 'chancellor_veto':
        res = chancellorProposeVeto(game, playerId);
        break;
      case 'president_veto_response':
        res = presidentRespondVeto(game, playerId, Boolean(payload?.accept));
        break;
      case 'use_power':
        res = executePresidentialPower(game, playerId, payload || {});
        break;
      default:
        res = { error: `Unsupported action: ${type}` };
    }

    if (res.error) {
      if (typeof ack === 'function') ack({ error: res.error });
      return;
    }

    if (typeof ack === 'function') ack({ ok: true });
    broadcastRoomState(wrapper);
  });

  // WebRTC Voice Chat signaling & speaking status
  function broadcastVoiceStatus(wrapper) {
    const payload = {
      voicePeers: Array.from(wrapper.voicePeers),
      speakingPeers: Array.from(wrapper.speakingPeers),
    };
    for (const hostSid of wrapper.hostSockets) {
      io.to(hostSid).emit('host:voice_status', payload);
    }
    for (const peerId of wrapper.voicePeers) {
      const sids = wrapper.playerSockets.get(peerId);
      if (!sids) continue;
      for (const sid of sids) {
        io.to(sid).emit('voice:status', payload);
      }
    }
  }

  function removeVoicePeer(wrapper, playerId) {
    if (!wrapper.voicePeers.has(playerId) && !wrapper.speakingPeers.has(playerId)) return;
    wrapper.voicePeers.delete(playerId);
    wrapper.speakingPeers.delete(playerId);
    for (const peerId of wrapper.voicePeers) {
      const sids = wrapper.playerSockets.get(peerId);
      if (!sids) continue;
      for (const sid of sids) {
        io.to(sid).emit('voice:peer_left', { playerId });
      }
    }
    broadcastVoiceStatus(wrapper);
  }

  socket.on('voice:join', (_payload, ack) => {
    const { role, roomCode, playerId } = socket.data || {};
    if (role !== 'player' || !roomCode || !playerId) {
      if (typeof ack === 'function') ack({ error: 'Join a game room first.' });
      return;
    }
    const wrapper = getRoomWrapper(roomCode);
    if (!wrapper) {
      if (typeof ack === 'function') ack({ error: 'Room not found.' });
      return;
    }

    const existingPeers = Array.from(wrapper.voicePeers).filter((id) => id !== playerId);
    wrapper.voicePeers.add(playerId);

    for (const otherId of existingPeers) {
      const sids = wrapper.playerSockets.get(otherId);
      if (!sids) continue;
      for (const sid of sids) {
        io.to(sid).emit('voice:peer_joined', { playerId });
      }
    }

    if (typeof ack === 'function') {
      ack({ ok: true, peers: existingPeers });
    }
    broadcastVoiceStatus(wrapper);
  });

  socket.on('voice:leave', () => {
    const { role, roomCode, playerId } = socket.data || {};
    if (role !== 'player' || !roomCode || !playerId) return;
    const wrapper = getRoomWrapper(roomCode);
    if (!wrapper) return;
    removeVoicePeer(wrapper, playerId);
  });

  socket.on('voice:signal', ({ toPlayerId, description, candidate }) => {
    const { role, roomCode, playerId } = socket.data || {};
    if (role !== 'player' || !roomCode || !playerId || !toPlayerId) return;
    const wrapper = getRoomWrapper(roomCode);
    if (!wrapper) return;

    const targetSids = wrapper.playerSockets.get(toPlayerId);
    if (!targetSids) return;
    for (const sid of targetSids) {
      io.to(sid).emit('voice:signal', {
        fromPlayerId: playerId,
        description: description || null,
        candidate: candidate || null,
      });
    }
  });

  socket.on('voice:speaking', ({ speaking }) => {
    const { role, roomCode, playerId } = socket.data || {};
    if (role !== 'player' || !roomCode || !playerId) return;
    const wrapper = getRoomWrapper(roomCode);
    if (!wrapper || !wrapper.voicePeers.has(playerId)) return;

    const isSpeaking = Boolean(speaking);
    const had = wrapper.speakingPeers.has(playerId);
    if (isSpeaking === had) return;

    if (isSpeaking) wrapper.speakingPeers.add(playerId);
    else wrapper.speakingPeers.delete(playerId);
    broadcastVoiceStatus(wrapper);
  });

  socket.on('disconnect', () => {
    const { role, roomCode, playerId } = socket.data || {};
    if (!roomCode) return;
    const wrapper = getRoomWrapper(roomCode);
    if (!wrapper) return;

    if (role === 'host') {
      wrapper.hostSockets.delete(socket.id);
    } else if (role === 'player' && playerId) {
      const sockSet = wrapper.playerSockets.get(playerId);
      if (sockSet) {
        sockSet.delete(socket.id);
        if (sockSet.size === 0) {
          removeVoicePeer(wrapper, playerId);
          const player = wrapper.game.players.find((p) => p.id === playerId);
          if (player && !player.isBot) {
            player.connected = false;
            broadcastRoomState(wrapper);
          }
        }
      }
    }
  });
});

// Clean up stale rooms older than 6 hours every 30 minutes
setInterval(() => {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  for (const [code, wrapper] of rooms.entries()) {
    if (wrapper.lastActivity < cutoff) {
      clearRoomTimers(code);
      rooms.delete(code);
    }
  }
}, 30 * 60 * 1000).unref();

async function isUrlReachable(url) {
  try {
    const res = await fetch(`${url}/api/server-info`, {
      signal: AbortSignal.timeout(4500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function publishPublicHttpsUrl(url) {
  if (!url || publicHttpsUrl === url) return;
  publicHttpsUrl = url;
  console.log(`   HTTPS (Voice & Global): ${publicHttpsUrl}/host`);
  io.emit('host:public_url', { publicHttpsUrl });
}

function scheduleTunnelRestart() {
  if (shuttingDown || isCloudEnvironment() || tunnelRestartTimer) return;
  if (activeTunnel) {
    try {
      activeTunnel.stop();
    } catch {
      // ignore
    }
    activeTunnel = null;
  }
  publicHttpsUrl = null;
  tunnelRestartTimer = setTimeout(() => {
    tunnelRestartTimer = null;
    startHttpsTunnel();
  }, 2500);
  tunnelRestartTimer.unref();
}

function startSshTunnel(onFail) {
  try {
    const sshProc = spawn(
      'ssh',
      [
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'BatchMode=yes',
        '-o', 'ServerAliveInterval=25',
        '-o', 'ServerAliveCountMax=2',
        '-o', 'ExitOnForwardFailure=yes',
        '-R', `80:127.0.0.1:${PORT}`,
        'nokey@localhost.run',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    activeTunnel = { stop: () => sshProc.kill() };

    let buffer = '';
    let candidateFound = false;
    const onChunk = async (chunk) => {
      if (candidateFound || publicHttpsUrl) return;
      buffer += chunk.toString();
      const match = buffer.match(/https:\/\/[a-z0-9.-]+\.lhr\.life/i);
      if (match) {
        candidateFound = true;
        const candidate = match[0];
        if (await isUrlReachable(candidate)) {
          publishPublicHttpsUrl(candidate);
        } else {
          publishPublicHttpsUrl(candidate);
        }
      }
    };

    sshProc.stdout.on('data', onChunk);
    sshProc.stderr.on('data', onChunk);
    sshProc.on('error', (err) => {
      console.warn('   SSH HTTPS tunnel unavailable:', err.message);
      if (onFail && !candidateFound) onFail();
      else scheduleTunnelRestart();
    });
    sshProc.on('exit', (code) => {
      if (shuttingDown) return;
      if (onFail && !candidateFound && code !== 0) onFail();
      else if (candidateFound) scheduleTunnelRestart();
    });
  } catch (err) {
    console.warn('   Could not start SSH HTTPS tunnel:', err.message);
    if (onFail) onFail();
  }
}

function isCloudEnvironment() {
  return Boolean(
    process.env.NO_TUNNEL === '1' ||
      process.env.NODE_ENV === 'production' ||
      process.env.RENDER ||
      process.env.RAILWAY_ENVIRONMENT ||
      process.env.FLY_APP_NAME ||
      process.env.KOYEB_SERVICE_NAME ||
      process.env.KOYEB_APP_NAME ||
      process.env.KOYEB_PUBLIC_DOMAIN ||
      process.env.SPACE_ID
  );
}

async function startCloudflaredTunnel() {
  try {
    const {
      Tunnel,
      bin: cloudflaredBin,
      install: installCloudflared,
    } = await import('cloudflared');
    if (!fs.existsSync(cloudflaredBin)) {
      console.log('   Downloading Cloudflare HTTPS tunnel binary (first time only)...');
      await installCloudflared(cloudflaredBin);
    }
    const tun = Tunnel.quick(`http://127.0.0.1:${PORT}`, { '--protocol': 'http2' });
    activeTunnel = tun;

    let cfUrl = null;
    let connected = false;
    let resolved = false;

    const tryVerifyCf = async () => {
      if (!cfUrl || !connected || resolved) return;
      await new Promise((r) => setTimeout(r, 1500));
      if (!resolved && (await isUrlReachable(cfUrl))) {
        resolved = true;
        publishPublicHttpsUrl(cfUrl);
      }
    };

    tun.on('url', (url) => {
      cfUrl = url;
      tryVerifyCf();
    });
    tun.on('connected', () => {
      connected = true;
      tryVerifyCf();
    });
    tun.on('error', (err) => {
      console.warn('   Cloudflare tunnel error:', err.message);
    });
  } catch (err) {
    console.warn('   Could not start HTTPS tunnel:', err.message);
  }
}

async function startHttpsTunnel() {
  if (isCloudEnvironment()) return;
  let fellBack = false;
  const fallbackToCf = () => {
    if (fellBack || publicHttpsUrl) return;
    fellBack = true;
    startCloudflaredTunnel();
  };
  startSshTunnel(fallbackToCf);
  setTimeout(() => {
    if (!publicHttpsUrl) fallbackToCf();
  }, 10000).unref();
}

// Keep free HTTPS tunnel alive & auto-rotate if it disconnects
setInterval(async () => {
  if (shuttingDown || isCloudEnvironment() || !publicHttpsUrl) return;
  const ok = await isUrlReachable(publicHttpsUrl);
  if (!ok) {
    console.log('   HTTPS tunnel expired — reconnecting...');
    scheduleTunnelRestart();
  }
}, 60 * 1000).unref();

function shutdown() {
  shuttingDown = true;
  if (activeTunnel) {
    try {
      activeTunnel.stop();
    } catch {
      // ignore
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, '0.0.0.0', () => {
  const lans = getLanAddresses();
  console.log(`\n🎭 Secret Chancellor Party Server running on port ${PORT}`);
  console.log(`   Main Screen (Host): http://localhost:${PORT}/host`);
  if (lans.length > 0) {
    console.log(`   LAN Phone Join:     http://${lans[0]}:${PORT}/join`);
  }
  startHttpsTunnel();
});
