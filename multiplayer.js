const PRESENCE_TIMEOUT_MS = 25000;

function getPresenceMap(tableData) {
    if (!tableData.presence || typeof tableData.presence !== 'object') {
        tableData.presence = {};
    }
    return tableData.presence;
}

function touchMyPresence() {
    if (!gameState.tablePin || gameState.mode === 'solo') return;
    const storageKey = `bridge_table_${gameState.tablePin}`;
    let tableData;
    try { tableData = JSON.parse(localStorage.getItem(storageKey)); } catch (_) { tableData = null; }
    if (!tableData) return;

    const presence = getPresenceMap(tableData);
    const now = Date.now();
    const nick = (document.getElementById('lobby-nick')?.value || '').trim();

    if (gameState.mySeat === 'spectator' && nick) {
        presence['spectator:' + nick] = now;
    } else if (gameState.mode === 'insegnare' && Array.isArray(gameState.mySeatsInsegnare)) {
        gameState.mySeatsInsegnare.forEach(s => {
            if (s) presence['seat:' + s] = now;
        });
    } else if (gameState.mySeat && gameState.mySeat !== 'spectator') {
        presence['seat:' + gameState.mySeat] = now;
    }

    localStorage.setItem(storageKey, JSON.stringify(tableData));
}

function pruneStalePresences(tableData) {
    if (!tableData || typeof tableData !== 'object') return false;
    const now = Date.now();
    const presence = getPresenceMap(tableData);
    let changed = false;

    if (!tableData.seats) tableData.seats = { north: '', east: '', south: '', west: '' };
    if (!Array.isArray(tableData.spectators)) tableData.spectators = [];

    PLAYERS.forEach(seat => {
        const occupant = (tableData.seats[seat] || '').trim();
        if (occupant) {
            const lastSeen = presence['seat:' + seat] || 0;
            // If no presence heartbeat was ever recorded or it timed out, free the seat
            if (!lastSeen || (now - lastSeen > PRESENCE_TIMEOUT_MS)) {
                tableData.seats[seat] = '';
                delete presence['seat:' + seat];
                if (tableData.micStates) tableData.micStates[seat] = false;
                changed = true;
            }
        }
    });

    const activeSpectators = tableData.spectators.filter(nick => {
        const lastSeen = presence['spectator:' + nick] || 0;
        const alive = lastSeen && (now - lastSeen <= PRESENCE_TIMEOUT_MS);
        if (!alive) {
            delete presence['spectator:' + nick];
            if (tableData.spectatorMicStates) delete tableData.spectatorMicStates[nick];
            changed = true;
        }
        return alive;
    });
    if (changed) tableData.spectators = activeSpectators;

    const anySeatActive = PLAYERS.some(seat => (tableData.seats[seat] || '').trim() !== '');
    const anySpectatorActive = (tableData.spectators || []).length > 0;

    if (!anySeatActive && !anySpectatorActive) {
        // Nessuno è realmente online al tavolo: reset completo così il codice può essere riusato quante volte si vuole
        tableData.gameStarted = false;
        tableData.creator = null;
        tableData.creatorNick = null;
        tableData.bids = [];
        tableData.biddingEnded = false;
        tableData.contract = null;
        tableData.hands = null;
        tableData.initialHands = null;
        tableData.trick = { north: null, east: null, south: null, west: null };
        tableData.trickLedSuit = null;
        tableData.trickWaitingClear = false;
        tableData.handCompleted = false;
        tableData.tricksWon = { ns: 0, ew: 0 };
        tableData.trickHistory = [];
        tableData.playedCards = [];
        tableData.presence = {};
        changed = true;
    }

    return changed;
}

setInterval(() => {
    if (gameState.mode === 'solo' || !gameState.tablePin) return;
    const inGame = document.getElementById('game-container')?.style.display !== 'none';
    const inLobbySeat = document.getElementById('seat-selection')?.style.display !== 'none';
    if (inGame) {
        touchMyPresence();
    } else if (inLobbySeat) {
        const storageKey = `bridge_table_${gameState.tablePin}`;
        let tableData = null;
        try { tableData = JSON.parse(localStorage.getItem(storageKey)); } catch (_) {}
        if (tableData && pruneStalePresences(tableData)) {
            localStorage.setItem(storageKey, JSON.stringify(tableData));
            syncTableState();
        }
    }
}, 5000);

function syncTableState() {
    if (!gameState.tablePin) return;
    const storageKey = `bridge_table_${gameState.tablePin}`;
    let tableData;
    try { tableData = JSON.parse(localStorage.getItem(storageKey)); } catch(e) { tableData = null; }

    if (!tableData || typeof tableData !== 'object' || !tableData.seats) {
        tableData = {
            creator: null,
            creatorNick: null,
            seats: { north: '', east: '', south: '', west: '' },
            spectators: [],
            micStates: { north: false, east: false, south: false, west: false },
            spectatorMicStates: {},
            presence: {}
        };
        localStorage.setItem(storageKey, JSON.stringify(tableData));
    } else if (pruneStalePresences(tableData)) {
        localStorage.setItem(storageKey, JSON.stringify(tableData));
    }

    gameState.tableCreator = tableData.creator;
    gameState.tableCreatorNick = tableData.creatorNick || null;
    gameState.spectators = tableData.spectators || [];
    gameState.micStates = tableData.micStates || { north: false, east: false, south: false, west: false };
    gameState.spectatorMicStates = tableData.spectatorMicStates || {};
    let occupiedCount = 0;

    PLAYERS.forEach(seat => {
        const btn = document.getElementById(`seat-${seat}`);
        const occupant = tableData.seats[seat] || '';

        if (occupant) {
            occupiedCount++;
            gameState.playersNames[seat] = occupant;
            if (btn) {
                btn.disabled = true;
                btn.classList.add('occupied');
                btn.innerText = `${seat.toUpperCase()} (${occupant})`;
            }
        } else {
            gameState.playersNames[seat] = '';
            if (btn) {
                btn.disabled = false;
                btn.classList.remove('occupied');
                btn.innerText = seat.toUpperCase();
            }
        }
    });

    const btnVisitatore = document.getElementById('btn-visitatore');
    if (btnVisitatore) {
        btnVisitatore.style.display = (occupiedCount === 4 || gameState.mode === 'insegnare' || gameState.mode === 'amici') ? 'block' : 'none';
    }
}

function saveMultiplayerState() {
    if (!gameState.tablePin || gameState.mode === 'solo') return;
    const storageKey = `bridge_table_${gameState.tablePin}`;
    let tableData = JSON.parse(localStorage.getItem(storageKey)) || {};
    const presence = getPresenceMap(tableData);
    const now = Date.now();
    const nick = (document.getElementById('lobby-nick')?.value || '').trim();

    if (gameState.mySeat === 'spectator' && nick) {
        presence['spectator:' + nick] = now;
    } else if (gameState.mode === 'insegnare' && Array.isArray(gameState.mySeatsInsegnare)) {
        gameState.mySeatsInsegnare.forEach(s => { if (s) presence['seat:' + s] = now; });
    } else if (gameState.mySeat && gameState.mySeat !== 'spectator') {
        presence['seat:' + gameState.mySeat] = now;
    }

    tableData.gameStarted = true;
    tableData.seats = gameState.playersNames;
    tableData.spectators = gameState.spectators;
    tableData.micStates = gameState.micStates;
    tableData.spectatorMicStates = gameState.spectatorMicStates;
    tableData.creator = gameState.tableCreator;
    tableData.creatorNick = gameState.tableCreatorNick;
    tableData.preparedHands = gameState.preparedHands;
    tableData.preparedHandsSource = gameState.preparedHandsSource;
    tableData.bids = gameState.bids;
    tableData.currentBidder = gameState.currentBidder;
    tableData.biddingEnded = gameState.biddingEnded;
    tableData.handCompleted = !!gameState.handCompleted;
    tableData.contract = gameState.contract;
    tableData.hands = gameState.hands;
    tableData.initialHands = gameState.initialHands;
    tableData.dealer = gameState.dealer;
    tableData.boardNum = gameState.boardNum;
    tableData.currentTurn = gameState.currentTurn;
    tableData.trick = gameState.trick;
    tableData.trickLedSuit = gameState.trickLedSuit;
    tableData.trickWaitingClear = !!gameState.trickWaitingClear;
    tableData.tricksWon = gameState.tricksWon;
    tableData.trickHistory = gameState.trickHistory;
    tableData.playedCards = gameState.playedCards;
    tableData.trumpSuit = gameState.trumpSuit;
    tableData.declarer = gameState.declarer;
    localStorage.setItem(storageKey, JSON.stringify(tableData));
}

function syncMultiplayerState() {
    if (!gameState.tablePin || gameState.mode === 'solo') return;
    const storageKey = `bridge_table_${gameState.tablePin}`;
    let tableData;
    try { tableData = JSON.parse(localStorage.getItem(storageKey)); } catch(e) {}
    if (!tableData) return;

    let updated = false;

    if (tableData.seats) {
        PLAYERS.forEach(seat => {
            const val = tableData.seats[seat] || '';
            if (gameState.playersNames[seat] !== val) {
                gameState.playersNames[seat] = val;
                updated = true;
            }
        });
    }

    if (tableData.spectators && JSON.stringify(tableData.spectators) !== JSON.stringify(gameState.spectators)) {
        gameState.spectators = tableData.spectators;
        updated = true;
    }

    if (tableData.micStates && JSON.stringify(tableData.micStates) !== JSON.stringify(gameState.micStates)) {
        gameState.micStates = tableData.micStates;
        updated = true;
    }

    if (tableData.spectatorMicStates && JSON.stringify(tableData.spectatorMicStates) !== JSON.stringify(gameState.spectatorMicStates)) {
        gameState.spectatorMicStates = tableData.spectatorMicStates;
        updated = true;
    }

    if (tableData.preparedHands && JSON.stringify(tableData.preparedHands) !== JSON.stringify(gameState.preparedHands)) {
        gameState.preparedHands = tableData.preparedHands;
        gameState.preparedHandsSource = tableData.preparedHandsSource || '';
        updatePreparedHandsStatus();
        updated = true;
    }

    if (tableData.gameStarted && tableData.hands) {
        // Caricare prima tutti i dati che determinano la licita: checkBiddingEnd
        // usa dealer e bids per ricavare dichiarante e attacco.
        gameState.bids = (typeof normalizeBidsArray === 'function') ? normalizeBidsArray(tableData.bids) : (Array.isArray(tableData.bids) ? tableData.bids : []);
        gameState.currentBidder = tableData.currentBidder ?? gameState.currentBidder;
        gameState.dealer = tableData.dealer ?? gameState.dealer;
        gameState.handCompleted = !!tableData.handCompleted;
        gameState.hands = tableData.hands;
        gameState.initialHands = tableData.initialHands || tableData.hands;
        gameState.boardNum = tableData.boardNum ?? gameState.boardNum;
        // La licita ricevuta è la fonte autorevole: non fidarsi di contract/declarer
        // salvati da un client che potrebbe aver pubblicato uno stato parziale o obsoleto.
        const rawTrick = tableData.trick || {};
        gameState.trick = {
            north: rawTrick.north || null,
            east: rawTrick.east || null,
            south: rawTrick.south || null,
            west: rawTrick.west || null
        };
        gameState.trickLedSuit = tableData.trickLedSuit ?? null;
        gameState.trickWaitingClear = !!tableData.trickWaitingClear;
        gameState.tricksWon = tableData.tricksWon || { ns: 0, ew: 0 };
        gameState.trickHistory = tableData.trickHistory || [];
        gameState.playedCards = Array.isArray(tableData.playedCards) ? tableData.playedCards : [];
        const trickHasCards = PLAYERS.some(seat => !!gameState.trick[seat]);
        const playAlreadyStarted = gameState.playedCards.length > 0 || trickHasCards ||
            (gameState.trickHistory && gameState.trickHistory.length > 0);
        const remoteTurn = Number.isInteger(Number(tableData.currentTurn)) ? Number(tableData.currentTurn) : gameState.currentTurn;
        const auction = (typeof getAuctionResult === 'function')
            ? getAuctionResult(gameState.bids, gameState.dealer)
            : null;
        if (auction && auction.ended) {
            checkBiddingEnd();
            if (!auction.allPass && playAlreadyStarted) gameState.currentTurn = remoteTurn;
        } else {
            gameState.biddingEnded = false;
            gameState.contract = null;
            gameState.declarer = null;
            gameState.trumpSuit = null;
            gameState.currentTurn = remoteTurn;
            const lastBox = document.getElementById('last-hand-box');
            if (lastBox) lastBox.style.display = 'none';
        }
        updated = true;
    }

    if (updated) {
        updateUI();
    }
}

function handleNickKeyDown(event) {
    if (event.key === 'Enter') {
        event.preventDefault();
        confirmNickname();
    }
}

function joinSeat(seat) {
    const nick = document.getElementById('lobby-nick').value.trim() || 'Giocatore';
    const storageKey = `bridge_table_${gameState.tablePin}`;
    let tableData = JSON.parse(localStorage.getItem(storageKey)) || { seats: {}, spectators: [], micStates: {}, presence: {} };
    if (!tableData.seats) tableData.seats = {};
    pruneStalePresences(tableData);
    const presence = getPresenceMap(tableData);

    if (tableData.seats[seat] && tableData.seats[seat] !== nick) {
        alert('Questo posto è occupato da un giocatore attualmente online!');
        syncTableState();
        return;
    }

    if (!tableData.creator) {
        tableData.creator = seat;
        gameState.tableCreator = seat;
    }
    if (!tableData.creatorNick) {
        tableData.creatorNick = nick;
        gameState.tableCreatorNick = nick;
    }

    const btn = document.getElementById(`seat-${seat}`);

    if (gameState.mode === 'insegnare') {
        if (btn.classList.contains('selected')) {
            btn.classList.remove('selected');
            tableData.seats[seat] = '';
            delete presence['seat:' + seat];
            gameState.playersNames[seat] = '';
            gameState.mySeatsInsegnare = gameState.mySeatsInsegnare.filter(s => s !== seat);
        } else {
            btn.classList.add('selected');
            tableData.seats[seat] = nick;
            presence['seat:' + seat] = Date.now();
            gameState.playersNames[seat] = nick;
            gameState.mySeatsInsegnare.push(seat);
        }
    } else {
        PLAYERS.forEach(s => {
            if (tableData.seats[s] === nick) {
                tableData.seats[s] = '';
                delete presence['seat:' + s];
            }
        });
        document.querySelectorAll('.seat-btn').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        gameState.mySeat = seat;
        tableData.seats[seat] = nick;
        presence['seat:' + seat] = Date.now();
        gameState.playersNames[seat] = nick;
    }

    localStorage.setItem(storageKey, JSON.stringify(tableData));

    const hasSelection = (gameState.mode === 'insegnare') ? gameState.mySeatsInsegnare.length > 0 : true;
    document.getElementById('btn-start-table').style.display = hasSelection ? 'block' : 'none';
}

function joinSpectator() {
    const nick = document.getElementById('lobby-nick').value.trim() || 'Visitatore';
    const storageKey = `bridge_table_${gameState.tablePin}`;
    let tableData = JSON.parse(localStorage.getItem(storageKey)) || { seats: {}, spectators: [], micStates: {}, presence: {} };
    if (!tableData.spectators) tableData.spectators = [];
    const presence = getPresenceMap(tableData);

    if (!tableData.spectators.includes(nick)) {
        tableData.spectators.push(nick);
    }
    presence['spectator:' + nick] = Date.now();

    gameState.spectators = tableData.spectators;
    gameState.mySeat = 'spectator';
    localStorage.setItem(storageKey, JSON.stringify(tableData));

    document.querySelectorAll('.seat-btn').forEach(b => b.classList.remove('selected'));
    document.getElementById('btn-visitatore').classList.add('selected');
    enterMultiplayerTable();
}

function enterMultiplayerTable() {
    document.getElementById('lobby-panel').style.display = 'none';
    document.getElementById('game-container').style.display = 'flex';
    document.getElementById('btn-reveal').style.display = (gameState.mode === 'insegnare' && isTeachingMaster()) ? 'block' : 'none';
    updatePreparedHandsCommandVisibility();
    updatePreparedHandsStatus();
    touchMyPresence();

    const key = `bridge_table_${gameState.tablePin}`;
    let shared = null;
    try { shared = JSON.parse(localStorage.getItem(key)); } catch (_) {}
    if (shared && shared.gameStarted && shared.hands) {
        syncMultiplayerState();
        updateUI();
        if (typeof window.connectBridgeVoice === 'function') window.connectBridgeVoice();
        checkRobotTurn();
    } else if (gameState.mySeat === gameState.tableCreator) {
        initNewBoard();
    } else {
        const status = document.getElementById('status-bar');
        if (status) status.innerText = 'In attesa che il creatore del tavolo avvii la smazzata…';
        updateUI();
    }
}

function quitToLobby() {
    if (gameState.tablePin) {
        const storageKey = `bridge_table_${gameState.tablePin}`;
        let tableData = null;
        try { tableData = JSON.parse(localStorage.getItem(storageKey)); } catch (_) {}
        const nick = (document.getElementById('lobby-nick')?.value || '').trim();

        if (tableData) {
            const presence = getPresenceMap(tableData);
            if (tableData.spectators && nick) {
                tableData.spectators = tableData.spectators.filter(s => s !== nick);
                delete presence['spectator:' + nick];
            }
            if (tableData.spectatorMicStates && nick) {
                delete tableData.spectatorMicStates[nick];
            }
            if (tableData.seats && gameState.mySeat !== 'spectator') {
                if (gameState.mode === 'insegnare' && Array.isArray(gameState.mySeatsInsegnare)) {
                    gameState.mySeatsInsegnare.forEach(s => {
                        tableData.seats[s] = '';
                        delete presence['seat:' + s];
                    });
                } else if (gameState.mySeat) {
                    tableData.seats[gameState.mySeat] = '';
                    delete presence['seat:' + gameState.mySeat];
                }
            }

            pruneStalePresences(tableData);

            const anySeatActive = tableData.seats && PLAYERS.some(seat => (tableData.seats[seat] || '').trim() !== '');
            const anySpectatorActive = Array.isArray(tableData.spectators) && tableData.spectators.length > 0;

            if (!anySeatActive && !anySpectatorActive) {
                localStorage.removeItem(storageKey);
            } else {
                localStorage.setItem(storageKey, JSON.stringify(tableData));
            }
        }
    }

    if (gameState.localAudioStream) {
        gameState.localAudioStream.getTracks().forEach(track => track.stop());
        gameState.localAudioStream = null;
    }

    gameState.mySeat = 'south';
    gameState.mySeatsInsegnare = [];
    document.getElementById('game-container').style.display = 'none';
    document.getElementById('start-panel').style.display = 'flex';
}

async function toggleVisitorMicrophone(nick) {
    if (gameState.mode !== 'amici' && gameState.mode !== 'insegnare') return;
    const myNick = document.getElementById('lobby-nick').value.trim() || 'Visitatore';
    if (nick !== myNick) return;

    const currentState = !!gameState.spectatorMicStates[nick];
    if (!currentState) {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            gameState.localAudioStream = stream;
            gameState.spectatorMicStates[nick] = true;
        } catch (err) {
            alert("Impossibile accedere al microfono: " + err.message);
            return;
        }
    } else {
        if (gameState.localAudioStream) {
            gameState.localAudioStream.getTracks().forEach(track => track.stop());
            gameState.localAudioStream = null;
        }
        gameState.spectatorMicStates[nick] = false;
    }

    saveMultiplayerState();
    updateUI();
}
