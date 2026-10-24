const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "../..");
const createdAt = new Date().toISOString();
const directory = path.join(
  root,
  ".uat-evidence/source-baselines",
  createdAt.replace(/[:.]/g, "-"),
);

function git(args, options = {}) {
  return execFileSync("git", args, { cwd: root, ...options }).toString();
}

function nullSeparated(value) {
  return value.split("\0").filter(Boolean);
}

function isReleaseSourcePath(file) {
  const normalized = file.replaceAll("\\", "/");
  if (
    /(^|\/)(?:node_modules|dist|build|coverage|test-results|playwright-report|\.uat-evidence|qa-evidence|\.db-backups|\.private-storage)(\/|$)/.test(
      normalized,
    )
  ) {
    return false;
  }
  if (/(^|\/)\.env(?:\.[^/]*)?$/.test(normalized) && !normalized.endsWith(".env.example")) {
    return false;
  }
  return true;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

const tracked = new Set(nullSeparated(git(["ls-files", "-z", "--cached"])));
const untracked = new Set(nullSeparated(git(["ls-files", "-z", "--others", "--exclude-standard"])));
const deletedTracked = [...tracked]
  .filter((file) => !fs.existsSync(path.join(root, file)))
  .sort();
const files = [...new Set([...tracked, ...untracked])]
  .filter(isReleaseSourcePath)
  .filter((file) => {
    const absolutePath = path.join(root, file);
    if (!fs.existsSync(absolutePath)) return false;
    const stat = fs.lstatSync(absolutePath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Release source set cannot contain a symbolic link: ${file}`);
    }
    return stat.isFile();
  })
  .sort();

const privateKeyFiles = [];
const embeddedCredentialFiles = [];
const privateKeyMarkers = [
  ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
  ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" "),
  ["-----BEGIN", "OPENSSH PRIVATE KEY-----"].join(" "),
];
for (const file of files) {
  const absolutePath = path.join(root, file);
  const contents = fs.readFileSync(absolutePath);
  if (privateKeyMarkers.some((marker) => contents.includes(Buffer.from(marker)))) {
    privateKeyFiles.push(file);
  }
  if (/\.(?:js|jsx|ts|tsx|json|md|ya?ml|example|env)$/i.test(file)) {
    const text = contents.toString("utf8");
    if (/postgres(?:ql)?:\/\/[^\s/:]+:[^\s/@]+@/i.test(text)
      || /\bAKIA[0-9A-Z]{16}\b/.test(text)) {
      embeddedCredentialFiles.push(file);
    }
  }
}
if (privateKeyFiles.length || embeddedCredentialFiles.length) {
  throw new Error(
    `Potential secret material found in release source candidates: ${[
      ...new Set([...privateKeyFiles, ...embeddedCredentialFiles]),
    ].join(", ")}`,
  );
}

const entries = files.map((file) => {
  const contents = fs.readFileSync(path.join(root, file));
  return {
    file,
    source: tracked.has(file) ? "tracked" : "untracked",
    bytes: contents.byteLength,
    sha256: sha256(contents),
  };
});
const identityInput = entries.map(({ file, sha256: digest }) => `${digest}  ${file}\n`).join("");
const status = git(["status", "--short"]);
const manifest = {
  schemaVersion: 2,
  createdAt,
  head: git(["rev-parse", "HEAD"]).trim(),
  branch: git(["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
  sourceSetSha256: sha256(identityInput),
  gitStatusSha256: sha256(status),
  summary: {
    files: entries.length,
    trackedFiles: entries.filter((entry) => entry.source === "tracked").length,
    untrackedFiles: entries.filter((entry) => entry.source === "untracked").length,
    deletedTrackedFiles: deletedTracked.length,
  },
  exclusions: [
    "dependency/build/test output",
    "local QA and UAT evidence",
    "database backups and private document storage",
    "non-template environment files",
  ],
  secretSafety: {
    privateKeyBlocks: 0,
    embeddedCredentialPatterns: 0,
    nonTemplateEnvironmentFilesIncluded: 0,
  },
  deletedTracked,
  files: entries,
};

fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
const manifestPath = path.join(directory, "manifest.json");
const statusPath = path.join(directory, "git-status.txt");
const archivePath = path.join(directory, "source.tar.gz");
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
fs.writeFileSync(statusPath, status, { mode: 0o600 });
execFileSync("tar", ["-czf", archivePath, "--null", "-T", "-"], {
  cwd: root,
  input: `${files.join("\0")}\0`,
});
fs.chmodSync(archivePath, 0o600);

const archiveSha256 = sha256(fs.readFileSync(archivePath));
fs.writeFileSync(path.join(directory, "source.tar.gz.sha256"), `${archiveSha256}  source.tar.gz\n`, {
  mode: 0o600,
});

console.log(JSON.stringify({
  directory,
  manifestPath,
  archivePath,
  archiveSha256,
  sourceSetSha256: manifest.sourceSetSha256,
  ...manifest.summary,
}));
