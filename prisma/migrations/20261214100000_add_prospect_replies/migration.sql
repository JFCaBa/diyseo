-- CreateEnum
CREATE TYPE "ProspectReplyClass" AS ENUM ('INTERESTED', 'INFO_REQUEST', 'NOT_INTERESTED', 'STOP', 'OTHER');

-- AlterEnum
ALTER TYPE "ProspectStatus" ADD VALUE 'BOUNCED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SuppressionReason" ADD VALUE 'BOUNCE';
ALTER TYPE "SuppressionReason" ADD VALUE 'REPLY_STOP';

-- AlterTable
ALTER TABLE "Prospect" ADD COLUMN     "bouncedAt" TIMESTAMP(3),
ADD COLUMN     "messageId" TEXT,
ADD COLUMN     "repliedVia" TEXT,
ADD COLUMN     "replyClass" "ProspectReplyClass",
ADD COLUMN     "replyClassifiedAt" TIMESTAMP(3),
ADD COLUMN     "replyClassifyAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "replyMatch" TEXT,
ADD COLUMN     "replySnippet" TEXT,
ADD COLUMN     "replySubject" TEXT;

-- AlterTable
ALTER TABLE "SiteMailConnection" ADD COLUMN     "imapCheckedAt" TIMESTAMP(3),
ADD COLUMN     "imapEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "imapError" TEXT,
ADD COLUMN     "imapHost" TEXT,
ADD COLUMN     "imapLastUid" INTEGER,
ADD COLUMN     "imapLeaseUntil" TIMESTAMP(3),
ADD COLUMN     "imapPasswordEncrypted" TEXT,
ADD COLUMN     "imapPort" INTEGER,
ADD COLUMN     "imapUidValidity" TEXT,
ADD COLUMN     "imapUsername" TEXT,
ADD COLUMN     "imapVerifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ProspectSentMessage" (
    "id" TEXT NOT NULL,
    "prospectId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProspectSentMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProspectReplyUsage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "day" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProspectReplyUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProspectSentMessage_messageId_key" ON "ProspectSentMessage"("messageId");

-- CreateIndex
CREATE INDEX "ProspectSentMessage_prospectId_idx" ON "ProspectSentMessage"("prospectId");

-- CreateIndex
CREATE UNIQUE INDEX "ProspectReplyUsage_workspaceId_day_key" ON "ProspectReplyUsage"("workspaceId", "day");

-- CreateIndex
CREATE INDEX "Prospect_siteProjectId_email_idx" ON "Prospect"("siteProjectId", "email");

-- AddForeignKey
ALTER TABLE "ProspectSentMessage" ADD CONSTRAINT "ProspectSentMessage_prospectId_fkey" FOREIGN KEY ("prospectId") REFERENCES "Prospect"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectReplyUsage" ADD CONSTRAINT "ProspectReplyUsage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

