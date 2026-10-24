export type RuntimeEnvironment = "development" | "human-uat" | "test" | "production";

const SELECTABLE_ENVIRONMENTS = ["development", "human-uat", "production"] as const;

export function resolveRuntimeEnvironment(environment: NodeJS.ProcessEnv = process.env): RuntimeEnvironment {
  if (environment.NODE_ENV === "test") {
    if (!String(environment.DB_NAME ?? "").endsWith("_test")) {
      throw new Error("Test runtime requires an explicitly isolated database ending in _test");
    }
    return "test";
  }

  const selected = environment.CLASS_DENT_ENVIRONMENT;
  if (!selected || !SELECTABLE_ENVIRONMENTS.includes(selected as (typeof SELECTABLE_ENVIRONMENTS)[number])) {
    throw new Error("CLASS_DENT_ENVIRONMENT must explicitly select development, human-uat, or production");
  }
  if (selected === "production" && environment.NODE_ENV !== "production") {
    throw new Error("Production environment selection requires NODE_ENV=production");
  }
  if (environment.NODE_ENV === "production" && selected !== "production") {
    throw new Error("NODE_ENV=production requires CLASS_DENT_ENVIRONMENT=production");
  }
  if (selected === "human-uat" && environment.DB_NAME !== "class_dent_v1_human_uat") {
    throw new Error("Human UAT selection does not target the approved Human UAT database");
  }
  if (selected === "development" && environment.DB_NAME === "class_dent_v1_human_uat") {
    throw new Error("Development selection must not target the Human UAT database");
  }
  return selected as RuntimeEnvironment;
}
