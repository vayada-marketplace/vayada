/** A built-in role's name, by role key; a custom role carries its own name (AI pages, VAY-2512/2514). */
const ROLE_KEYS: Record<string, string> = {
  hotel_owner: "settings.team.accountAdmin",
  hotel_manager: "notifications.role.hotel_manager",
  front_desk: "notifications.role.front_desk",
  housekeeping: "notifications.role.housekeeping",
};

export function roleLabel(
  t: (key: string) => string,
  role: { roleName: string | null; roleKey: string },
): string {
  return role.roleName || t(ROLE_KEYS[role.roleKey] ?? "notifications.role.hotel_custom");
}
