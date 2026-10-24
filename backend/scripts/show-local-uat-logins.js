const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");

const target = path.resolve(".env.uat.local");
if (!fs.existsSync(target)) throw new Error("Persistent UAT credentials have not been prepared");
const environment = dotenv.parse(fs.readFileSync(target));

if (environment.NODE_ENV !== "uat") throw new Error("Credentials file is not a UAT environment");
if (environment.DB_NAME !== "class_dent_v1_human_uat") throw new Error("Credentials file does not target the Human UAT database");

const rows = [
  ["Owner / Admin", "owner", "owner@classdent.local", environment.DEV_OWNER_PASSWORD],
  ["Reception", "reception", "reception@classdent.local", environment.DEV_RECEPTION_PASSWORD],
  ["General Dentist", "doctor", "doctor@classdent.local", environment.DEV_TEAM_PASSWORD],
  ["Orthodontic Dentist", "dr.safi", "dr.safi@classdent.local", environment.DEV_TEAM_PASSWORD],
  ["Call Center — Orthodontics", "callcenter", "callcenter@classdent.local", environment.DEV_TEAM_PASSWORD],
  ["Call Center — Other Services / Prosthodontics", "callcenter.other", "callcenter.other@classdent.local", environment.DEV_TEAM_PASSWORD],
];

if (rows.some((row) => !row[3])) throw new Error("One or more local UAT passwords are missing");

console.log("Class Dent — persistent local Human UAT credentials");
console.log("Database: class_dent_v1_human_uat");
console.log("Keep this terminal output private. Do not paste it into chat, tickets, screenshots, or Git.\n");
for (const [role, username, email, password] of rows) {
  console.log(`${role}`);
  console.log(`  Username: ${username}`);
  console.log(`  Email:    ${email}`);
  console.log(`  Password: ${password}\n`);
}
