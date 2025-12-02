// test-matcher.js
// Comprehensive test suite for the matchmaking algorithm

const { scenarios } = require('./test-data');

// Mock Mongoose and models since we're testing without a real database
class MockModel {
    constructor(collection) {
        this.collection = collection;
        this.data = [];
    }

    find(query = {}, projection = null, options = {}) {
        let results = [...this.data];

        // Filter by _id.$ne
        if (query._id?.$ne) {
            results = results.filter(doc => String(doc._id) !== String(query._id.$ne));
        }

        // Filter by _id.$in
        if (query._id?.$in) {
            const idSet = new Set(query._id.$in.map(id => String(id)));
            results = results.filter(doc => idSet.has(String(doc._id)));
        }

        // Filter by sport
        if (query.sport) {
            results = results.filter(doc => doc.sport === query.sport);
        }

        // Filter by status
        if (query.status) {
            results = results.filter(doc => doc.status === query.status);
        }

        // Filter by skill range
        if (query.skill) {
            if (query.skill.$gte !== undefined) {
                results = results.filter(doc => doc.skill >= query.skill.$gte);
            }
            if (query.skill.$lte !== undefined) {
                results = results.filter(doc => doc.skill <= query.skill.$lte);
            }
        }

        // Filter by time overlap
        if (query.timeStart || query.timeEnd) {
            results = results.filter(doc => {
                const timeOk = (!query.timeStart || doc.timeStart < query.timeStart.$lt) &&
                    (!query.timeEnd || doc.timeEnd > query.timeEnd.$gt);
                return timeOk;
            });
        }

        // Geo query (simple distance check)
        if (query.location?.$near) {
            const [targetLng, targetLat] = query.location.$near.$geometry.coordinates;
            const maxDistM = query.location.$near.$maxDistance;
            const maxDistKm = maxDistM / 1000;

            results = results.filter(doc => {
                const [lng, lat] = doc.location.coordinates;
                const dist = haversineKm([lng, lat], [targetLng, targetLat]);
                return dist <= maxDistKm;
            });

            // Sort by distance
            results.sort((a, b) => {
                const distA = haversineKm(a.location.coordinates, [targetLng, targetLat]);
                const distB = haversineKm(b.location.coordinates, [targetLng, targetLat]);
                return distA - distB;
            });
        }

        // Return a chainable query object (synchronous!)
        return {
            limit: function (n) {
                const limited = results.slice(0, n);
                return {
                    lean: () => Promise.resolve(limited)
                };
            },
            lean: () => Promise.resolve(results)
        };
    }

    async findById(id) {
        return this.data.find(doc => String(doc._id) === String(id)) || null;
    }

    async create(docs, options = {}) {
        const docsArray = Array.isArray(docs) ? docs : [docs];
        const created = docsArray.map(doc => ({ ...doc, _id: doc._id || new Date().getTime() }));
        this.data.push(...created);
        return created;
    }

    async updateMany(query, update, options = {}) {
        let updated = 0;

        if (query._id?.$in) {
            const idSet = new Set(query._id.$in.map(id => String(id)));
            this.data.forEach(doc => {
                if (idSet.has(String(doc._id))) {
                    Object.assign(doc, update.$set);
                    updated++;
                }
            });
        }

        return { modifiedCount: updated };
    }

    insert(docs) {
        const docsArray = Array.isArray(docs) ? docs : [docs];
        this.data.push(...docsArray);
    }

    clear() {
        this.data = [];
    }
}

// Haversine helper (same as in matcher)
const EARTH_RADIUS_KM = 6371;
function haversineKm([lng1, lat1], [lng2, lat2]) {
    const toRad = v => (v * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return EARTH_RADIUS_KM * c;
}

// Mock mongoose
const mockMatchRequest = new MockModel('matchrequests');
const mockGame = new MockModel('games');
const mockUser = new MockModel('users');

// Mock mongoose.startSession
const mockMongoose = {
    startSession: async () => {
        return {
            startTransaction: () => { },
            commitTransaction: async () => { },
            abortTransaction: async () => { },
            endSession: () => { }
        };
    },
    Types: {
        ObjectId: class ObjectId {
            constructor() {
                this.id = Math.random().toString(36).substring(7);
            }
            toString() {
                return this.id;
            }
        }
    }
};

// Create a custom require that returns our mocks
const Module = require('module');
const originalRequire = Module.prototype.require;

Module.prototype.require = function (id) {
    if (id === 'mongoose') {
        return mockMongoose;
    }
    if (id === '../models/MatchRequest' || id.endsWith('/models/MatchRequest')) {
        return mockMatchRequest;
    }
    if (id === '../models/Game' || id.endsWith('/models/Game')) {
        return mockGame;
    }
    if (id === '../models/User' || id.endsWith('/models/User')) {
        return mockUser;
    }
    return originalRequire.apply(this, arguments);
};

// Now require the matcher (it will use our mocks)
const { tryMatchRequest } = require('./matcher');

// Restore original require after loading matcher
Module.prototype.require = originalRequire;

// Test runner
async function runTest(scenario) {
    console.log(`\n${'='.repeat(70)}`);
    console.log(`TEST: ${scenario.name}`);
    console.log('='.repeat(70));

    // Clear previous data
    mockMatchRequest.clear();
    mockGame.clear();

    // Insert test requests
    mockMatchRequest.insert(scenario.requests);

    console.log(`Setup: ${scenario.requests.length} match requests created`);
    if (scenario.requests.length > 0) {
        console.log(`  Sport: ${scenario.requests[0].sport}`);
        console.log(`  Skill range: ${Math.min(...scenario.requests.map(r => r.skill))}-${Math.max(...scenario.requests.map(r => r.skill))}`);
        console.log(`  Status: ${scenario.requests[0].status}`);
    }

    // Get the new request that triggers matching
    const newReq = scenario.requests[scenario.newRequestIndex];

    console.log(`\nTrying to match request ${newReq._id}...`);

    const startTime = Date.now();
    const result = await tryMatchRequest(newReq);
    const duration = Date.now() - startTime;

    console.log(`\nResult (${duration}ms):`);

    if (result) {
        console.log(`  ✅ Match created!`);
        console.log(`  Game ID: ${result._id}`);
        console.log(`  Sport: ${result.sport}`);
        console.log(`  Players: ${result.players.length}`);
        console.log(`  Time: ${result.timeStart.toISOString()} to ${result.timeEnd.toISOString()}`);
        console.log(`  Duration: ${(result.timeEnd - result.timeStart) / 60000} minutes`);
        console.log(`  Location: [${result.location.coordinates[0].toFixed(6)}, ${result.location.coordinates[1].toFixed(6)}]`);

        if (result.teams) {
            console.log(`  Team A: ${result.teams.teamA.length} players`);
            console.log(`  Team B: ${result.teams.teamB.length} players`);
        }

        // Verify expectations
        if (scenario.expectedMatch && result.players.length === scenario.expectedPlayers) {
            console.log(`\n  ✅ PASS - Match created as expected`);
            return true;
        } else {
            console.log(`\n  ❌ FAIL - Expected ${scenario.expectedPlayers} players, got ${result.players.length}`);
            return false;
        }
    } else {
        console.log(`  ❌ No match created`);

        // Check if this was expected
        if (!scenario.expectedMatch) {
            console.log(`\n  ✅ PASS - No match as expected`);
            return true;
        } else {
            console.log(`\n  ❌ FAIL - Expected a match but got none`);
            return false;
        }
    }
}

// Main test execution
async function runAllTests() {
    console.log('\n');
    console.log('╔════════════════════════════════════════════════════════════════════╗');
    console.log('║         MATCHMAKING ALGORITHM - COMPREHENSIVE TEST SUITE          ║');
    console.log('╚════════════════════════════════════════════════════════════════════╝');

    const testScenarios = [
        scenarios.scenario1_PerfectMatch(),
        scenarios.scenario2_SkillTolerance(),
        scenarios.scenario3_InsufficientPlayers(),
        scenarios.scenario4_NoTimeOverlap(),
        scenarios.scenario5_ShortTimeWindow(),
        scenarios.scenario6_DifferentSports(),
        scenarios.scenario7_AlreadyMatched(),
        scenarios.scenario8_Basketball()
    ];

    const results = [];

    for (const scenario of testScenarios) {
        const passed = await runTest(scenario);
        results.push({ name: scenario.name, passed });
    }

    // Summary
    console.log('\n\n');
    console.log('╔════════════════════════════════════════════════════════════════════╗');
    console.log('║                          TEST SUMMARY                              ║');
    console.log('╚════════════════════════════════════════════════════════════════════╝');
    console.log('');

    results.forEach(({ name, passed }, i) => {
        const status = passed ? '✅ PASS' : '❌ FAIL';
        console.log(`  ${i + 1}. ${status} - ${name}`);
    });

    const passCount = results.filter(r => r.passed).length;
    const totalCount = results.length;

    console.log('');
    console.log(`  Total: ${passCount}/${totalCount} tests passed`);
    console.log('');

    if (passCount === totalCount) {
        console.log('  🎉 All tests passed!');
    } else {
        console.log(`  ⚠️  ${totalCount - passCount} test(s) failed`);
    }

    console.log('');
}

// Run tests
runAllTests().catch(err => {
    console.error('Test execution failed:', err);
    process.exit(1);
});
