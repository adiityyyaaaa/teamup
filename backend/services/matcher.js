// backend/services/matcher.js
// FIXED VERSION - Production-ready Node.js (Mongoose) matchmaking service
// Usage: const { tryMatchRequest } = require('./services/matcher');
// then call tryMatchRequest(newReq) after creating/saving the MatchRequest

const mongoose = require('mongoose');
const MatchRequest = require('../models/MatchRequest');
const Game = require('../models/Game');
const User = require('../models/User'); // optional, for user metadata if needed

// ----- CONFIG / TUNING -----
const REQUIRED_PLAYERS = {
  football: 10,      // 5v5
  cricket: 10,       // 5v5
  basketball: 6,     // 3v3
  volleyball: 8,     // 4v4
  tennis: 4,         // 2v2 (pair)
  badminton: 4,
  pickleball: 4,
  pool: 2,
  snooker: 2,
};

const MAX_SKILL_TOLERANCE = 4;        // expand skill band up to ±4
const MAX_RADIUS_EXPAND_STEPS = 2;    // how many times to expand radius if needed
const RADIUS_EXPAND_FACTOR = 1.5;     // multiply radius each expansion
const EARTH_RADIUS_KM = 6371;
const MIN_GAME_DURATION_MS = 30 * 60 * 1000; // 30 minutes minimum
const MAX_CANDIDATES_PER_QUERY = 100; // limit candidates to prevent performance issues

// scoring weights (sum ~1)
const WEIGHTS = { skill: 0.55, time: 0.30, distance: 0.15 };

// if your MongoDB doesn't support $near on the index for some reason, set fallback true
const USE_DB_GEO_NEAR = true;

// Enable debug logging
const DEBUG = false;
function log(...args) {
  if (DEBUG) console.log('[MATCHER]', ...args);
}

// ----- HELPERS -----

function toMs(d) { return (d instanceof Date) ? d.getTime() : new Date(d).getTime(); }

function timeOverlapFraction(a, b) {
  const start = Math.max(toMs(a.timeStart), toMs(b.timeStart));
  const end = Math.min(toMs(a.timeEnd), toMs(b.timeEnd));
  const overlapMs = Math.max(0, end - start);
  const durationA = Math.max(1, toMs(a.timeEnd) - toMs(a.timeStart));
  return overlapMs / durationA; // fraction between 0..1 relative to request a's window
}

// haversine distance in km; expects [lng,lat] arrays
function haversineKm([lng1, lat1], [lng2, lat2]) {
  const toRad = v => (v * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

function skillScore(aSkill, bSkill) {
  // normalized 0..1 (1 = identical)
  const diff = Math.abs(aSkill - bSkill);
  return 1 - Math.min(diff, 9) / 10;
}

function distanceScore(distanceKm, radiusKm) {
  if (distanceKm <= 0) return 1;
  const frac = Math.min(distanceKm / Math.max(radiusKm, 0.0001), 1.0);
  return 1 - frac; // 1 = same location, 0 = at or beyond radius
}

function compatibilityScore(newReq, candidate, distanceKm) {
  const s = skillScore(newReq.skill, candidate.skill);
  const t = timeOverlapFraction(newReq, candidate);
  const d = distanceScore(distanceKm, newReq.maxDistanceKm);
  return WEIGHTS.skill * s + WEIGHTS.time * t + WEIGHTS.distance * d;
}

function timeWindowsIntersect(requests) {
  const start = Math.max(...requests.map(r => toMs(r.timeStart)));
  const end = Math.min(...requests.map(r => toMs(r.timeEnd)));
  return start < end ? { start: new Date(start), end: new Date(end) } : null;
}

// Calculate centroid of all player locations
function calculateCentroid(requests) {
  const coords = requests.map(r => r.location.coordinates);
  const avgLng = coords.reduce((sum, [lng]) => sum + lng, 0) / coords.length;
  const avgLat = coords.reduce((sum, [, lat]) => sum + lat, 0) / coords.length;
  return {
    type: 'Point',
    coordinates: [avgLng, avgLat]
  };
}

// simple team balancing: greedily assign highest skill to the team with lower sum
// returns {teamA: [playerReqs], teamB: [...]}
function splitIntoBalancedTeams(requests) {
  // take players' skill values along with their ids
  const players = requests.map(r => ({ req: r, skill: r.skill }));
  // sort descending skill
  players.sort((a, b) => b.skill - a.skill);

  const teamA = [], teamB = [];
  let sumA = 0, sumB = 0;
  for (const p of players) {
    if (sumA <= sumB) {
      teamA.push(p.req);
      sumA += p.skill;
    } else {
      teamB.push(p.req);
      sumB += p.skill;
    }
  }
  return { teamA, teamB, sumA, sumB };
}

// fetch candidates using Mongo geo query if possible; fallback to time + skill then filter with haversine
async function fetchCandidatesWithinRadius(newReq, minSkill, maxSkill, radiusKm) {
  const meters = Math.round(radiusKm * 1000);

  // base filters (time overlap, sport, pending)
  const baseFilter = {
    _id: { $ne: newReq._id },
    sport: newReq.sport,
    status: 'pending',
    skill: { $gte: minSkill, $lte: maxSkill },
    timeStart: { $lt: newReq.timeEnd },
    timeEnd: { $gt: newReq.timeStart },
  };

  if (USE_DB_GEO_NEAR) {
    try {
      // try $near (returns in distance order)
      const q = {
        ...baseFilter,
        location: {
          $near: {
            $geometry: {
              type: 'Point',
              coordinates: newReq.location.coordinates,
            },
            $maxDistance: meters,
          },
        },
      };
      const candidates = await MatchRequest.find(q).limit(MAX_CANDIDATES_PER_QUERY).lean();
      // compute distances client-side for scoring
      return candidates.map(c => {
        const dist = haversineKm(newReq.location.coordinates, c.location.coordinates);
        return { req: c, distanceKm: dist };
      });
    } catch (err) {
      log('Geo query failed, falling back to haversine:', err.message);
      // Fall through to manual haversine calculation
    }
  }

  // fallback: broad DB query (no geo), then filter in JS using haversine
  const approxCandidates = await MatchRequest.find(baseFilter).limit(MAX_CANDIDATES_PER_QUERY * 2).lean();
  const filtered = approxCandidates.map(c => {
    const dist = haversineKm(newReq.location.coordinates, c.location.coordinates);
    return { req: c, distanceKm: dist };
  }).filter(x => x.distanceKm <= radiusKm);

  return filtered.slice(0, MAX_CANDIDATES_PER_QUERY);
}

// ----- MAIN TRY MATCH -----

/**
 * Try to match a single newly created MatchRequest (newReq).
 * Returns the created Game if found, otherwise null.
 *
 * Important: newReq should be the saved MatchRequest document (with _id and location coordinates).
 */
async function tryMatchRequest(newReq) {
  // FIX #1: Validate input
  if (!newReq || !newReq._id) {
    throw new Error('Invalid request: newReq must be a saved document with _id');
  }

  if (!newReq.location?.coordinates || newReq.location.coordinates.length !== 2) {
    throw new Error('Invalid location coordinates');
  }

  // FIX #2: Prevent duplicate matching - reload to check current status
  const currentReq = await MatchRequest.findById(newReq._id);
  if (!currentReq || currentReq.status !== 'pending') {
    log(`Request ${newReq._id} is not pending (status: ${currentReq?.status}), skipping`);
    return null;
  }

  const sport = newReq.sport;
  const requiredPlayers = REQUIRED_PLAYERS[sport] || 4;

  log(`Trying to match request ${newReq._id} for ${sport}, need ${requiredPlayers} players`);

  // FIX #3: Optimize queries - fetch all candidates once with max tolerance
  const maxMinSkill = Math.max(1, newReq.skill - MAX_SKILL_TOLERANCE);
  const maxMaxSkill = Math.min(10, newReq.skill + MAX_SKILL_TOLERANCE);

  log(`Fetching candidates with skill ${maxMinSkill}-${maxMaxSkill} within ${newReq.maxDistanceKm}km`);

  let allCandidatesWithDist = await fetchCandidatesWithinRadius(
    newReq,
    maxMinSkill,
    maxMaxSkill,
    newReq.maxDistanceKm
  );

  log(`Found ${allCandidatesWithDist.length} initial candidates`);

  // group will contain request documents (not just ids). Always include the new request.
  let selectedGroup = [newReq];

  // Primary loop: expand skill tolerance gradually, using pre-fetched candidates
  for (let tol = 1; tol <= MAX_SKILL_TOLERANCE; tol++) {
    const minSkill = Math.max(1, newReq.skill - tol);
    const maxSkill = Math.min(10, newReq.skill + tol);

    // Filter already-fetched candidates by current tolerance
    const candidatesWithDist = allCandidatesWithDist.filter(
      ({ req }) => req.skill >= minSkill && req.skill <= maxSkill
    );

    log(`Tolerance ${tol}: ${candidatesWithDist.length} candidates in skill range ${minSkill}-${maxSkill}`);

    // score candidates
    const scored = candidatesWithDist.map(({ req, distanceKm }) => ({
      req,
      distanceKm,
      score: compatibilityScore(newReq, req, distanceKm),
    })).sort((a, b) => b.score - a.score);

    // fill group (avoid duplicates)
    const idsInGroup = new Set(selectedGroup.map(r => String(r._id)));
    for (const item of scored) {
      if (idsInGroup.has(String(item.req._id))) continue;
      selectedGroup.push(item.req);
      idsInGroup.add(String(item.req._id));
      if (selectedGroup.length >= requiredPlayers) break;
    }

    if (selectedGroup.length >= requiredPlayers) {
      log(`Found ${selectedGroup.length} players at tolerance ${tol}`);
      break; // success at this tolerance level
    }
  }

  // Optionally expand radius if still not enough
  if (selectedGroup.length < requiredPlayers && MAX_RADIUS_EXPAND_STEPS > 0) {
    let radius = newReq.maxDistanceKm;
    for (let step = 1; step <= MAX_RADIUS_EXPAND_STEPS && selectedGroup.length < requiredPlayers; step++) {
      radius = radius * RADIUS_EXPAND_FACTOR;
      log(`Expanding radius to ${radius.toFixed(2)}km (step ${step})`);

      // Fetch new candidates with expanded radius
      const expandedCandidates = await fetchCandidatesWithinRadius(
        newReq,
        maxMinSkill,
        maxMaxSkill,
        radius
      );

      // score and add
      const scored = expandedCandidates.map(({ req, distanceKm }) => ({
        req,
        distanceKm,
        score: compatibilityScore(newReq, req, distanceKm),
      })).sort((a, b) => b.score - a.score);

      const idsInGroup = new Set(selectedGroup.map(r => String(r._id)));
      for (const item of scored) {
        if (idsInGroup.has(String(item.req._id))) continue;
        selectedGroup.push(item.req);
        idsInGroup.add(String(item.req._id));
        if (selectedGroup.length >= requiredPlayers) break;
      }

      log(`After radius expansion: ${selectedGroup.length} players`);
    }
  }

  // if still not enough players, abort (leave requests pending)
  if (selectedGroup.length < requiredPlayers) {
    log(`Insufficient players: ${selectedGroup.length}/${requiredPlayers}`);
    return null;
  }

  // we have enough players: compute intersection time window
  const intersection = timeWindowsIntersect(selectedGroup);
  if (!intersection) {
    log('Time windows do not intersect');
    return null;
  }

  // FIX #4: Validate minimum game duration
  const gameDuration = intersection.end - intersection.start;
  if (gameDuration < MIN_GAME_DURATION_MS) {
    log(`Game duration too short: ${gameDuration / 60000} minutes (minimum: ${MIN_GAME_DURATION_MS / 60000})`);
    return null;
  }

  log(`Valid time window: ${intersection.start.toISOString()} to ${intersection.end.toISOString()}`);

  // Prepare Game document data
  const players = selectedGroup.map(r => r.user);
  const requests = selectedGroup.map(r => r._id);

  // FIX #5: Better location selection - use centroid
  const gameLocation = calculateCentroid(selectedGroup);

  const gameDoc = {
    sport,
    players,
    requests,
    timeStart: intersection.start,
    timeEnd: intersection.end,
    location: gameLocation,
    status: 'scheduled',
  };

  // Optional: split into two balanced teams for team sports
  let teams = null;
  if ((requiredPlayers > 2) && (requiredPlayers % 2 === 0)) {
    teams = splitIntoBalancedTeams(selectedGroup);
    gameDoc.teams = {
      teamA: teams.teamA.map(r => r.user),
      teamB: teams.teamB.map(r => r.user),
    };
    log(`Team balance: A=${teams.sumA.toFixed(1)} vs B=${teams.sumB.toFixed(1)}`);
  }

  // ----- FIX #6: Persist to DB with transaction and race condition protection -----
  let session = null;
  let useTransaction = true;

  try {
    session = await mongoose.startSession();
    session.startTransaction();
  } catch (err) {
    log('Transactions not supported (replica set required), proceeding without session');
    useTransaction = false;
  }

  try {
    // FIX #7: Race condition protection - re-check all requests are still pending
    const queryOptions = useTransaction ? { session } : {};
    const stillPending = await MatchRequest.find(
      { _id: { $in: requests }, status: 'pending' },
      null,
      queryOptions
    ).lean();

    if (stillPending.length !== requests.length) {
      const missingIds = requests.filter(id =>
        !stillPending.find(r => String(r._id) === String(id))
      );
      log(`Race condition detected: ${stillPending.length}/${requests.length} requests still pending. Missing: ${missingIds}`);

      if (useTransaction) {
        await session.abortTransaction();
        session.endSession();
      }
      return null;
    }

    // All requests still pending - create game and update statuses
    const createOptions = useTransaction ? [gameDoc, { session }] : [gameDoc];
    const createdGames = await Game.create(...createOptions);
    const createdGame = Array.isArray(createdGames) ? createdGames[0] : createdGames;

    await MatchRequest.updateMany(
      { _id: { $in: requests } },
      { $set: { status: 'matched', game: createdGame._id } },
      queryOptions
    );

    if (useTransaction) {
      await session.commitTransaction();
      session.endSession();
    }

    log(`Successfully created game ${createdGame._id} with ${requests.length} players`);
    return createdGame;

  } catch (err) {
    if (useTransaction && session) {
      await session.abortTransaction();
      session.endSession();
    }
    console.error('Matcher transaction failed:', err);
    return null;
  }
}

module.exports = { tryMatchRequest };
