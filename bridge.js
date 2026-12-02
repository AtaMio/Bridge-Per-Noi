function makeBid(bidStr) {
    if (gameState.biddingEnded) return;

    if (!isValidBid(bidStr, gameState.currentBidder, gameState.bids)) {
        return;
    }

    gameState.bids.push(bidStr);
    gameState.currentBidder = (gameState.currentBidder + 1) % 4;
    checkBiddingEnd();
    saveMultiplayerState();
    updateUI();
    checkRobotTurn();
}

function userPass() { makeBid('Passo'); }
function userSpecialBid(type) { makeBid(type); }

function undoLastBid() {
    if (gameState.bids.length > 0 && !gameState.biddingEnded) {
        gameState.bids.pop();
        gameState.currentBidder = (gameState.dealer + gameState.bids.length) % 4;
        saveMultiplayerState();
        updateUI();
    }
}

function toggleAlert() { alert('Allert registrato.'); }

function normalizeBidsArray(rawBids) {
    if (!rawBids) return [];
    if (Array.isArray(rawBids)) return rawBids.filter(b => typeof b === 'string' && b.length > 0);
    if (typeof rawBids === 'object') {
        return Object.keys(rawBids)
            .sort((a, b) => Number(a) - Number(b))
            .map(k => rawBids[k])
            .filter(b => typeof b === 'string' && b.length > 0);
    }
    return [];
}

function getAuctionResult(rawBids, dealer) {
    const bids = normalizeBidsArray(rawBids);
    const safeDealer = Number.isInteger(Number(dealer)) && Number(dealer) >= 0 && Number(dealer) <= 3
        ? Number(dealer) : 0;
    const isContractBid = b => typeof b === 'string' && b !== 'Passo' && b !== 'X' && b !== 'XX';
    let lastContractIdx = -1;
    for (let i = bids.length - 1; i >= 0; i--) {
        if (isContractBid(bids[i])) { lastContractIdx = i; break; }
    }

    // Una smazzata è passata solo se i primi quattro turni sono tutti Passo
    // e non è mai stata effettuata una dichiarazione di contratto.
    const allPass = lastContractIdx < 0 && bids.length >= 4 && bids.slice(0, 4).every(b => b === 'Passo');
    const passesAfterLastBid = lastContractIdx >= 0 ? bids.slice(lastContractIdx + 1) : [];
    const threePasses = lastContractIdx >= 0 && passesAfterLastBid.length >= 3 &&
        passesAfterLastBid.slice(-3).every(b => b === 'Passo');

    if (!allPass && !threePasses) {
        return { ended: false, allPass: false, contract: null, declarer: null, leader: null, bids };
    }
    if (allPass) {
        return { ended: true, allPass: true, contract: null, declarer: null, leader: null, bids };
    }

    const contract = bids[lastContractIdx];
    const strain = contract.includes('NT') ? 'NT' : contract.slice(-1);
    const lastBidderIdx = (safeDealer + lastContractIdx) % 4;
    const declaringSide = lastBidderIdx % 2;
    let declarerIdx = lastBidderIdx;

    // Il dichiarante è il primo giocatore della coppia che ha dichiarato
    // il seme finale del contratto, non necessariamente chi ha fatto l'ultima licita.
    for (let i = 0; i <= lastContractIdx; i++) {
        const bid = bids[i];
        if (!isContractBid(bid)) continue;
        const bidStrain = bid.includes('NT') ? 'NT' : bid.slice(-1);
        const bidderIdx = (safeDealer + i) % 4;
        if (bidStrain === strain && bidderIdx % 2 === declaringSide) {
            declarerIdx = bidderIdx;
            break;
        }
    }

    return {
        ended: true,
        allPass: false,
        contract,
        declarer: PLAYERS[declarerIdx],
        leader: PLAYERS[(declarerIdx + 1) % 4],
        bids
    };
}

function checkBiddingEnd() {
    const result = getAuctionResult(gameState.bids, gameState.dealer);
    gameState.bids = result.bids;
    if (!result.ended) return false;

    gameState.biddingEnded = true;
    gameState.contract = result.contract;
    gameState.declarer = result.declarer;
    gameState.trumpSuit = result.contract
        ? (result.contract.includes('NT') ? 'NT' : result.contract.slice(-1))
        : null;

    const lastBox = document.getElementById('last-hand-box');
    if (result.allPass) {
        gameState.currentTurn = (Number(gameState.dealer) + 4) % 4;
        const status = document.getElementById('status-bar');
        if (status) status.innerText = 'Tutti Passo - Smazzata licitata a vuoto.';
        showHandSummary();
        return true;
    }

    // All'inizio della giocata l'attacco spetta alla sinistra del dichiarante.
    // La sincronizzazione remota conserverà il turno solo se la mano è già iniziata.
    gameState.currentTurn = PLAYERS.indexOf(result.leader);
    if (lastBox) lastBox.style.display = 'none';
    const status = document.getElementById('status-bar');
    if (status) status.innerText = `Contratto: ${gameState.contract} (${gameState.declarer.toUpperCase()}). Muove ${result.leader.toUpperCase()}`;
    const scoreTracker = document.getElementById('score-tracker');
    const trickArea = document.getElementById('trick-area');
    if (scoreTracker) scoreTracker.style.display = 'block';
    if (trickArea) trickArea.style.display = 'grid';
    return true;
}

function clearCompletedTrickByLeader() {
    if (!gameState.trickWaitingClear) return false;
    const leaderSeat = PLAYERS[gameState.currentTurn];
    if (gameState.mode !== 'solo') {
        const dummySeat = (typeof getDummySeat === 'function') ? getDummySeat() : null;
        const isDeclarerActingForDummy = gameState.mode === 'amici' && dummySeat && leaderSeat === dummySeat && gameState.mySeat === gameState.declarer;
        const canClear = gameState.mySeat === leaderSeat ||
            isDeclarerActingForDummy ||
            (Array.isArray(gameState.mySeatsInsegnare) && gameState.mySeatsInsegnare.includes(leaderSeat));
        if (!canClear) return false;
    } else {
        if (!isHumanTurn(leaderSeat)) return false;
    }

    PLAYERS.forEach(p => gameState.trick[p] = null);
    gameState.trickLedSuit = null;
    gameState.trickWaitingClear = false;
    gameState.isProcessingTrick = false;

    const turnName = gameState.playersNames[leaderSeat] ? ` (${gameState.playersNames[leaderSeat]})` : '';
    const statusEl = document.getElementById('status-bar');
    if (statusEl) {
        statusEl.innerText = `Contratto: ${gameState.contract} (${gameState.declarer.toUpperCase()}) — Tocca a ${leaderSeat.toUpperCase()}${turnName}`;
    }

    saveMultiplayerState();
    updateUI();
    checkRobotTurn();
    return true;
}

function selectCard(seat, idx) {
    if (!gameState.biddingEnded || gameState.handCompleted) return;
    if (gameState.trickWaitingClear) {
        // Se chi deve giocare tocca direttamente una sua carta, raccoglie prima la presa sul tavolo e poi gioca la carta
        if (!clearCompletedTrickByLeader()) return;
    }
    if (gameState.isProcessingTrick) return;

    let turnPlayer = PLAYERS[gameState.currentTurn];
    // In multiplayer a client may play cards belonging to its assigned seat,
    // or dummy's cards when the client is the declarer.
    if (gameState.mode !== 'solo') {
        const dummySeat = (typeof getDummySeat === 'function') ? getDummySeat() : null;
        const isDeclarerPlayingDummy = gameState.mode === 'amici' && dummySeat && seat === dummySeat && gameState.mySeat === gameState.declarer;
        const ownsSeat = gameState.mySeat === seat ||
            isDeclarerPlayingDummy ||
            (Array.isArray(gameState.mySeatsInsegnare) && gameState.mySeatsInsegnare.includes(seat));
        if (!ownsSeat) return;
    }
    if (seat !== turnPlayer) return;

    let hand = gameState.hands[seat];
    if (!hand || !hand[idx]) return;
    let card = hand[idx];

    if (gameState.trickLedSuit) {
        let hasLedSuit = hand.some(c => c.suit === gameState.trickLedSuit);
        if (hasLedSuit && card.suit !== gameState.trickLedSuit) {
            alert(`Devi rispondere a seme (${gameState.trickLedSuit})!`);
            return;
        }
    }

    hand.splice(idx, 1);
    recordPlayedCard(seat, card);
    if (!gameState.trickLedSuit) {
        gameState.trickLedSuit = card.suit;
    }
    gameState.trick[seat] = card;
    gameState.currentTurn = (gameState.currentTurn + 1) % 4;

    let playedCardsCount = PLAYERS.filter(p => gameState.trick[p] !== null).length;
    if (playedCardsCount === 4) {
        finalizeTrickKeepOnTable();
    } else {
        saveMultiplayerState();
        updateUI();
        checkRobotTurn();
    }
}

function finalizeTrickKeepOnTable() {
    let winningPlayer = null;
    let highestRank = -1;

    if (gameState.trumpSuit && gameState.trumpSuit !== 'NT') {
        let trumpsPlayed = PLAYERS.filter(p => gameState.trick[p] && gameState.trick[p].suit === gameState.trumpSuit);
        if (trumpsPlayed.length > 0) {
            trumpsPlayed.forEach(p => {
                if (gameState.trick[p].weight > highestRank) {
                    highestRank = gameState.trick[p].weight;
                    winningPlayer = p;
                }
            });
        }
    }

    if (!winningPlayer) {
        let ledPlayed = PLAYERS.filter(p => gameState.trick[p] && gameState.trick[p].suit === gameState.trickLedSuit);
        ledPlayed.forEach(p => {
            if (gameState.trick[p].weight > highestRank) {
                highestRank = gameState.trick[p].weight;
                winningPlayer = p;
            }
        });
    }

    if (!winningPlayer) winningPlayer = PLAYERS[gameState.currentTurn];

    if (winningPlayer === 'north' || winningPlayer === 'south') {
        gameState.tricksWon.ns++;
    } else {
        gameState.tricksWon.ew++;
    }

    const tricksNsEl = document.getElementById('tricks-ns');
    const tricksEwEl = document.getElementById('tricks-ew');
    if (tricksNsEl) tricksNsEl.innerText = gameState.tricksWon.ns;
    if (tricksEwEl) tricksEwEl.innerText = gameState.tricksWon.ew;

    const completedTrick = {};
    PLAYERS.forEach(p => completedTrick[p] = gameState.trick[p]);
    gameState.trickHistory.push({
        leader: PLAYERS[(PLAYERS.indexOf(winningPlayer) + 1) % 4],
        ledSuit: gameState.trickLedSuit,
        cards: completedTrick,
        winner: winningPlayer
    });

    let winnerIdx = PLAYERS.indexOf(winningPlayer);
    gameState.currentTurn = winnerIdx;

    let totalTricks = gameState.tricksWon.ns + gameState.tricksWon.ew;
    if (totalTricks === 13) {
        // Alla 13a presa lascia le ultime 4 carte ben visibili al centro e chiude la mano in modo sincronizzato su tutti i dispositivi
        gameState.trickWaitingClear = false;
        gameState.isProcessingTrick = false;
        gameState.handCompleted = true;
        document.getElementById('status-bar').innerText = `Smazzata Conclusa! Prese N/S: ${gameState.tricksWon.ns} | Prese E/O: ${gameState.tricksWon.ew}. Clicca "Prossima Smazzata" per continuare.`;
        saveMultiplayerState();
        updateUI();
        showHandSummary();
        return;
    }

    // Le 4 carte restano sul tavolo finché chi ha vinto la presa (e deve giocare) non tocca il tavolo!
    gameState.trickWaitingClear = true;
    gameState.isProcessingTrick = false;

    const winnerName = gameState.playersNames[winningPlayer] ? ` (${gameState.playersNames[winningPlayer]})` : '';
    document.getElementById('status-bar').innerText = `Presa vinta da ${winningPlayer.toUpperCase()}${winnerName}. Tocca il tavolo per raccogliere le carte e giocare.`;

    saveMultiplayerState();
    updateUI();

    // In modalità Solo, se tocca a un robot giocare dopo la presa, raccoglie dopo una breve pausa
    if (gameState.mode === 'solo' && !isHumanTurn(winningPlayer)) {
        scheduleRobotMove(() => {
            PLAYERS.forEach(p => gameState.trick[p] = null);
            gameState.trickLedSuit = null;
            gameState.trickWaitingClear = false;
            saveMultiplayerState();
            updateUI();
            checkRobotTurn();
        }, 1200);
    }
}

function evaluateTrick() {
    finalizeTrickKeepOnTable();
}

function formatHandBySuitsHTML(hand) {
    if (!hand || !Array.isArray(hand)) return '';
    const suitSymbols = ['♠', '♥', '♦', '♣'];
    let html = '';
    suitSymbols.forEach(suit => {
        let isRed = ['♦', '♥'].includes(suit);
        let colorStyle = isRed ? 'color: #d90429;' : 'color: #ffffff;';
        let cardsOfSuit = hand.filter(c => c.suit === suit);
        let ranksStr = cardsOfSuit.map(c => c.val === 'T' ? '10' : c.val).join(' ');
        if (!ranksStr) ranksStr = '-';
        html += `<div style="font-family: monospace; font-size: 0.85rem;"><span style="${colorStyle} font-weight: bold;">${suit}</span> ${ranksStr}</div>`;
    });
    return html;
}

function calcBridgePoints(contract, declarerTricks) {
    if (!contract || contract === 'Passo') return 0;
    let level = parseInt(contract[0]);
    let strain = contract.slice(1);
    let target = 6 + level;
    let diff = declarerTricks - target;

    if (diff < 0) {
        return diff * 50;
    }

    let trickPts = 0;
    if (strain === '♣' || strain === '♦') {
        trickPts = level * 20;
    } else if (strain === '♥' || strain === '♠') {
        trickPts = level * 30;
    } else if (strain === 'NT') {
        trickPts = 40 + (level - 1) * 30;
    }

    let bonus = (trickPts >= 100) ? 300 : 50;
    if (level === 6) bonus += 500;
    if (level === 7) bonus += 1000;

    let overtrickPts = (strain === '♣' || strain === '♦') ? (diff * 20) : (diff * 30);

    return trickPts + bonus + overtrickPts;
}

function showHandSummary() {
    let box = document.getElementById('last-hand-box');
    let scoreDiv = document.getElementById('last-hand-score');
    let cardsDiv = document.getElementById('last-hand-cards');

    if (!box || !scoreDiv || !cardsDiv) return;

    box.style.display = 'block';

    let scoreHTML = '';
    if (!gameState.contract) {
        scoreHTML = '<strong>Esito:</strong> Tutti Passo (Smazzata a vuoto)';
    } else {
        let declarerTeam = (gameState.declarer === 'north' || gameState.declarer === 'south') ? 'NS' : 'EW';
        let declarerTricks = declarerTeam === 'NS' ? gameState.tricksWon.ns : gameState.tricksWon.ew;
        
        let level = parseInt(gameState.contract[0]);
        let target = 6 + level;
        let diff = declarerTricks - target;
        
        let bridgePoints = calcBridgePoints(gameState.contract, declarerTricks);
        let diffStr = diff >= 0 ? `+${diff}` : `${diff}`;
        let ptsStr = bridgePoints >= 0 ? `+${bridgePoints}` : `${bridgePoints}`;

        scoreHTML = `
            <strong>Contratto:</strong> ${gameState.contract} (${gameState.declarer.toUpperCase()})<br>
            <strong>Prese N/S:</strong> ${gameState.tricksWon.ns} | <strong>E/O:</strong> ${gameState.tricksWon.ew}<br>
            <strong>Esito:</strong> ${diff >= 0 ? 'Mantenuto' : 'Fatto cadere'} (${diffStr})<br>
            <strong>Punteggio:</strong> <span style="color:#52b788; font-weight:bold;">${ptsStr} (${declarerTeam})</span>
        `;
    }
    scoreDiv.innerHTML = scoreHTML;

    let cardsHTML = '';
    const playerLabels = { north: 'NORD', east: 'EST', south: 'SUD', west: 'OVEST' };
    
    PLAYERS.forEach(p => {
        let pName = gameState.playersNames[p] ? ` (${gameState.playersNames[p]})` : '';
        let initialHand = (gameState.initialHands && Array.isArray(gameState.initialHands[p]) && gameState.initialHands[p].length > 0) ? gameState.initialHands[p] : (gameState.hands ? gameState.hands[p] : []);
        cardsHTML += `
            <div style="margin-bottom: 8px;">
                <div style="font-weight: bold; color: #52b788; border-bottom: 1px solid #2d6a4f; margin-bottom: 2px;">
                    ${playerLabels[p]}${pName}
                </div>
                ${formatHandBySuitsHTML(initialHand)}
            </div>
        `;
    });
    cardsDiv.innerHTML = cardsHTML;
}

