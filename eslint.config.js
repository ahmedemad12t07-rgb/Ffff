import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'data/**/*', 'research-worker/**/*', 'emp004/python-reference/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
