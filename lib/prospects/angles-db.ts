import type { Prisma } from "@prisma/client";

import { lockWorkspace } from "@/lib/quota";

import { planAngleSave, type AngleInput } from "./angles";

/**
 * Applies the submitted angle list to a site inside the caller's transaction.
 * Takes the workspace lock first so two saves of the same site are serialized.
 * Nothing is written unless the whole submission is valid.
 */
export async function saveProfileAngles(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  siteId: string,
  submitted: AngleInput[],
  now: Date
): Promise<"ok" | "unknown_angle"> {
  await lockWorkspace(tx, workspaceId);
  const activeRows = await tx.prospectAngle.findMany({
    where: { siteProjectId: siteId, archivedAt: null, siteProject: { workspaceId } },
    select: { id: true }
  });
  const plan = planAngleSave(
    activeRows.map((row) => row.id),
    submitted
  );
  // The schema already caps the list at 3; treat anything else as a stale submission.
  if (plan === "unknown_angle" || plan === "too_many") return "unknown_angle";

  if (plan.archive.length > 0) {
    await tx.prospectAngle.updateMany({
      where: { id: { in: plan.archive }, siteProjectId: siteId },
      data: { archivedAt: now }
    });
  }
  for (const item of plan.update) {
    await tx.prospectAngle.updateMany({
      where: { id: item.id, siteProjectId: siteId, archivedAt: null },
      data: { name: item.name, guidance: item.guidance, position: item.position }
    });
  }
  for (const item of plan.create) {
    await tx.prospectAngle.create({ data: { siteProjectId: siteId, ...item } });
  }
  return "ok";
}

/** The site's active angles in display order, for the caller to hand back to the form after a save. */
export async function activeAngles(tx: Prisma.TransactionClient, workspaceId: string, siteId: string) {
  return tx.prospectAngle.findMany({
    where: { siteProjectId: siteId, archivedAt: null, siteProject: { workspaceId } },
    orderBy: { position: "asc" },
    select: { id: true, name: true, guidance: true }
  });
}
