-- Recorded structural analysis (FEA) runs per document, branch and Component tab,
-- so engineers can inspect, compare and revisit past studies without mutating CAD history.
CREATE TABLE IF NOT EXISTS fea_runs (
    id                 TEXT PRIMARY KEY,
    document_id        TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    branch_id          TEXT NOT NULL,
    tab_id             TEXT NOT NULL,
    seq                INTEGER NOT NULL DEFAULT 0,
    user_id            TEXT,
    label              TEXT,
    source             TEXT NOT NULL DEFAULT 'panel',
    field_hash         TEXT,
    part_id            TEXT,
    part_name          TEXT,
    material_key       TEXT,
    material_name      TEXT,
    print_up           TEXT,
    infill             REAL,
    target_sf          REAL NOT NULL DEFAULT 2.0,
    min_sf             REAL NOT NULL,
    max_vm_mpa         REAL NOT NULL,
    max_defl_mm        REAL NOT NULL,
    governed_by        TEXT NOT NULL DEFAULT '',
    verdict            TEXT NOT NULL DEFAULT '',
    critical_height_mm REAL,
    weak_spot_json     TEXT,
    fixture_count      INTEGER NOT NULL DEFAULT 0,
    load_count         INTEGER NOT NULL DEFAULT 0,
    setup_json         TEXT NOT NULL,
    result_json        TEXT NOT NULL,
    created_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fea_runs_doc_branch_tab
    ON fea_runs(document_id, branch_id, tab_id, created_at DESC);
