// test-data.js
// Test fixtures and helper functions for matcher testing

const mongoose = require('mongoose');

// Sample user IDs (in real app these would be actual User IDs)
const userIds = Array.from({ length: 20 }, (_, i) => new mongoose.Types.ObjectId());

// Helper to create a match request
function createMatchRequest({
    id = new mongoose.Types.ObjectId(),
    userId,
    sport = 'football',
    skill = 5,
    lng = -73.935242,
    lat = 40.730610,
    timeStart = new Date(Date.now() + 60 * 60 * 1000), // 1 hour from now
    timeEnd = new Date(Date.now() + 120 * 60 * 1000),  // 2 hours from now
    maxDistanceKm = 5,
    status = 'pending'
} = {}) {
    return {
        _id: id,
        user: userId || new mongoose.Types.ObjectId(),
        sport,
        skill,
        location: {
            type: 'Point',
            coordinates: [lng, lat]
        },
        timeStart,
        timeEnd,
        maxDistanceKm,
        status
    };
}

// Test Scenario 1: Perfect match - 10 players, same skill, same location, overlapping time
function scenario1_PerfectMatch() {
    const baseTime = new Date('2025-12-03T18:00:00Z');
    const endTime = new Date('2025-12-03T20:00:00Z');

    const requests = Array.from({ length: 10 }, (_, i) =>
        createMatchRequest({
            userId: userIds[i],
            sport: 'football',
            skill: 5,
            lng: -73.935242 + (Math.random() - 0.5) * 0.01, // slight variation (within ~500m)
            lat: 40.730610 + (Math.random() - 0.5) * 0.01,
            timeStart: baseTime,
            timeEnd: endTime,
            maxDistanceKm: 5
        })
    );

    return {
        name: 'Perfect Match - 10 players, same skill, same location',
        requests,
        newRequestIndex: 0, // the first request triggers the match
        expectedMatch: true,
        expectedPlayers: 10
    };
}

// Test Scenario 2: Skill tolerance expansion needed
function scenario2_SkillTolerance() {
    const baseTime = new Date('2025-12-03T18:00:00Z');
    const endTime = new Date('2025-12-03T20:00:00Z');

    const requests = [
        // New request: skill 5
        createMatchRequest({
            userId: userIds[0],
            sport: 'football',
            skill: 5,
            lng: -73.935242,
            lat: 40.730610,
            timeStart: baseTime,
            timeEnd: endTime,
            maxDistanceKm: 5
        }),
        // 3 players at skill 5 (exact match)
        ...Array.from({ length: 3 }, (_, i) =>
            createMatchRequest({
                userId: userIds[i + 1],
                sport: 'football',
                skill: 5,
                lng: -73.935242 + (Math.random() - 0.5) * 0.01,
                lat: 40.730610 + (Math.random() - 0.5) * 0.01,
                timeStart: baseTime,
                timeEnd: endTime,
                maxDistanceKm: 5
            })
        ),
        // 3 players at skill 6-7 (tolerance 1-2)
        ...Array.from({ length: 3 }, (_, i) =>
            createMatchRequest({
                userId: userIds[i + 4],
                sport: 'football',
                skill: 6 + i % 2,
                lng: -73.935242 + (Math.random() - 0.5) * 0.01,
                lat: 40.730610 + (Math.random() - 0.5) * 0.01,
                timeStart: baseTime,
                timeEnd: endTime,
                maxDistanceKm: 5
            })
        ),
        // 3 players at skill 3-4 (tolerance 1-2)
        ...Array.from({ length: 3 }, (_, i) =>
            createMatchRequest({
                userId: userIds[i + 7],
                sport: 'football',
                skill: 4 - i % 2,
                lng: -73.935242 + (Math.random() - 0.5) * 0.01,
                lat: 40.730610 + (Math.random() - 0.5) * 0.01,
                timeStart: baseTime,
                timeEnd: endTime,
                maxDistanceKm: 5
            })
        )
    ];

    return {
        name: 'Skill Tolerance - mixed skills 3-7',
        requests,
        newRequestIndex: 0,
        expectedMatch: true,
        expectedPlayers: 10
    };
}

// Test Scenario 3: Insufficient players
function scenario3_InsufficientPlayers() {
    const baseTime = new Date('2025-12-03T18:00:00Z');
    const endTime = new Date('2025-12-03T20:00:00Z');

    const requests = Array.from({ length: 5 }, (_, i) =>
        createMatchRequest({
            userId: userIds[i],
            sport: 'football', // needs 10 players
            skill: 5,
            lng: -73.935242 + (Math.random() - 0.5) * 0.01,
            lat: 40.730610 + (Math.random() - 0.5) * 0.01,
            timeStart: baseTime,
            timeEnd: endTime,
            maxDistanceKm: 5
        })
    );

    return {
        name: 'Insufficient Players - only 5 of 10 needed',
        requests,
        newRequestIndex: 0,
        expectedMatch: false,
        expectedPlayers: 0
    };
}

// Test Scenario 4: No time overlap
function scenario4_NoTimeOverlap() {
    const requests = [
        // New request: 6pm-8pm
        createMatchRequest({
            userId: userIds[0],
            sport: 'football',
            skill: 5,
            lng: -73.935242,
            lat: 40.730610,
            timeStart: new Date('2025-12-03T18:00:00Z'),
            timeEnd: new Date('2025-12-03T20:00:00Z'),
            maxDistanceKm: 5
        }),
        // Other players: 9am-11am (no overlap)
        ...Array.from({ length: 9 }, (_, i) =>
            createMatchRequest({
                userId: userIds[i + 1],
                sport: 'football',
                skill: 5,
                lng: -73.935242 + (Math.random() - 0.5) * 0.01,
                lat: 40.730610 + (Math.random() - 0.5) * 0.01,
                timeStart: new Date('2025-12-03T09:00:00Z'),
                timeEnd: new Date('2025-12-03T11:00:00Z'),
                maxDistanceKm: 5
            })
        )
    ];

    return {
        name: 'No Time Overlap - disjoint time windows',
        requests,
        newRequestIndex: 0,
        expectedMatch: false,
        expectedPlayers: 0
    };
}

// Test Scenario 5: Short time intersection (less than 30 min)
function scenario5_ShortTimeWindow() {
    const requests = [
        // New request: 6:00pm-6:20pm (20 min window)
        createMatchRequest({
            userId: userIds[0],
            sport: 'football',
            skill: 5,
            lng: -73.935242,
            lat: 40.730610,
            timeStart: new Date('2025-12-03T18:00:00Z'),
            timeEnd: new Date('2025-12-03T18:20:00Z'),
            maxDistanceKm: 5
        }),
        // Other players: 6:15pm-8:00pm (only 5 min overlap)
        ...Array.from({ length: 9 }, (_, i) =>
            createMatchRequest({
                userId: userIds[i + 1],
                sport: 'football',
                skill: 5,
                lng: -73.935242 + (Math.random() - 0.5) * 0.01,
                lat: 40.730610 + (Math.random() - 0.5) * 0.01,
                timeStart: new Date('2025-12-03T18:15:00Z'),
                timeEnd: new Date('2025-12-03T20:00:00Z'),
                maxDistanceKm: 5
            })
        )
    ];

    return {
        name: 'Short Time Window - intersection < 30 min',
        requests,
        newRequestIndex: 0,
        expectedMatch: false, // should fail due to minimum duration check
        expectedPlayers: 0
    };
}

// Test Scenario 6: Different sports (shouldn't match)
function scenario6_DifferentSports() {
    const baseTime = new Date('2025-12-03T18:00:00Z');
    const endTime = new Date('2025-12-03T20:00:00Z');

    const requests = [
        // New request: football
        createMatchRequest({
            userId: userIds[0],
            sport: 'football',
            skill: 5,
            lng: -73.935242,
            lat: 40.730610,
            timeStart: baseTime,
            timeEnd: endTime,
            maxDistanceKm: 5
        }),
        // Other players: basketball
        ...Array.from({ length: 9 }, (_, i) =>
            createMatchRequest({
                userId: userIds[i + 1],
                sport: 'basketball',
                skill: 5,
                lng: -73.935242 + (Math.random() - 0.5) * 0.01,
                lat: 40.730610 + (Math.random() - 0.5) * 0.01,
                timeStart: baseTime,
                timeEnd: endTime,
                maxDistanceKm: 5
            })
        )
    ];

    return {
        name: 'Different Sports - football vs basketball',
        requests,
        newRequestIndex: 0,
        expectedMatch: false,
        expectedPlayers: 0
    };
}

// Test Scenario 7: Already matched request (duplicate prevention)
function scenario7_AlreadyMatched() {
    const baseTime = new Date('2025-12-03T18:00:00Z');
    const endTime = new Date('2025-12-03T20:00:00Z');

    const matchedRequest = createMatchRequest({
        userId: userIds[0],
        sport: 'football',
        skill: 5,
        lng: -73.935242,
        lat: 40.730610,
        timeStart: baseTime,
        timeEnd: endTime,
        maxDistanceKm: 5,
        status: 'matched' // already matched!
    });

    return {
        name: 'Already Matched - duplicate prevention test',
        requests: [matchedRequest],
        newRequestIndex: 0,
        expectedMatch: false,
        expectedPlayers: 0
    };
}

// Test Scenario 8: Basketball (smaller team - 6 players)
function scenario8_Basketball() {
    const baseTime = new Date('2025-12-03T18:00:00Z');
    const endTime = new Date('2025-12-03T20:00:00Z');

    const requests = Array.from({ length: 6 }, (_, i) =>
        createMatchRequest({
            userId: userIds[i],
            sport: 'basketball',
            skill: 5 + (i % 3), // skills 5-7
            lng: -73.935242 + (Math.random() - 0.5) * 0.01,
            lat: 40.730610 + (Math.random() - 0.5) * 0.01,
            timeStart: baseTime,
            timeEnd: endTime,
            maxDistanceKm: 5
        })
    );

    return {
        name: 'Basketball - 6 players (3v3)',
        requests,
        newRequestIndex: 0,
        expectedMatch: true,
        expectedPlayers: 6
    };
}

module.exports = {
    createMatchRequest,
    scenarios: {
        scenario1_PerfectMatch,
        scenario2_SkillTolerance,
        scenario3_InsufficientPlayers,
        scenario4_NoTimeOverlap,
        scenario5_ShortTimeWindow,
        scenario6_DifferentSports,
        scenario7_AlreadyMatched,
        scenario8_Basketball
    }
};
