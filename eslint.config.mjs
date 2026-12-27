import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "out/**",
      "build/**",
      "next-env.d.ts",
      "tmp/**",
      "eve/**",
      "packages/**",
      "examples/**",
      "scratch/**",
      "output/**",
      "dist-workers/**",
      ".source/**",
      // Copied from Tensor's desktop app, where it is checked (its scripts/sync-sheets-server.mjs)
      "lib/tensor-workbook/**",
    ],
  },
];

export default eslintConfig;
