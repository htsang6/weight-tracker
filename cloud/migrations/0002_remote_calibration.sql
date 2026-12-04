CREATE TABLE tracker_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    samples TEXT,
    started_at INTEGER,
    sampled_at INTEGER,
    received_at INTEGER,
    offset REAL,
    factor REAL,
    revision INTEGER NOT NULL DEFAULT 0
);

INSERT INTO tracker_state (id) VALUES (1);
