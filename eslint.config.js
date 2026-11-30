import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "node_modules", "coverage"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
      // 下划线前缀表示"有意保留但未使用"（如占位组件的 props 契约）
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    // 演示数据标记字面量只允许出现在 adapters/demo.ts（唯一定义处）与测试断言中。
    // 组件与页面必须改用 DEMO_DATA_TAG 常量 + <DemoDataTag />，见 SPEC.md 规范三。
    files: ["src/components/**/*.{ts,tsx}", "src/pages/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Literal[value=/\\[演示数据\\]/]",
          message:
            "演示数据标记请使用 @/adapters 的 DEMO_DATA_TAG 常量，并通过 <DemoDataTag /> 渲染。",
        },
        {
          selector: "TemplateElement[value.raw=/\\[演示数据\\]/]",
          message:
            "演示数据标记请使用 @/adapters 的 DEMO_DATA_TAG 常量，并通过 <DemoDataTag /> 渲染。",
        },
      ],
    },
  },
  {
    files: ["**/*.{test,spec}.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
);
