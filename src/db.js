const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

// Ensure data directory exists. DATA_DIR overrides the default so tests
// and smoke runs can use an isolated database without touching real data.
const dataDir = process.env.DATA_DIR || path.join(__dirname, '../data');
if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
}

// Open database
const db = new Database(path.join(dataDir, 'dashboard.db'));

// Enable WAL mode and foreign keys
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Create schema_version table if it doesn't exist
const createVersionTable = db.prepare(`
    CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER PRIMARY KEY
    )
`);
createVersionTable.run();

// Get current schema version
let currentVersion = db.prepare('SELECT version FROM schema_version').get();
if (!currentVersion) {
    currentVersion = 0;
} else {
    currentVersion = currentVersion.version;
}

console.log(`[DB] Current schema version: ${currentVersion}`);

// Read all migration files sorted by filename
const migrationsDir = path.join(__dirname, '../migrations');
const migrationFiles = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort();

console.log(`[DB] Found ${migrationFiles.length} migration files`);

// Run pending migrations
for (const file of migrationFiles) {
    // Extract version number from filename (e.g., 002-v2-upgrade.sql -> 2)
    const match = file.match(/^(\d+)-/);
    if (!match) continue;
    
    const version = parseInt(match[1], 10);
    
    // Skip if already applied
    if (version <= currentVersion) {
        console.log(`[DB] Skipping migration ${file} (version ${version} <= current ${currentVersion})`);
        continue;
    }
    
    console.log(`[DB] Applying migration: ${file} (version ${version})`);
    
    const migrationPath = path.join(migrationsDir, file);
    const migrationSQL = fs.readFileSync(migrationPath, 'utf-8');
    
    // Execute migration in a transaction, statement by statement. Migration
    // files contain bare ALTER TABLE/ADD COLUMN statements that are NOT
    // idempotent; if a migration was interrupted previously (or a column
    // already exists), a re-run must not crash startup. "duplicate column
    // name" / "duplicate table name" errors from guarded re-runs are
    // tolerated; any other statement error aborts the transaction.
    const transaction = db.transaction(() => {
        for (const statement of migrationSQL.split(';')) {
            const trimmed = statement.trim();
            if (!trimmed) continue;
            try {
                db.exec(trimmed);
            } catch (err) {
                const message = String(err && err.message || err);
                if (/duplicate column name|already exists/i.test(message)) {
                    console.log(`[DB]   skipped already-applied statement: ${trimmed.slice(0, 60)}...`);
                    continue;
                }
                throw err;
            }
        }
        // Update schema_version
        db.prepare('REPLACE INTO schema_version (version) VALUES (?)').run(version);
    });
    
    transaction();  // Call the transaction, not run()
    console.log(`[DB] Migration ${file} applied successfully`);
    
    // Update current version for next iteration
    currentVersion = version;
}

console.log(`[DB] Schema version after migrations: ${currentVersion}`);

module.exports = db;
