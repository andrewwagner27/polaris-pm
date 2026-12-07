// Captures the Edge Function's request handler instead of opening a port, so the harness can call it directly.
// deno-lint-ignore no-explicit-any
export function serve(handler: (req: Request) => Promise<Response>) { (globalThis as any).__edgeHandler = handler; }
