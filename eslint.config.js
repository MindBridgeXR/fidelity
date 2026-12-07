import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist/**', 'dist-seed/**', 'coverage/**', '.cache/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['scripts/*.js'],
    languageOptions: {
      globals: {
        ...globals.node,
        db: 'readonly',
        quit: 'readonly',
        rs: 'readonly',
        sleep: 'readonly',
      },
    },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.serviceworker,
        Html5Qrcode: 'readonly',
        Html5QrcodeSupportedFormats: 'readonly',
      },
    },
  },
  prettier,
);
