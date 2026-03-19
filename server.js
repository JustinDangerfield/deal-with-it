const express = require('express');
const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const COLORS = ['red', 'yellow', 'green', 'blue'];

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const rooms = new Map();
let nextPlayerId = 1;
let nextCardId = 1;

function send(ws, payload) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function makeRoomCode() {
  let code = '';
  do {
    code = Array.from({ length: 5 }, () => ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function sanitizeName(name) {
  return String(name || 'Player').trim().slice(0, 20) || 'Player';
}

function shuffle(array) {
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

function makeCard(color, type, value, label) {
  return {
    id: nextCardId++,
    color,
    type,
    value,
    label
  };
}

function createDeck() {
  const deck = [];

  for (const color of COLORS) {
    deck.push(makeCard(color, 'number', 0, '0'));
    for (let n = 1; n <= 9; n += 1) {
      deck.push(makeCard(color, 'number', n, String(n)));
      deck.push(makeCard(color, 'number', n, String(n)));
    }
    for (let i = 0; i < 2; i += 1) {
      deck.push(makeCard(color, 'skip', null, 'Skip'));
      deck.push(makeCard(color, 'reverse', null, 'Reverse'));
      deck.push(makeCard(color, 'draw2', null, '+2'));
    }
  }

  for (let i = 0; i < 4; i += 1) {
    deck.push(makeCard('wild', 'wild', null, 'Wild'));
    deck.push(makeCard('wild', 'wild4', null, '+4'));
  }

  return shuffle(deck);
}

function makeDefaultRules() {
  return {
    startingHandSize: 7,
    stacking: true,
    drawUntilPlayable: false,
    sevenSwap: true,
    zeroRotate: true,
    oneSkip: false,
    twoDraw: false,
    threeChaos: false,
    fourFlip: false,
    fiveSteal: false,
    sixRepeat: false,
    eightEveryoneDraw: false,
    nineReverse: false,
    skipDrawAll: false,
    reverseDraw: false,
    luckyWild: false
  };
}

function makePlayer(ws, name) {
  return {
    id: `p${nextPlayerId++}`,
    name: sanitizeName(name),
    hand: [],
    ws
  };
}

function log(room, text) {
  room.log.push(text);
  room.log = room.log.slice(-30);
}

function getRoomOrThrow(code) {
  const room = rooms.get(code);
  if (!room) {
    throw new Error('Room not found. Double-check the code and try again.');
  }
  return room;
}

function drawOne(room) {
  if (room.deck.length === 0) {
    if (room.discard.length <= 1) return null;
    const top = room.discard.pop();
    room.deck = shuffle(room.discard.splice(0));
    room.discard = [top];
  }
  return room.deck.pop() || null;
}

function drawCards(room, player, count) {
  const drawn = [];
  for (let i = 0; i < count; i += 1) {
    const card = drawOne(room);
    if (!card) break;
    player.hand.push(card);
    drawn.push(card);
  }
  return drawn;
}

function drawForEveryoneElse(room, playerId, count) {
  let affected = 0;
  for (const target of room.players) {
    if (target.id === playerId) continue;
    const drawn = drawCards(room, target, count);
    if (drawn.length > 0) {
      affected += 1;
    }
  }
  return affected;
}

function randomColor() {
  return COLORS[Math.floor(Math.random() * COLORS.length)];
}

function currentPlayer(room) {
  return room.players[room.currentTurnIndex] || null;
}

function topCard(room) {
  return room.discard[room.discard.length - 1] || null;
}

function moveIndex(room, index, steps = 1) {
  const total = room.players.length;
  let next = index;
  for (let i = 0; i < steps; i += 1) {
    next = (next + room.direction + total) % total;
  }
  return next;
}

function advanceTurn(room, steps = 1) {
  room.currentTurnIndex = moveIndex(room, room.currentTurnIndex, steps);
}

function isStackCard(card) {
  return card.type === 'draw2' || card.type === 'wild4';
}

function isPlayable(card, room) {
  const top = topCard(room);
  if (!top) return true;

  if (room.pendingDraw > 0) {
    if (!room.rules.stacking) return false;
    return isStackCard(card);
  }

  if (card.type === 'wild' || card.type === 'wild4') return true;
  if (card.color === room.currentColor) return true;
  if (top.type === 'number' && card.type === 'number' && top.value === card.value) return true;
  if (card.type === top.type && card.type !== 'number') return true;
  return false;
}

function playerSummary(room, viewerId) {
  return room.players.map((player, index) => ({
    id: player.id,
    name: player.name,
    cardCount: player.hand.length,
    isHost: room.hostId === player.id,
    isYou: player.id === viewerId,
    isCurrentTurn: index === room.currentTurnIndex
  }));
}

function serializePendingChoice(room, viewerId) {
  if (!room.pendingAction) return null;
  if (room.pendingAction.playerId !== viewerId) return null;

  if (room.pendingAction.type === 'swap_target') {
    return {
      type: 'swap_target',
      targets: room.players
        .filter((player) => player.id !== viewerId)
        .map((player) => ({
          id: player.id,
          name: player.name,
          cardCount: player.hand.length
        }))
    };
  }

  return null;
}

function serializeRoom(room, viewerId) {
  const you = room.players.find((player) => player.id === viewerId);
  const top = topCard(room);

  return {
    type: 'state',
    room: {
      code: room.code,
      phase: room.phase,
      hostId: room.hostId,
      players: playerSummary(room, viewerId),
      rules: room.rules,
      topCard: top,
      deckCount: room.deck.length,
      currentColor: room.currentColor,
      currentPlayerId: currentPlayer(room)?.id || null,
      direction: room.direction,
      pendingDraw: room.pendingDraw,
      pendingChoice: serializePendingChoice(room, viewerId),
      winnerId: room.winnerId,
      winnerName: room.players.find((player) => player.id === room.winnerId)?.name || null,
      log: room.log,
      yourId: you?.id || null,
      yourName: you?.name || null,
      yourHand: you?.hand || []
    }
  };
}

function broadcast(room) {
  for (const player of room.players) {
    send(player.ws, serializeRoom(room, player.id));
  }
}

function findWinner(room) {
  return room.players.find((player) => player.hand.length === 0) || null;
}

function finishRoundIfNeeded(room) {
  const winner = findWinner(room);
  if (!winner) return false;

  room.phase = 'finished';
  room.winnerId = winner.id;
  room.pendingAction = null;
  log(room, `${winner.name} wins the round!`);
  return true;
}

function rotateHands(room) {
  if (room.players.length < 2) return;
  const hands = room.players.map((player) => player.hand);
  room.players.forEach((player, index) => {
    const fromIndex = (index - room.direction + room.players.length) % room.players.length;
    player.hand = hands[fromIndex];
  });
}

function createRoom(ws, name) {
  const host = makePlayer(ws, name);
  const room = {
    code: makeRoomCode(),
    hostId: host.id,
    phase: 'lobby',
    players: [host],
    rules: makeDefaultRules(),
    deck: [],
    discard: [],
    currentColor: null,
    currentTurnIndex: 0,
    direction: 1,
    pendingDraw: 0,
    pendingAction: null,
    winnerId: null,
    log: ['Room created. Share the code and build the funniest house rules possible.']
  };

  host.ws.playerId = host.id;
  host.ws.roomCode = room.code;
  rooms.set(room.code, room);
  broadcast(room);
}

function joinRoom(ws, code, name) {
  const room = getRoomOrThrow(String(code || '').trim().toUpperCase());
  if (room.phase !== 'lobby') {
    throw new Error('This room has already started.');
  }
  if (room.players.length >= 8) {
    throw new Error('This room is full.');
  }

  const player = makePlayer(ws, name);
  player.ws.playerId = player.id;
  player.ws.roomCode = room.code;
  room.players.push(player);
  log(room, `${player.name} joined the room.`);
  broadcast(room);
}

function updateRules(ws, partialRules) {
  const room = getRoomOrThrow(ws.roomCode);
  if (room.phase !== 'lobby') return;
  if (room.hostId !== ws.playerId) return;

  const rules = { ...room.rules };
  const handSize = Number(partialRules.startingHandSize);
  if (Number.isFinite(handSize)) {
    rules.startingHandSize = Math.max(3, Math.min(12, Math.round(handSize)));
  }

  for (const key of Object.keys(makeDefaultRules())) {
    if (key === 'startingHandSize') continue;
    if (typeof partialRules[key] === 'boolean') {
      rules[key] = partialRules[key];
    }
  }

  room.rules = rules;
  log(room, 'House rules updated.');
  broadcast(room);
}

function startRound(ws) {
  const room = getRoomOrThrow(ws.roomCode);
  if (room.hostId !== ws.playerId) return;
  if (room.players.length < 2) {
    throw new Error('You need at least 2 players to start.');
  }

  room.phase = 'playing';
  room.deck = createDeck();
  room.discard = [];
  room.currentColor = null;
  room.direction = 1;
  room.pendingDraw = 0;
  room.pendingAction = null;
  room.winnerId = null;
  room.currentTurnIndex = 0;

  room.players.forEach((player) => {
    player.hand = [];
    drawCards(room, player, room.rules.startingHandSize);
  });

  let openingCard = null;
  while (room.deck.length > 0) {
    const card = drawOne(room);
    if (!card) break;
    if (card.type === 'number') {
      openingCard = card;
      break;
    }
    room.deck.unshift(card);
    shuffle(room.deck);
  }

  if (!openingCard) {
    openingCard = drawOne(room);
  }

  room.discard.push(openingCard);
  room.currentColor = openingCard.color === 'wild' ? 'red' : openingCard.color;
  room.log = [`New round started. ${room.players[0].name} goes first.`];
  broadcast(room);
}

function continueAfterCard(room, steps = 1) {
  if (finishRoundIfNeeded(room)) {
    broadcast(room);
    return;
  }
  advanceTurn(room, steps);
  broadcast(room);
}

function playCard(ws, cardId, chosenColor) {
  const room = getRoomOrThrow(ws.roomCode);
  if (room.phase !== 'playing') return;
  if (room.pendingAction) return;

  const player = room.players.find((entry) => entry.id === ws.playerId);
  if (!player) return;
  if (currentPlayer(room)?.id !== player.id) return;

  const index = player.hand.findIndex((card) => String(card.id) === String(cardId));
  if (index === -1) return;
  const card = player.hand[index];
  if (!isPlayable(card, room)) return;

  const playerTurnIndex = room.currentTurnIndex;

  player.hand.splice(index, 1);
  room.discard.push(card);
  room.currentColor = card.color === 'wild'
    ? (COLORS.includes(chosenColor) ? chosenColor : 'red')
    : card.color;

  let steps = 1;
  let waitingForChoice = false;
  let actionText = `${player.name} played ${card.label}`;
  if (card.color === 'wild') {
    actionText += ` and picked ${room.currentColor}`;
  }
  log(room, `${actionText}.`);

  if (card.type === 'skip') {
    steps = 2;
    if (room.rules.skipDrawAll) {
      const affected = drawForEveryoneElse(room, player.id, 1);
      if (affected > 0) {
        log(room, 'Skip taxed the whole table. Everyone else drew 1 card.');
      }
    }
  } else if (card.type === 'reverse') {
    if (room.players.length === 2) {
      steps = 2;
    } else {
      room.direction *= -1;
      log(room, 'Turn order reversed.');
    }
    if (room.rules.reverseDraw) {
      const affected = drawForEveryoneElse(room, player.id, 1);
      if (affected > 0) {
        log(room, 'Reverse rebate triggered. Everyone else drew 1 card.');
      }
    }
  } else if (card.type === 'draw2') {
    room.pendingDraw += 2;
  } else if (card.type === 'wild4') {
    room.pendingDraw += 4;
  } else if (card.type === 'wild' && room.rules.luckyWild) {
    steps = 0;
    log(room, `${player.name} keeps the turn thanks to Lucky wild.`);
  }

  if (card.type === 'number') {
    if (card.value === 0 && room.rules.zeroRotate && room.players.length > 1) {
      rotateHands(room);
      log(room, 'Every hand rotated around the table.');
    }

    if (card.value === 1 && room.rules.oneSkip) {
      steps = Math.max(steps, 2);
      log(room, 'The 1 shut the next seat out.');
    }

    if (card.value === 2 && room.rules.twoDraw) {
      room.pendingDraw += 2;
      log(room, 'The 2 turned into a +2 hit.');
    }

    if (card.value === 3 && room.rules.threeChaos) {
      room.currentColor = randomColor();
      log(room, `Chaos changed the color to ${room.currentColor}.`);
    }

    if (card.value === 4 && room.rules.fourFlip && room.players.length > 1) {
      if (room.players.length !== 2) {
        room.direction *= -1;
      }
      steps = Math.max(steps, 2);
      log(room, 'The 4 flipped the table and skipped the next seat.');
    }

    if (card.value === 5 && room.rules.fiveSteal && room.players.length > 1) {
      const target = room.players[moveIndex(room, playerTurnIndex, 1)];
      if (target && target.hand.length > 0) {
        const stolenIndex = Math.floor(Math.random() * target.hand.length);
        const [stolenCard] = target.hand.splice(stolenIndex, 1);
        player.hand.push(stolenCard);
        log(room, `${player.name} stole a random card from ${target.name}.`);
      } else if (target) {
        log(room, `${target.name} had nothing to steal.`);
      }
    }

    if (card.value === 6 && room.rules.sixRepeat) {
      steps = 0;
      log(room, `${player.name} gets another turn from the 6.`);
    }

    if (card.value === 7 && room.rules.sevenSwap && room.players.length > 1) {
      room.pendingAction = {
        type: 'swap_target',
        playerId: player.id
      };
      waitingForChoice = true;
      log(room, `${player.name} must pick a player to swap hands with.`);
    }

    if (card.value === 8 && room.rules.eightEveryoneDraw) {
      const affected = drawForEveryoneElse(room, player.id, 1);
      if (affected > 0) {
        log(room, 'The 8 made it rain. Everyone else drew 1 card.');
      }
    }

    if (card.value === 9 && room.rules.nineReverse && room.players.length > 1) {
      if (room.players.length === 2) {
        steps = Math.max(steps, 2);
      } else {
        room.direction *= -1;
      }
      log(room, 'The 9 rewound the table.');
    }
  }

  if (waitingForChoice) {
    broadcast(room);
    return;
  }

  continueAfterCard(room, steps);
}

function chooseSwapTarget(ws, targetPlayerId) {
  const room = getRoomOrThrow(ws.roomCode);
  if (room.phase !== 'playing') return;
  if (!room.pendingAction || room.pendingAction.type !== 'swap_target') return;
  if (room.pendingAction.playerId !== ws.playerId) return;

  const current = room.players.find((player) => player.id === ws.playerId);
  const target = room.players.find((player) => player.id === targetPlayerId);
  if (!current || !target || current.id === target.id) return;

  const temp = current.hand;
  current.hand = target.hand;
  target.hand = temp;
  room.pendingAction = null;
  log(room, `${current.name} swapped hands with ${target.name}.`);

  continueAfterCard(room, 1);
}

function drawAction(ws) {
  const room = getRoomOrThrow(ws.roomCode);
  if (room.phase !== 'playing') return;
  if (room.pendingAction) return;

  const player = room.players.find((entry) => entry.id === ws.playerId);
  if (!player) return;
  if (currentPlayer(room)?.id !== player.id) return;

  if (room.pendingDraw > 0) {
    const amount = room.pendingDraw;
    drawCards(room, player, amount);
    room.pendingDraw = 0;
    log(room, `${player.name} drew ${amount} card${amount === 1 ? '' : 's'}.`);
    advanceTurn(room, 1);
    broadcast(room);
    return;
  }

  if (room.rules.drawUntilPlayable) {
    let count = 0;
    let playableFound = false;
    while (!playableFound && count < 30) {
      const drawn = drawCards(room, player, 1)[0];
      if (!drawn) break;
      count += 1;
      playableFound = isPlayable(drawn, room);
    }
    log(room, `${player.name} drew ${count} card${count === 1 ? '' : 's'} and ended the turn.`);
  } else {
    drawCards(room, player, 1);
    log(room, `${player.name} drew 1 card and ended the turn.`);
  }

  advanceTurn(room, 1);
  broadcast(room);
}

function leaveRoom(ws) {
  const roomCode = ws.roomCode;
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  if (!room) return;

  const playerIndex = room.players.findIndex((player) => player.id === ws.playerId);
  if (playerIndex === -1) return;

  const [removed] = room.players.splice(playerIndex, 1);
  log(room, `${removed.name} left the room.`);

  if (room.players.length === 0) {
    rooms.delete(roomCode);
    return;
  }

  if (room.hostId === removed.id) {
    room.hostId = room.players[0].id;
    log(room, `${room.players[0].name} is now the host.`);
  }

  if (room.pendingAction?.playerId === removed.id) {
    room.pendingAction = null;
  }

  if (room.currentTurnIndex >= room.players.length) {
    room.currentTurnIndex = 0;
  }

  if (room.phase === 'playing') {
    if (room.players.length < 2) {
      room.phase = 'lobby';
      room.pendingDraw = 0;
      room.pendingAction = null;
      room.winnerId = null;
      log(room, 'Round ended because there are not enough players.');
    } else if (playerIndex === room.currentTurnIndex) {
      room.currentTurnIndex = room.currentTurnIndex % room.players.length;
    } else if (playerIndex < room.currentTurnIndex) {
      room.currentTurnIndex -= 1;
    }
  }

  broadcast(room);
}

function handleMessage(ws, raw) {
  let message;
  try {
    message = JSON.parse(raw.toString());
  } catch {
    send(ws, { type: 'error', message: 'Invalid message.' });
    return;
  }

  try {
    if (message.type === 'create_room') {
      createRoom(ws, message.name);
    } else if (message.type === 'join_room') {
      joinRoom(ws, message.code, message.name);
    } else if (message.type === 'update_rules') {
      updateRules(ws, message.rules || {});
    } else if (message.type === 'start_game') {
      startRound(ws);
    } else if (message.type === 'play_card') {
      playCard(ws, message.cardId, message.chosenColor);
    } else if (message.type === 'choose_swap_target') {
      chooseSwapTarget(ws, message.targetPlayerId);
    } else if (message.type === 'draw_card') {
      drawAction(ws);
    } else if (message.type === 'leave_room') {
      leaveRoom(ws);
      ws.roomCode = null;
      ws.playerId = null;
    }
  } catch (error) {
    send(ws, { type: 'error', message: error.message || 'Something went wrong.' });
  }
}

wss.on('connection', (ws) => {
  send(ws, { type: 'hello' });

  ws.on('message', (raw) => handleMessage(ws, raw));
  ws.on('close', () => leaveRoom(ws));
  ws.on('error', () => leaveRoom(ws));
});

server.listen(PORT, () => {
  console.log(`Deal With It is running on http://localhost:${PORT}`);
});
