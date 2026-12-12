/**
 * Node 26 has its own global `localStorage`, which is empty without a flag and
 * hides jsdom's: tests stub this one instead.
 */
export function createMemoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}
