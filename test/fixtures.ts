// Fixture loader for tests — uses Vite's eager raw glob so no node:fs typings
// are required (tsconfig restricts `types` to vitest/globals).

const files = import.meta.glob('./fixtures/*.bfl', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export const FIXTURE_NAMES = [
  'linear',
  'branch',
  'loop',
  'message',
  'pools',
  'complex',
  'lifecycle',
] as const;
export type FixtureName = (typeof FIXTURE_NAMES)[number];

export function fixture(name: FixtureName): string {
  const key = `./fixtures/${name}.bfl`;
  const src = files[key];
  if (src === undefined) throw new Error(`fixture not found: ${name}`);
  return src;
}
