-- Tickets (owner, 14.12): an Auftrag that was not read, fields left in doubt, or a dispatcher's report.
-- Additive only: one new table, no existing row or column changes.
CREATE TABLE "Ticket" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "title" TEXT NOT NULL,
    "description" TEXT,
    "detailsJson" TEXT NOT NULL DEFAULT '{}',
    "dedupKey" TEXT,
    "documentId" TEXT,
    "vehicleId" TEXT,
    "createdByDispatcherId" TEXT,
    "resolvedByDispatcherId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "githubIssueNumber" INTEGER,
    "githubIssueUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Ticket_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Ticket_dedupKey_key" ON "Ticket"("dedupKey");
CREATE INDEX "Ticket_status_createdAt_idx" ON "Ticket"("status", "createdAt");
CREATE INDEX "Ticket_documentId_idx" ON "Ticket"("documentId");
