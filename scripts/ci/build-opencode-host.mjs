// Keep a fresh development build on the pinned Intel compiler. The cache
// fingerprints this selector so an image change invalidates prior archives.
export function engineBuilder(mode) {
  if (mode === "development") return { host: "darwin-x64", runner: "macos-26-intel" };
  if (mode === "production") return { host: "darwin-arm64", runner: "macos-15" };
  throw new Error("Expected an explicit development or production engine build.");
}

export function requireEngineBuilder(mode, actual = process.platform + "-" + process.arch) {
  const { host } = engineBuilder(mode);
  if (actual !== host) throw new Error(`The ${mode} engine builder must be ${host}, got ${actual}.`);
}
