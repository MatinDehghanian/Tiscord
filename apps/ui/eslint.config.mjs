export default [
  {
    ignores: ["dist/**", "node_modules/**", "public/**"],
  },
  {
    files: ["tests/**/*.mjs", "src/**/*.js"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
    },
    rules: {
      "no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "no-debugger": "error",
      "no-var": "error",
      "prefer-const": "error",
    },
  },
];
