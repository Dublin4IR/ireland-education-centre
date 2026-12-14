import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['.next/', 'node_modules/', 'src/app/(payload)/admin/importMap.js', 'src/migrations/', 'src/payload-types.ts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
)
