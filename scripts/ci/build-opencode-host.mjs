// Only the development compiler moves off the capacity-constrained ARM64 pool.
// The compiler host is part of the cache key, independently of the lookup OS.
export function engineBuilder(mode) {
  if (mode === "development") return { host: "darwin-x64", runner: "macos-15-intel" };
  if (mode === "production") return { host: "darwin-arm64", runner: "macos-15" };
  throw new Error("Expected an explicit development or production engine build.");
}

export function requireEngineBuilder(mode, actual = process.platform + "-" + process.arch) {
  const { host } = engineBuilder(mode);
  if (actual !== host) throw new Error(`The ${mode} engine builder must be ${host}, got ${actual}.`);
}
