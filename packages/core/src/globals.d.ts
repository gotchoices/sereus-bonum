// The few globals every Bonum runtime has (browsers, Node, React Native, NativeScript), declared
// narrowly. The core compiles without DOM or Node typings, so reaching for anything else (window,
// localStorage, fs, Buffer) is a type error, which is the point (docs/app-family.md § Layers).
declare var console: {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  log(...args: unknown[]): void;
};
declare var performance: { now(): number };
declare class TextDecoder {
  constructor(label?: string);
  decode(input?: Uint8Array): string;
}
declare class TextEncoder {
  encode(input?: string): Uint8Array;
}
declare var crypto: { randomUUID(): string };  // browsers, Node ≥19; the phone node kits polyfill it
