-- AlterTable
ALTER TABLE "Prospect" ADD COLUMN     "angleId" TEXT;

-- CreateTable
CREATE TABLE "ProspectAngle" (
    "id" TEXT NOT NULL,
    "siteProjectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "guidance" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProspectAngle_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProspectAngle_siteProjectId_archivedAt_idx" ON "ProspectAngle"("siteProjectId", "archivedAt");

-- CreateIndex
CREATE INDEX "Prospect_siteProjectId_angleId_idx" ON "Prospect"("siteProjectId", "angleId");

-- AddForeignKey
ALTER TABLE "Prospect" ADD CONSTRAINT "Prospect_angleId_fkey" FOREIGN KEY ("angleId") REFERENCES "ProspectAngle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectAngle" ADD CONSTRAINT "ProspectAngle_siteProjectId_fkey" FOREIGN KEY ("siteProjectId") REFERENCES "SiteProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
