type NamedDevice = { id: string; label: string };

export function deviceLabel(host: NamedDevice, devices: readonly NamedDevice[]) {
  if (!host.label) return host.id;
  return devices.some((h) => h.id !== host.id && h.label === host.label)
    ? host.label + " (" + host.id + ")"
    : host.label;
}
