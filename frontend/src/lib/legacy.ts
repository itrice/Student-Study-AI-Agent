export function legacySettingsUrl(subpage: string): string | null {
  const configured = import.meta.env.VITE_LEGACY_APP_URL?.trim();
  if (!configured) return null;
  return `${configured.replace(/\/+$/, "")}/#settings/${subpage}`;
}
