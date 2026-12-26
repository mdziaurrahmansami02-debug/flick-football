const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { FB } = require('./public/shared.js');

const PW = process.env.HOST_PASSWORD || 'changeme';
const PORT = process.env.PORT || 3000;
const SERVER_BATCH_MS = 1000 / 60;
const MAX_TICKS = 1500;

if (PW === 'changeme') {
  console.log('WARNING: set the HOST_PASSWORD environment variable. Using default "changeme".');
}

const types = { '.html': 'text/html', '.js': 'text/javascript' };
const srv = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const file = url === '/' ? 'index.html' : path.basename(url);
  const filePath = path.join(__dirname, 'public', file);

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': (types[path.extname(filePath)] || 'text/plain') + '; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server: srv });
let players = {};
let M = {};
let T = null;
let matchSerial = 0;

const connected = p => !!(p && p.ws && p.ws.readyState === 1);
const send = (ws, data) => ws.readyState === 1 && ws.send(JSON.stringify(data));

function broadcast() {
  const state = JSON.stringify({
    t: 's',
    now: Date.now(),
    round: T ? T.round : 0,
    M,
    T,
    players: Object.entries(players).map(([id, p]) => ({
      id,
      name: p.name,
      on: connected(p)
    }))
  });
  wss.clients.forEach(client => {
    if (client.readyState === 1) client.send(state);
  });
}

function activeMatch(playerId) {
  return Object.values(M).find(match =>
    T &&
    match.tournamentId === T.id &&
    match.status !== 'done' &&
    (match.a === playerId || match.b === playerId)
  );
}

function playerName(id) {
  if (!id) return 'BYE';
  const registered = T && T.players.find(player => player.id === id);
  return registered ? registered.name : (players[id] ? players[id].name : 'Player');
}

function nextPowerOfTwo(value) {
  let size = 1;
  while (size < value) size *= 2;
  return size;
}

function makeMatch(roundNumber, matchNumber, a, b) {
  const id = 't' + T.id + '-r' + roundNumber + '-m' + (++matchSerial);
  const match = {
    id,
    tournamentId: T.id,
    round: roundNumber,
    form: (roundNumber + matchNumber - 1) % FB.FORMS.length,
    a,
    b,
    an: playerName(a),
    bn: playerName(b),
    ra: false,
    rb: false,
    status: 'ready',
    turns: 0,
    score: [0, 0],
    pieces: null,
    shot: null,
    resolving: false
  };

  M[id] = match;

  return match;
}

function progressTournament(roundNumber) {
  if (!T || T.status !== 'playing' || T.round !== roundNumber) return;

  const matchIds = T.rounds[roundNumber - 1] || [];
  if (!matchIds.length) return;
  if (!matchIds.every(id => M[id] && M[id].status === 'done')) return;

  const winners = matchIds
    .map(id => M[id].winner)
    .filter(Boolean);

  if (winners.length <= 1) {
    T.status = 'complete';
    T.champion = winners[0] || null;
    T.completedAt = Date.now();
    return;
  }

  createRound(winners, roundNumber + 1, false);
}

function createRound(entrants, roundNumber, openingRound) {
  const pool = entrants.slice();
  const roundMatchIds = [];

  // Pad the opening round to a power-of-two bracket. Players in BYE slots
  // advance automatically, so a 5-player tournament begins with one match.
  const byeCount = openingRound
    ? nextPowerOfTwo(pool.length) - pool.length
    : pool.length % 2;

  for (let i = 0; i < byeCount; i++) {
    const playerId = pool.shift();
    const bye = makeMatch(roundNumber, roundMatchIds.length, playerId, null);
    bye.status = 'done';
    bye.winner = playerId;
    bye.bye = true;
    roundMatchIds.push(bye.id);
  }

  while (pool.length >= 2) {
    const a = pool.shift();
    const b = pool.shift();
    const match = makeMatch(roundNumber, roundMatchIds.length, a, b);
    roundMatchIds.push(match.id);
  }

  if (pool.length) {
    const bye = makeMatch(roundNumber, roundMatchIds.length, pool.shift(), null);
    bye.status = 'done';
    bye.winner = bye.a;
    bye.bye = true;
    roundMatchIds.push(bye.id);
  }

  T.round = roundNumber;
  T.rounds[roundNumber - 1] = roundMatchIds;
  T.updatedAt = Date.now();

  // Handles a round made entirely of BYEs after forfeits.
  progressTournament(roundNumber);
}

function finishMatch(match, winnerId, forfeit) {
  if (!match || match.status === 'done') return;

  match.status = 'done';
  match.winner = winnerId || null;
  match.resolving = false;
  if (forfeit) match.forfeit = true;

  progressTournament(match.round);
}

function beginMatch(match) {
  if (!match || match.status !== 'ready') return;
  match.status = 'playing';
  match.turn = 0;
  match.turns = 0;
  match.score = [0, 0];
  match.pieces = FB.ser(FB.mk(match.form));
  match.shot = { n: 0 };
  match.resolving = false;
}

function startTournament(ws) {
  if (!ws.host) return send(ws, { t: 'm', text: 'Host access is required to start a tournament.' });
  if (T && T.status === 'playing') {
    return send(ws, { t: 'm', text: 'A tournament is already in progress.' });
  }

  const ids = Object.keys(players)
    .filter(id => connected(players[id]))
    .sort(() => Math.random() - 0.5);

  if (ids.length < 2) {
    return send(ws, { t: 'm', text: 'At least 2 connected players are required.' });
  }

  T = {
    id: Date.now().toString(36) + '-' + (++matchSerial),
    status: 'playing',
    players: ids.map(id => ({ id, name: players[id].name })),
    round: 1,
    rounds: [],
    champion: null,
    startedAt: Date.now(),
    updatedAt: Date.now()
  };

  createRound(ids, 1, true);
  broadcast();
}

function shot(playerId, data) {
  const match = activeMatch(playerId);
  if (!match || match.status !== 'playing' || match.resolving) return;

  const playerSide = match.a === playerId ? 0 : 1;
  if (match.turn !== playerSide) return;

  const pieceIndex = Number(data.i);
  let vx = Number(data.vx);
  let vy = Number(data.vy);

  if (!Number.isInteger(pieceIndex) ||
      pieceIndex < playerSide * 5 ||
      pieceIndex >= playerSide * 5 + 5 ||
      !Number.isFinite(vx) ||
      !Number.isFinite(vy)) return;

  const speed = Math.hypot(vx, vy);
  if (speed > 15) {
    vx *= 15 / speed;
    vy *= 15 / speed;
  }

  const pieces = FB.de(match.pieces, match.form);
  pieces[pieceIndex].vx = vx;
  pieces[pieceIndex].vy = vy;

  // Publish the shot before simulating its trajectory. The browser starts
  // local prediction immediately; other clients receive this launch event
  // rather than waiting for the whole physics calculation to finish.
  match.resolving = true;
  match.shot = {
    n: (match.shot && match.shot.n || 0) + 1,
    i: pieceIndex,
    vx,
    vy,
    startPieces: match.pieces.slice(),
    startedAt: Date.now()
  };
  broadcast();

  let ticks = 0;
  let goal = 0;

  function simulateBatch() {
    if (match.status !== 'playing' || !match.resolving) return;

    for (let i = 0; i < 3 && ticks < MAX_TICKS && !goal; i++) {
      goal = FB.step(pieces);
      ticks++;
    }

    if (!goal && ticks < MAX_TICKS && FB.moving(pieces)) {
      setTimeout(simulateBatch, SERVER_BATCH_MS);
      return;
    }

    const score = match.score.slice();
    let nextTurn = 1 - match.turn;

    if (goal) {
      score[goal - 1]++;
      nextTurn = goal === 1 ? 1 : 0;
      // A goal resets both sides to the match's starting formation.
      const resetPieces = FB.mk(match.form);
      match.pieces = FB.ser(resetPieces);
    } else {
      match.pieces = FB.ser(pieces);
    }

    match.score = score;
    match.turn = nextTurn;
    match.turns++;
    match.resolving = false;

    const lead = score[0] - score[1];
    const hasWinner = score[0] >= 3 || score[1] >= 3;

    if (hasWinner) {
      finishMatch(match, lead > 0 ? match.a : match.b, false);
    }

    broadcast();
  }

  setTimeout(simulateBatch, 0);
}

function resetTournament() {
  for (const match of Object.values(M)) {
      if (match.status !== 'done') match.status = 'cancelled';
    match.resolving = false;
  }
  M = {};
  T = null;
}

wss.on('connection', ws => {
  ws.on('message', raw => {
    let data;
    try {
      data = JSON.parse(raw);
    } catch (error) {
      return;
    }

    if (data.t === 'join' && typeof data.id === 'string' && typeof data.name === 'string') {
      ws.id = data.id.replace(/[^\w-]/g, '').slice(0, 24);
      if (!ws.id) return;

      const previous = players[ws.id];
      if (previous && previous.ws && previous.ws !== ws) {
        try { previous.ws.close(); } catch (error) {}
      }

      players[ws.id] = {
        name: data.name.trim().slice(0, 16) || 'Player',
        ws
      };
      return broadcast();
    }

    if (data.t === 'ping') return;
    if (!ws.id) return;

    if (data.t === 'reaction') {
      const allowed = ['😂', '😡', '😭', '😏', '😮', '❤️'];
      if (typeof data.emoji !== 'string' || !allowed.includes(data.emoji)) return;

      // Reactions are an in-match feature: reject them in the lobby or
      // while a player is waiting for the next round.
      const match = activeMatch(ws.id);
      if (!match || match.status !== 'playing') return;

      const player = players[ws.id];
      if (!player) return;

      const event = JSON.stringify({
        t: 'reaction',
        id: ws.id,
        name: player.name,
        emoji: data.emoji,
        matchId: match.id,
        now: Date.now()
      });

      // Only the two players in this match receive the floating reaction.
      wss.clients.forEach(client => {
        if (
          client.readyState === 1 &&
          (client.id === match.a || client.id === match.b)
        ) {
          client.send(event);
        }
      });
      return;
    }

    if (data.t === 'host') {
      ws.host = data.pw === PW;
      return send(ws, { t: 'host', ok: ws.host });
    }

    if (data.t === 'start') {
      const match = activeMatch(ws.id);
      if (match && match.status === 'ready') {
        if (match.a === ws.id) match.ra = true;
        if (match.b === ws.id) match.rb = true;
        if (match.ra && match.rb) beginMatch(match);
      }
    } else if (data.t === 'shot') {
      shot(ws.id, data);
    } else if (ws.host && (data.t === 'tournamentStart' || data.t === 'next')) {
      startTournament(ws);
      return;
    } else if (ws.host && data.t === 'reset') {
      resetTournament();
    }

    broadcast();
  });

  ws.on('close', () => {
    const player = players[ws.id];
    if (player && player.ws === ws) {
      player.ws = null;
      broadcast();
    }
  });
});

srv.listen(PORT, () => console.log('Football server on port ' + PORT));
