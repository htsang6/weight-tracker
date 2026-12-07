ALTER TABLE tracker_state ADD COLUMN box_count INTEGER CHECK (box_count >= 0);
ALTER TABLE tracker_state ADD COLUMN box_weight_grams REAL CHECK (box_weight_grams > 0);
ALTER TABLE tracker_state ADD COLUMN box_tolerance_grams REAL
    CHECK (box_tolerance_grams > 0 AND box_tolerance_grams < box_weight_grams / 2);
ALTER TABLE tracker_state ADD COLUMN box_baseline_raw REAL;
ALTER TABLE tracker_state ADD COLUMN box_candidate_raw REAL;
ALTER TABLE tracker_state ADD COLUMN inventory_revision INTEGER NOT NULL DEFAULT 0;
