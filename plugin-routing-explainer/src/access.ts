/** Only supervisors and admins see the plugin (SPEC 5.4). The Functions enforce this again. */
export function canUseExplainer(roles: readonly string[] | undefined): boolean {
  return (roles ?? []).some((r) => r === 'supervisor' || r === 'admin');
}
