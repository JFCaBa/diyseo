-- CreateEnum
CREATE TYPE "ProspectStatus" AS ENUM ('QUEUED', 'NEW', 'SENDING', 'SENT', 'REPLIED', 'DISCARDED', 'AUTO_DISCARDED', 'NO_EMAIL', 'SUPPRESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "ProspectSource" AS ENUM ('SEARCH', 'CSV');

-- CreateEnum
CREATE TYPE "SuppressionReason" AS ENUM ('UNSUBSCRIBE', 'MANUAL', 'IMPORT');

-- AlterTable
ALTER TABLE "Account" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Session" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "User" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- CreateTable
CREATE TABLE "ProspectProfile" (
    "id" TEXT NOT NULL,
    "siteProjectId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "offer" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "locations" TEXT[],
    "language" TEXT NOT NULL,
    "country" TEXT NOT NULL DEFAULT 'es',
    "fitSignals" TEXT NOT NULL,
    "exclusionSignals" TEXT NOT NULL,
    "excludedDomains" TEXT[],
    "messageGuidance" TEXT NOT NULL,
    "links" TEXT[],
    "queries" TEXT[],
    "signature" TEXT NOT NULL,
    "dailyLimit" INTEGER NOT NULL DEFAULT 10,
    "acknowledgedByUserId" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "searchCursor" JSONB,
    "lastRunAt" TIMESTAMP(3),
    "runLeaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProspectProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Prospect" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "siteProjectId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "websiteUrl" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "emailKind" TEXT,
    "source" "ProspectSource" NOT NULL,
    "query" TEXT,
    "fit" INTEGER,
    "reason" TEXT,
    "size" TEXT,
    "signals" JSONB,
    "status" "ProspectStatus" NOT NULL,
    "subject" TEXT,
    "body" TEXT,
    "attemptId" TEXT,
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "sentVia" TEXT,
    "repliedAt" TIMESTAMP(3),
    "unsubscribedAt" TIMESTAMP(3),
    "unsubscribeToken" TEXT NOT NULL,
    "countedAt" TIMESTAMP(3),
    "scoredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Prospect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProspectSentHash" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProspectSentHash_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProspectSuppression" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "value" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "reason" "SuppressionReason" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProspectSuppression_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SiteMailConnection" (
    "id" TEXT NOT NULL,
    "siteProjectId" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "username" TEXT NOT NULL,
    "passwordEncrypted" TEXT NOT NULL,
    "fromName" TEXT NOT NULL,
    "fromAddress" TEXT NOT NULL,
    "replyTo" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "connectedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteMailConnection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProspectProfile_siteProjectId_key" ON "ProspectProfile"("siteProjectId");

-- CreateIndex
CREATE UNIQUE INDEX "Prospect_unsubscribeToken_key" ON "Prospect"("unsubscribeToken");

-- CreateIndex
CREATE INDEX "Prospect_workspaceId_domain_idx" ON "Prospect"("workspaceId", "domain");

-- CreateIndex
CREATE INDEX "Prospect_workspaceId_scoredAt_idx" ON "Prospect"("workspaceId", "scoredAt");

-- CreateIndex
CREATE INDEX "Prospect_siteProjectId_status_createdAt_idx" ON "Prospect"("siteProjectId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Prospect_workspaceId_countedAt_idx" ON "Prospect"("workspaceId", "countedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Prospect_siteProjectId_domain_key" ON "Prospect"("siteProjectId", "domain");

-- CreateIndex
CREATE INDEX "ProspectSentHash_workspaceId_domain_sentAt_idx" ON "ProspectSentHash"("workspaceId", "domain", "sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProspectSentHash_workspaceId_domain_bodyHash_key" ON "ProspectSentHash"("workspaceId", "domain", "bodyHash");

-- CreateIndex
CREATE INDEX "ProspectSuppression_value_idx" ON "ProspectSuppression"("value");

-- CreateIndex
CREATE UNIQUE INDEX "ProspectSuppression_workspaceId_value_key" ON "ProspectSuppression"("workspaceId", "value");

-- CreateIndex
CREATE UNIQUE INDEX "SiteMailConnection_siteProjectId_key" ON "SiteMailConnection"("siteProjectId");

-- AddForeignKey
ALTER TABLE "ProspectProfile" ADD CONSTRAINT "ProspectProfile_siteProjectId_fkey" FOREIGN KEY ("siteProjectId") REFERENCES "SiteProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Prospect" ADD CONSTRAINT "Prospect_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Prospect" ADD CONSTRAINT "Prospect_siteProjectId_fkey" FOREIGN KEY ("siteProjectId") REFERENCES "SiteProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectSentHash" ADD CONSTRAINT "ProspectSentHash_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectSuppression" ADD CONSTRAINT "ProspectSuppression_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SiteMailConnection" ADD CONSTRAINT "SiteMailConnection_siteProjectId_fkey" FOREIGN KEY ("siteProjectId") REFERENCES "SiteProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- NULLs are distinct in unique indexes: enforce one global (workspaceId IS NULL) row per value.
CREATE UNIQUE INDEX "ProspectSuppression_global_value_key" ON "ProspectSuppression"("value") WHERE "workspaceId" IS NULL;
