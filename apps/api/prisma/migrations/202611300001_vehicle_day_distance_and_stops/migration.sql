-- Analytics for the boss (owner, 30.11.2026): kilometres per truck and day and per tour, and the standstills of a truck with their reason.
-- Additive only: three new tables, no existing row or column changes.
CREATE TABLE "VehicleDayDistance" (
    "id" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "km" DOUBLE PRECISION NOT NULL,
    "odometerStartKm" DOUBLE PRECISION,
    "odometerEndKm" DOUBLE PRECISION,
    "source" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VehicleDayDistance_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VehicleDayDistance_vehicleId_day_key" ON "VehicleDayDistance"("vehicleId", "day");
CREATE INDEX "VehicleDayDistance_day_idx" ON "VehicleDayDistance"("day");
ALTER TABLE "VehicleDayDistance" ADD CONSTRAINT "VehicleDayDistance_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "VehicleStop" (
    "id" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "seconds" INTEGER NOT NULL,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "place" TEXT,
    "tourId" TEXT,
    "stopId" TEXT,
    "kind" TEXT NOT NULL,
    "tachoBreakSec" INTEGER NOT NULL DEFAULT 0,
    "tachoRestSec" INTEGER NOT NULL DEFAULT 0,
    "tachoWorkSec" INTEGER NOT NULL DEFAULT 0,
    "tachoWaitSec" INTEGER NOT NULL DEFAULT 0,
    "tachoDriveSec" INTEGER NOT NULL DEFAULT 0,
    "tachoSampledAt" TIMESTAMP(3),
    "reason" TEXT,
    "reasonNote" TEXT,
    "reasonByDispatcherId" TEXT,
    "reasonAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VehicleStop_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VehicleStop_vehicleId_startAt_key" ON "VehicleStop"("vehicleId", "startAt");
CREATE INDEX "VehicleStop_vehicleId_endAt_idx" ON "VehicleStop"("vehicleId", "endAt");
CREATE INDEX "VehicleStop_endAt_idx" ON "VehicleStop"("endAt");
ALTER TABLE "VehicleStop" ADD CONSTRAINT "VehicleStop_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "TourDistance" (
    "id" TEXT NOT NULL,
    "tourId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3),
    "startOdometerKm" DOUBLE PRECISION,
    "endOdometerKm" DOUBLE PRECISION,
    "km" DOUBLE PRECISION,
    "final" BOOLEAN NOT NULL DEFAULT false,
    "pointsJson" TEXT NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TourDistance_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TourDistance_tourId_key" ON "TourDistance"("tourId");
CREATE INDEX "TourDistance_vehicleId_startAt_idx" ON "TourDistance"("vehicleId", "startAt");
ALTER TABLE "TourDistance" ADD CONSTRAINT "TourDistance_tourId_fkey" FOREIGN KEY ("tourId") REFERENCES "Tour"("id") ON DELETE CASCADE ON UPDATE CASCADE;
