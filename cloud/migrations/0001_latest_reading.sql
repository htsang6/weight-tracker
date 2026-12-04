CREATE TABLE latest_reading (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    grams REAL NOT NULL,
    received_at INTEGER NOT NULL
);
