-- Migration 0004: Add per-user auto-revision snapshot toggle (default OFF = 0)

ALTER TABLE users ADD COLUMN auto_revision_enabled INTEGER NOT NULL DEFAULT 0;
