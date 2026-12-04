declare module 'node:test' {
  export function test(name: string, fn: () => void | Promise<void>): void;
  export const mock: {
    timers: {
      enable(options?: { apis?: string[]; now?: number }): void;
      tick(ms: number): void;
      reset(): void;
    };
  };
}

declare module 'node:assert/strict' {
  export function equal(actual: unknown, expected: unknown, message?: string): void;
  export function ok(value: unknown, message?: string): void;
  export function deepEqual(actual: unknown, expected: unknown, message?: string): void;
}

declare module 'node:fs' {
  export function readFileSync(path: string | URL, encoding: 'utf8'): string;
}
