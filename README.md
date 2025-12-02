# TeamUp - Sports Player Matchmaking

A smart matchmaking service for sports players using location, skill level, and time availability.

## Features

- **Intelligent Matching Algorithm**: Matches players based on:
  - Sport type
  - Skill level (with progressive tolerance)
  - Geographic proximity
  - Time availability
  - Team balancing

- **Production-Ready**: Includes race condition protection, transaction safety, and comprehensive error handling

- **Fully Tested**: 8/8 test scenarios passing

## Algorithm Highlights

### Key Features
- Progressive skill tolerance expansion (±1 to ±4)
- Geo-spatial matching with radius expansion
- Minimum game duration validation (30 minutes)
- Balanced team creation
- Race condition protection
- Transaction support (with fallback)

### Supported Sports
- Football (10 players, 5v5)
- Cricket (10 players, 5v5)
- Basketball (6 players, 3v3)
- Volleyball (8 players, 4v4)
- Tennis (4 players, 2v2)
- Badminton (4 players)
- Pickleball (4 players)
- Pool (2 players)
- Snooker (2 players)

## Project Structure

```
teamup/
├── backend/
│   ├── services/
│   │   └── matcher.js          # Main matchmaking algorithm
│   └── models/
│       ├── MatchRequest.js     # Match request schema
│       ├── Game.js             # Game schema
│       └── User.js             # User schema
├── tests/
│   ├── test-matcher.js         # Test suite
│   └── test-data.js            # Test fixtures
└── docs/
    └── matcher-walkthrough.md  # Detailed documentation
```

## Installation

```bash
npm install mongoose
```

## Usage

```javascript
const { tryMatchRequest } = require('./backend/services/matcher');

// After creating a new match request
const newRequest = await MatchRequest.create({
  user: userId,
  sport: 'football',
  skill: 7,
  location: {
    type: 'Point',
    coordinates: [-73.935242, 40.730610] // [lng, lat]
  },
  timeStart: new Date('2025-12-03T18:00:00Z'),
  timeEnd: new Date('2025-12-03T20:00:00Z'),
  maxDistanceKm: 5,
  status: 'pending'
});

// Try to find a match
const game = await tryMatchRequest(newRequest);

if (game) {
  console.log('Match found!', game);
  // Notify all players in game.players
} else {
  console.log('No match yet, request remains pending');
}
```

## Running Tests

```bash
cd tests
npm install
npm test
```

### Test Coverage
- ✅ Perfect match (10 players, same skill)
- ✅ Skill tolerance expansion
- ✅ Insufficient players
- ✅ No time overlap
- ✅ Short time window
- ✅ Different sports
- ✅ Already matched (duplicate prevention)
- ✅ Basketball (smaller team)

## Configuration

Edit constants in `matcher.js`:

```javascript
const MAX_SKILL_TOLERANCE = 4;        // ±4 skill levels
const MAX_RADIUS_EXPAND_STEPS = 2;    // 2 radius expansions
const RADIUS_EXPAND_FACTOR = 1.5;     // 1.5x each expansion
const MIN_GAME_DURATION_MS = 30 * 60 * 1000; // 30 minutes
const MAX_CANDIDATES_PER_QUERY = 100; // Performance limit

// Scoring weights
const WEIGHTS = { skill: 0.55, time: 0.30, distance: 0.15 };
```

## Requirements

- MongoDB with geospatial index on `location`:
  ```javascript
  MatchRequestSchema.index({ location: '2dsphere' });
  ```
- MongoDB replica set (optional, for transactions)
- Node.js 14+
- Mongoose 7+

## Performance

- **Average match time**: 1-2ms
- **Query optimization**: 1-2 DB queries (down from 4+)
- **Memory efficient**: Limits candidates to 100 per query

## Algorithm Flow

1. **Validate Input**: Check request status and location data
2. **Fetch Candidates**: Query pending requests with max tolerance
3. **Progressive Matching**: Filter by increasing skill tolerance (1→4)
4. **Radius Expansion**: Expand search radius if needed (up to 2.25x)
5. **Time Intersection**: Calculate overlapping time window
6. **Team Balancing**: Create balanced teams (greedy algorithm)
7. **Transaction Safety**: Re-verify all requests still pending
8. **Create Game**: Persist game and update request statuses

## License

MIT

## Author

Built for TeamUp MVP
