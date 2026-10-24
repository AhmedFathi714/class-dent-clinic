const { spawn } = require("node:child_process");
const path = require("node:path");
const dotenv = require("dotenv");

const profiles = {
  development: { file: ".env", runtime: "development" },
  "human-uat": { file: ".env.uat.local", runtime: "human-uat" },
};

const profileName = process.argv[2];
const profile = profiles[profileName];
const requestedPort = process.env.CLASS_DENT_LOCAL_PORT;
if (!profile) {
  console.error("Choose one local environment: development or human-uat");
  process.exit(1);
}

const environmentFile = path.resolve(__dirname, "..", profile.file);
const loaded = dotenv.config({ path: environmentFile, override: true, quiet: true });
if (loaded.error) {
  console.error(`Cannot load the selected local environment file: ${profile.file}`);
  process.exit(1);
}
if (requestedPort) process.env.PORT = requestedPort;

const child = spawn(process.execPath, [path.resolve(__dirname, "../node_modules/tsx/dist/cli.mjs"), "src/server.ts"], {
  cwd: path.resolve(__dirname, ".."),
  env: { ...process.env, CLASS_DENT_ENVIRONMENT: profile.runtime },
  stdio: "inherit",
});
child.once("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.once("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
