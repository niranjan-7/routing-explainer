/**
 * Probe expressions for behaviour the TaskRouter docs leave open (see packages/expr/README.md,
 * "Unverified"). Each is run through TaskRouter's Workers filter and through our evaluator, over
 * the workspace's real workers; any difference is a bug in our assumptions, not in the workspace.
 * They are worker-only expressions, so they work in any workspace with workers.
 */
export interface Probe {
  label: string;
  expression: string;
}

export const PROBES: Probe[] = [
  { label: 'Baseline: inequality on a built-in field', expression: 'friendly_name != ""' },
  {
    label: 'Keywords are case-insensitive (lowercase has/and)',
    expression: 'friendly_name has "x" or sid != ""',
  },
  { label: 'Single = means equality', expression: 'friendly_name = friendly_name' },
  { label: 'Missing attribute: == is false', expression: 'zz_missing == "x"' },
  { label: 'Missing attribute: != is false (not true)', expression: 'zz_missing != "x"' },
  { label: 'Missing attribute: NOT IN is false (not true)', expression: 'zz_missing NOT IN ["x"]' },
  { label: 'Missing attribute: ordering is false', expression: 'zz_missing < 5' },
  { label: 'Type mismatch: == between number and string', expression: 'friendly_name == 3' },
  { label: 'Type mismatch: != between number and string', expression: 'friendly_name != 3' },
  {
    label: 'String equality is case-sensitive',
    expression: 'friendly_name == "NO_SUCH_NAME_UPPER"',
  },
  { label: 'Strings order lexicographically', expression: 'friendly_name < "c"' },
  { label: 'CONTAINS is substring (CONTAINS)', expression: 'friendly_name CONTAINS "a"' },
  { label: 'NOT IN against a list', expression: 'friendly_name NOT IN ["ann", "ben"]' },
  { label: 'AND binds tighter than OR', expression: 'sid != "" OR sid == "" AND sid == "x"' },
  {
    label: 'Prefix NOT is rejected by us: does TaskRouter accept it?',
    expression: 'NOT friendly_name == "x"',
  },
  { label: "Docs list '>-' as string contains: does it work?", expression: 'friendly_name >- "a"' },
  {
    label: "Docs list '<-' as value in list: does it work?",
    expression: 'friendly_name <- ["ann", "ben"]',
  },
];
