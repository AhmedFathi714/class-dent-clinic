export const applicationVersion = process.env.APP_VERSION?.trim()
  || process.env.npm_package_version?.trim()
  || "1.0.0";
