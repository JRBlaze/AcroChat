import ts from 'typescript-eslint'
import js from '@eslint/js'
export default [js.configs.recommended, ...ts.configs.recommended, { rules: { 'no-undef': 'off' } }]
