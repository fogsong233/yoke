export function unrefTimer<T extends number | object>(timer: T): T {
  if (typeof timer === "object") (timer as { unref?: () => void }).unref?.();
  return timer;
}
