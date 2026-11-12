// Where Load demo data puts its project on a site that may already have projects (#12).
// Pure, so it is unit-tested.
export const DEMO_NAME = 'Tenure Demo';
export const CANDIDATES = ['TNR', 'TNRD', 'TNR2', 'TNR3'];

// A project counts as Tenure's demo only if its name says so. Anyone else's TNR is left alone.
export const isOurs = (project) => String(project?.name ?? '').startsWith(DEMO_NAME);

/**
 * existing: { [key]: project | null } for each candidate (null = no such project).
 * takenNames: names of projects already on the site.
 * -> { key, create, name } or null when every candidate is someone else's project.
 */
export function chooseDemoProject(candidates, existing, takenNames = []) {
  for (const key of candidates) {
    const p = existing[key];
    if (p && isOurs(p)) return { key, create: false, name: p.name };
    if (!p) {
      const names = new Set(takenNames);
      const name = !names.has(DEMO_NAME) ? DEMO_NAME : `${DEMO_NAME} (${key})`;
      return names.has(name) ? null : { key, create: true, name };
    }
  }
  return null;
}
