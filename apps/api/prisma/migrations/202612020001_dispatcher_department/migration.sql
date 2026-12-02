-- Accounts that are not dispatchers (owner, 02.12): accounting and IT sign in to OPS too.
-- Additive only: one column with a default, every existing account stays in the dispatch desk ('dispatch'); no row is rewritten.
ALTER TABLE "Dispatcher" ADD COLUMN "department" TEXT NOT NULL DEFAULT 'dispatch';
