import type { Prisma } from "@prisma/client";

import { lockWorkspace } from "@/lib/quota";

import { ANGLE_WINDOW_DAYS, pickAngle, planAngleSave, type AngleInput } from "./angles";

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

/**
 * The angle the next draft of a site should use: the active angle least used by the site's
 * prospects counted in the last 30 days (ties go to the lowest position). Null when the site has none.
 */
export async function chooseAngleFor(
  db: Pick<Prisma.TransactionClient, "prospectAngle" | "prospect">,
  siteId: string,
  now: Date
): Promise<{ id: string; name: string; guidance: string } | null> {
  const active = await db.prospectAngle.findMany({
    where: { siteProjectId: siteId, archivedAt: null },
    orderBy: { position: "asc" },
    select: { id: true, name: true, guidance: true, position: true }
  });
  if (active.length === 0) return null;
  const since = new Date(now.getTime() - ANGLE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const grouped = await db.prospect.groupBy({
    by: ["angleId"],
    where: { siteProjectId: siteId, countedAt: { gte: since }, angleId: { not: null } },
    _count: { _all: true }
  });
  const counts: Record<string, number> = {};
  for (const row of grouped) if (row.angleId) counts[row.angleId] = row._count._all;
  const id = pickAngle(active, counts);
  const chosen = active.find((angle) => angle.id === id);
  return chosen ? { id: chosen.id, name: chosen.name, guidance: chosen.guidance } : null;
}
