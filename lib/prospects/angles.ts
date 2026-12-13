export const MAX_ANGLES = 3;
export const ANGLE_WINDOW_DAYS = 30;

export type AngleRef = { id: string; position: number };

/** Least used angle in the window; ties go to the lowest position. */
export function pickAngle(active: AngleRef[], counts: Record<string, number>): string | null {
  let best: AngleRef | null = null;
  let bestCount = 0;
  for (const angle of active) {
    const count = counts[angle.id] ?? 0;
    if (!best || count < bestCount || (count === bestCount && angle.position < best.position)) {
      best = angle;
      bestCount = count;
    }
  }
  return best ? best.id : null;
}

export type AngleInput = { id?: string; name: string; guidance: string };

export type AngleSavePlan = {
  create: Array<{ name: string; guidance: string; position: number }>;
  update: Array<{ id: string; name: string; guidance: string; position: number }>;
  archive: string[];
};

export function planAngleSave(
  activeIds: string[],
  submitted: AngleInput[],
): AngleSavePlan | "unknown_angle" | "too_many" {
  if (submitted.length > MAX_ANGLES) return "too_many";
  const active = new Set(activeIds);
  const plan: AngleSavePlan = { create: [], update: [], archive: [] };
  const kept = new Set<string>();
  submitted.forEach((item, position) => {
    if (item.id === undefined) {
      plan.create.push({ name: item.name, guidance: item.guidance, position });
    } else {
      kept.add(item.id);
      plan.update.push({ id: item.id, name: item.name, guidance: item.guidance, position });
    }
  });
  if (plan.update.some((u) => !active.has(u.id))) return "unknown_angle";
  if (kept.size !== plan.update.length) return "unknown_angle"; // same id submitted twice
  plan.archive = activeIds.filter((id) => !kept.has(id));
  return plan;
}
