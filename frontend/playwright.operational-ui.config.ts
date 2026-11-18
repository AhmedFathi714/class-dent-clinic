import { defineConfig } from '@playwright/test'
export default defineConfig({testDir:'./e2e',testMatch:'operational-ui.fullstack.spec.ts',outputDir:'./test-results/operational-ui-fullstack',workers:1,retries:0,use:{baseURL:process.env.FULLSTACK_BASE_URL??'http://127.0.0.1:4176',locale:'ar-EG',screenshot:'only-on-failure',trace:'retain-on-failure'}})
